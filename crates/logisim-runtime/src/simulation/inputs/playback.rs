//! The same ordered task advances the clock and handles commands. Sample
//! at screen cadence, but bring the clock up to the command instant before
//! a poke, pause or handover. No timer survives an ended run.
use std::time::{Duration, Instant};

const MAX_BATCH_TICKS: usize = 512;
const FRAME: Duration = Duration::from_millis(16);

pub(in crate::simulation) struct Playback {
    interval: Duration,
    next: Instant,
    sample: Instant,
    since: Instant,
    count: usize,
}

impl Playback {
    pub fn new(now: Instant, frequency: f64) -> Self {
        let interval = Duration::from_nanos(((1e9 / frequency).ceil() as u64).max(1));
        Self {
            interval,
            next: now + interval,
            sample: now,
            since: now,
            count: 0,
        }
    }

    // Reset preserves the next edge. Include the entire interval leading
    // to that edge, even when reset was partway through it.
    pub fn reset_rate(&mut self) {
        self.since = self.next - self.interval;
        self.count = 0;
    }

    pub fn deadline(&self) -> Instant {
        self.next.max(self.sample)
    }

    pub fn take(&mut self, now: Instant) -> usize {
        let Some(late) = now.checked_duration_since(self.next) else {
            return 0;
        };
        // A late wakeup must not shorten the next observable edge. Faster
        // clocks can batch elapsed ticks but never borrow from future time.
        // After a stall keep at most one frame instead of racing to catch up.
        let single = self.interval >= FRAME;
        let stalled = late > FRAME * 2;
        let due = if single {
            1
        } else {
            let elapsed = if stalled { FRAME } else { late + self.interval };
            (elapsed.as_nanos() / self.interval.as_nanos()).min(MAX_BATCH_TICKS as u128) as usize
        };
        self.next = if single || stalled || due == MAX_BATCH_TICKS {
            now + self.interval
        } else {
            self.next + self.interval * due as u32
        };
        self.sample = now + FRAME.min(self.interval * MAX_BATCH_TICKS as u32);
        due
    }

    /// A live circuit can take longer to propagate than the wall time
    /// between ticks. Return only unexecuted credit and wake as soon as it
    /// is due. Do not drop it, charge it as completed, or create extra edges.
    pub fn defer(&mut self, ticks: usize) {
        if ticks != 0 {
            self.next -= self.interval * ticks as u32;
            self.sample = self.next;
        }
    }

    // Charge the actual execution time of the batch as well as the wait.
    pub fn completed(&mut self, now: Instant, ticks: usize, rate: &mut f64) {
        self.count += ticks;
        let elapsed = now.duration_since(self.since);
        if elapsed >= Duration::from_secs(1) {
            *rate = self.count as f64 / elapsed.as_secs_f64();
            self.count = 0;
            self.since = now;
            // Time spent computing this batch was charged to this window.
            // Do not use it again as credit for the next window's ticks.
            self.next = now + self.interval;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    impl Playback {
        fn advance(&mut self, now: Instant, rate: &mut f64) -> usize {
            let n = self.take(now);
            if n > 0 {
                self.completed(now, n, rate);
            }
            n
        }
    }

    #[test]
    fn late_slow_edges_never_run_back_to_back() {
        let start = Instant::now();
        let at = |ms| start + Duration::from_millis(ms);
        let mut p = Playback::new(start, 2.);
        assert_eq!(p.take(at(580)), 1);
        assert_eq!(p.take(at(1000)), 0);
        assert_eq!(p.take(at(1080)), 1);
        assert_eq!(p.take(at(10000)), 1);
        assert_eq!(p.deadline(), at(10500));
        let mut p = Playback::new(start, 7.5);
        assert_eq!(p.take(start + Duration::from_nanos(133_333_333)), 0);
    }

    #[test]
    fn a_yielded_clock_resumes_due_edges_without_inventing_more_or_losing_credit() {
        let start = Instant::now();
        let now = start + FRAME;
        let mut timer = Playback::new(start, 1000.);
        let mut rate = 0.;
        assert_eq!(timer.take(now), 16);
        timer.defer(12);
        timer.completed(now, 4, &mut rate);
        assert!(timer.deadline() <= now);
        assert_eq!(timer.take(now), 12);
        assert_eq!(timer.take(now), 0);
        // A one-second reporting window counts only completed edges.
        timer.completed(start + Duration::from_secs(1), 12, &mut rate);
        assert_eq!(rate, 16.);
    }

    #[test]
    fn never_preissue_or_report_unfinished_ticks() {
        let start = Instant::now();
        for hz in [0.25, 2., 7.5, 64., 500., 4096., 65_536.5, 1e9] {
            let mut p = Playback::new(start, hz);
            let mut ticks = 0;
            for i in 1..=1000 {
                let elapsed = Duration::from_micros(16_813 * i);
                ticks += p.take(start + elapsed);
                assert!(ticks as f64 <= elapsed.as_secs_f64() * hz + 1e-8);
            }
        }
        let mut p = Playback::new(start, 1e9);
        let n = p.take(start + FRAME);
        let mut rate = 0.;
        p.completed(start + Duration::from_secs(2), n, &mut rate);
        assert_eq!(rate, n as f64 / 2.);
    }

    #[test]
    fn a_slow_last_batch_cannot_fund_the_next_measurement_window() {
        let start = Instant::now();
        let at = |ms| start + Duration::from_millis(ms);
        let mut p = Playback::new(start, 500.0);
        let mut rate = 0.;
        for i in 1..=99 {
            assert_eq!(p.advance(at(10 * i), &mut rate), 5);
        }
        let n = p.take(at(1000));
        p.completed(at(1015), n, &mut rate);
        assert_eq!(rate, 500. / 1.015);
        assert_eq!(p.take(at(1016)), 0);
        for i in 1..=100 {
            assert_eq!(p.advance(at(1015 + 10 * i), &mut rate), 5);
        }
        assert_eq!(rate, 500.);
    }

    #[test]
    fn commands_account_for_ticks_before_the_next_picture() {
        let start = Instant::now();
        let at = |ms| start + Duration::from_millis(ms);
        let mut rate = 0.0;
        let mut p = Playback::new(start, 500.0);
        assert_eq!(p.deadline(), at(2));
        assert_eq!(p.advance(at(1), &mut rate), 0);
        assert_eq!(p.advance(at(2), &mut rate), 1);
        assert_eq!(p.deadline(), at(18));
        assert_eq!(p.advance(at(9), &mut rate), 3);
        assert_eq!(p.advance(at(9), &mut rate), 0);
        assert_eq!(p.advance(at(10), &mut rate), 1);
        for i in 1..=99 {
            assert_eq!(p.advance(at(10 + i * 10), &mut rate), 5);
        }
        assert_eq!(rate, 500.0);
    }

    #[test]
    fn reset_preserves_the_next_edge_and_discards_the_previous_count() {
        let start = Instant::now();
        let at = |ms| start + Duration::from_millis(ms);
        let mut rate = 0.0;
        let mut timer = Playback::new(start, 2.0);
        assert_eq!(timer.advance(at(500), &mut rate), 1);
        timer.reset_rate();
        assert_eq!(timer.deadline(), at(1000));
        assert_eq!(timer.advance(at(1000), &mut rate), 1);
        assert_eq!(timer.advance(at(1500), &mut rate), 1);
        assert_eq!(rate, 2.0);
        assert_eq!(timer.advance(at(2000), &mut rate), 1);
        assert_eq!(rate, 2.0);
    }

    #[test]
    fn fast_clocks_bound_batches_and_measure_only_completed_work() {
        let start = Instant::now();
        let mut rate = 0.0;
        let mut p = Playback::new(start, 8192.0);
        assert_eq!(p.advance(start + FRAME, &mut rate), 131);
        let mut fast = Playback::new(start, f64::MAX);
        let wake = start + Duration::from_secs(1);
        assert_eq!(fast.advance(wake, &mut rate), MAX_BATCH_TICKS);
        assert_eq!(rate, MAX_BATCH_TICKS as f64);
        assert_eq!(fast.advance(wake, &mut rate), 0);
        let next = fast.deadline();
        assert!(next > wake && next < wake + FRAME);
        assert_eq!(fast.advance(next, &mut rate), MAX_BATCH_TICKS);
    }

    #[test]
    fn low_rates_and_suspension_have_bounded_work() {
        let start = Instant::now();
        let mut rate = 0.0;
        let mut slow = Playback::new(start, 0.25);
        assert_eq!(slow.deadline(), start + Duration::from_secs(4));
        assert_eq!(slow.advance(slow.deadline(), &mut rate), 1);
        assert_eq!(rate, 0.25);
        let mut fast = Playback::new(start, 4096.0);
        let wake = start + Duration::from_secs(600);
        assert_eq!(fast.advance(wake, &mut rate), 65);
        assert_eq!(fast.advance(wake, &mut rate), 0);
        assert_eq!(fast.deadline(), wake + FRAME);
    }
}

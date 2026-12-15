//! The same ordered task advances the clock and handles commands. Sample
//! at screen cadence, but bring the clock up to the command instant before
//! a poke, pause or handover. No timer survives an ended run.
use std::time::{Duration, Instant};

const MAX_BATCH_TICKS: usize = 512;
const FRAME: Duration = Duration::from_millis(16);
const MAX_LAG: Duration = Duration::from_millis(100);

pub(in crate::simulation) struct Playback {
    interval: Duration,
    next: Instant,
    sample: Instant,
    since: Instant,
    count: usize,
}

impl Playback {
    pub fn new(now: Instant, frequency: f64) -> Self {
        let interval = Duration::from_nanos(((1e9 / frequency) as u64).max(1));
        Self {
            interval,
            next: now + interval,
            sample: now,
            since: now,
            count: 0,
        }
    }

    // Reset clears the measurement window but preserves the next edge
    // of a running clock, just like CircuitSession.reset.
    pub fn reset_rate(&mut self, now: Instant) {
        self.since = now;
        self.count = 0;
    }

    pub fn deadline(&self) -> Instant {
        self.next.max(self.sample)
    }

    pub fn take(&mut self, now: Instant, rate: &mut f64) -> usize {
        let Some(late) = now.checked_duration_since(self.next) else {
            return 0;
        };
        // Bound the work between command checks even at high rates. On overload
        // discard wall-clock debt, never count or skip unexecuted ticks.
        let requested = 1 + late.min(MAX_LAG).as_nanos() / self.interval.as_nanos();
        let due = requested.min(MAX_BATCH_TICKS as u128) as usize;
        self.next = if late > MAX_LAG || requested > MAX_BATCH_TICKS as u128 {
            now + self.interval
        } else {
            self.next + self.interval * due as u32
        };
        // Faster designs may fill the window before the next picture.
        self.sample = now + FRAME.min(self.interval * MAX_BATCH_TICKS as u32);
        self.count += due;
        let elapsed = now.duration_since(self.since);
        if elapsed >= Duration::from_secs(1) {
            *rate = self.count as f64 / elapsed.as_secs_f64();
            self.count = 0;
            self.since = now;
        }
        due
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn commands_account_for_ticks_before_the_next_picture() {
        let start = Instant::now();
        let at = |ms| start + Duration::from_millis(ms);
        let mut rate = 0.0;
        let mut p = Playback::new(start, 500.0);
        assert_eq!(p.deadline(), at(2));
        assert_eq!(p.take(at(1), &mut rate), 0);
        assert_eq!(p.take(at(2), &mut rate), 1);
        assert_eq!(p.deadline(), at(18));
        assert_eq!(p.take(at(9), &mut rate), 3);
        assert_eq!(p.take(at(9), &mut rate), 0);
        assert_eq!(p.take(at(10), &mut rate), 1);
        for i in 1..=99 {
            assert_eq!(p.take(at(10 + i * 10), &mut rate), 5);
        }
        assert_eq!(rate, 500.0);
    }

    #[test]
    fn reset_preserves_the_next_edge_and_discards_the_previous_count() {
        let start = Instant::now();
        let at = |ms| start + Duration::from_millis(ms);
        let mut rate = 0.0;
        let mut timer = Playback::new(start, 2.0);
        assert_eq!(timer.take(at(500), &mut rate), 1);
        timer.reset_rate(at(750));
        assert_eq!(timer.deadline(), at(1000));
        assert_eq!(timer.take(at(1000), &mut rate), 1);
        assert_eq!(timer.take(at(1500), &mut rate), 1);
        assert_eq!(rate, 0.0);
        assert_eq!(timer.take(at(2000), &mut rate), 1);
        assert_eq!(rate, 3.0 / 1.25);
    }

    #[test]
    fn fast_clocks_bound_batches_and_measure_only_work_issued() {
        let start = Instant::now();
        let mut rate = 0.0;
        let mut p = Playback::new(start, 8192.0);
        assert_eq!(p.take(start + FRAME, &mut rate), 131);
        let mut fast = Playback::new(start, f64::MAX);
        let wake = start + Duration::from_secs(1);
        assert_eq!(fast.take(wake, &mut rate), MAX_BATCH_TICKS);
        assert_eq!(rate, MAX_BATCH_TICKS as f64);
        assert_eq!(fast.take(wake, &mut rate), 0);
        let next = fast.deadline();
        assert!(next > wake && next < wake + FRAME);
        assert_eq!(fast.take(next, &mut rate), MAX_BATCH_TICKS);
    }

    #[test]
    fn low_rates_and_suspension_have_bounded_work() {
        let start = Instant::now();
        let mut rate = 0.0;
        let mut slow = Playback::new(start, 0.25);
        assert_eq!(slow.deadline(), start + Duration::from_secs(4));
        assert_eq!(slow.take(slow.deadline(), &mut rate), 1);
        assert_eq!(rate, 0.25);
        let mut fast = Playback::new(start, 4096.0);
        let wake = start + Duration::from_secs(600);
        assert_eq!(fast.take(wake, &mut rate), 410);
        assert_eq!(fast.take(wake, &mut rate), 0);
        assert_eq!(fast.deadline(), wake + FRAME);
    }
}

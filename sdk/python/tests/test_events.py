"""Drive ordinary input pins around a real register in both runtimes."""
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

from vibelogisim import Failure, Project, SDKError, WaitTimeout


def register_file():
    def pin(y, name, width=1):
        return f'''<comp lib="0" name="Pin" loc="(70,{y})">
            <a name="label" val="{name}"/><a name="width" val="{width}"/>
            <a name="tristate" val="false"/></comp>'''

    return f'''<project source="2.15.0.2" version="1.0">
        <lib desc="#Wiring" name="0"/><lib desc="#Memory" name="4"/>
        <main name="main"/><circuit name="main">
        <comp lib="0" name="Clock" loc="(150,140)"/>
        {pin(120, "D", 8)}{pin(130, "Ready")}{pin(180, "Reset")}
        {pin(230, "Valid")}{pin(290, "Seen")}
        <comp lib="4" name="Register" loc="(230,120)">
            <a name="width" val="8"/><a name="trigger" val="rising"/>
            <a name="Select" val="low"/></comp>
        <wire from="(70,120)" to="(200,120)"/><wire from="(70,130)" to="(200,130)"/>
        <wire from="(150,140)" to="(210,140)"/><wire from="(70,180)" to="(220,180)"/>
        <wire from="(220,180)" to="(220,140)"/></circuit></project>'''


def accepted(event):
    return event.accepted("clk", "Valid", "Ready")


class EventTests(unittest.TestCase):
    def setUp(self):
        d = TemporaryDirectory()
        self.addCleanup(d.cleanup)
        path = Path(d.name) / "receive.circ"
        path.write_text(register_file(), encoding="utf-8")
        self.project = Project.open(path)
        self.addCleanup(self.project.close)

    def simulate(self, engine="auto", doc=None):
        c = (doc or self.project).main
        probes = {p.label: p for p in c.find("Pin")}
        probes.update(clk=c.one("Clock").out, Q=c.one("Register").out)
        return c.simulate(observe=probes, engine=engine)

    def assert_code(self, code, fn, *args, **kwargs):
        with self.assertRaises(SDKError) as error:
            fn(*args, **kwargs)
        self.assertEqual(code, error.exception.code)

    def test_same_word_twice_backpressure_pause_and_replay(self):
        def play(engine, pause, reverse, extra):
            words = iter(b"AAB")

            def sender(event):
                if event.restarted or not event.after.read("Valid") or accepted(event):
                    word = next(words, None)
                    return {"Valid": int(word is not None), "D": word or 0}
                return {}

            def monitor(event):
                if event.rising("clk"):
                    return {"Seen": event.after.read("Valid")}
                return {}

            with self.simulate(engine) as sim:
                writers = [(sender, ("Valid", "D")), (monitor, ("Seen",))]
                for fn, ports in reversed(writers) if reverse else writers:
                    sim.respond(fn, drives=ports)
                trace, mirror = [], []
                sim.watch(trace.append)
                if extra:
                    sim.watch(mirror.append)
                sim.set(Ready=0)
                with self.assertRaises(WaitTimeout):
                    sim.next_event(limit=2, take=accepted)
                self.assertEqual(2, sim.ticks)
                self.assertEqual(0, sim.read("Q"))
                sim.set(Ready=1)
                if pause:
                    hit = sim.next_event(limit=1, take=accepted, started=lambda e: e.rising("clk"))
                    self.assertEqual(("take", "started"), hit.matches)
                    self.assertEqual(3, hit.settled.ticks)
                    self.assertIs(trace[-1], hit)
                    self.assertIs(hit.settled, sim.sample)
                    self.assertEqual(65, sim.until("Q", 65, limit=0).read("Q"))
                    self.assertEqual(5, sim.until_change("D", limit=2).ticks)
                    self.assertEqual(7, sim.until("Valid", 0, limit=2).ticks)
                else:
                    sim.tick(5)
                if extra:
                    self.assertEqual(trace, mirror)
                hits = [e for e in trace if accepted(e)]
                self.assertEqual([3, 5, 7], [e.after.ticks for e in hits])
                self.assertEqual([65, 65, 66], [e.before.read("D") for e in hits])
                self.assertEqual([65, 65, 66], [e.after.read("Q") for e in hits])
                self.assertEqual([65, 66, 0], [e.settled.read("D") for e in hits])
                self.assertEqual(1, sim.read("Seen"))
                self.assertEqual((7, {"D": 0, "Valid": 0, "Seen": 1}),
                                 sim.sample.source.batches[-1])
                if pause:
                    report = Failure.from_json(sim.sample.failure("Q", 65).to_json())
                    again = report.replay(self.project, limit=7)
                    self.assertEqual(66, again.read("Q"))
                    self.assertEqual(sim.sample.source.batches, again.source.batches)
                return [(e.before, e.after, e.settled) for e in trace], sim.sample.source.batches

        reference = play("rust", False, False, False)
        for engine in ("rust", "compatibility"):
            self.assertEqual(reference, play(engine, True, True, True))
            self.assertEqual(reference, play(engine, False, False, False))

    def test_ordered_plan_reset_pin_and_restart(self):
        with self.project.edit() as draft, self.simulate(doc=draft) as sim:
            events = []
            sim.watch(events.append)
            plan = iter([{"D": 42, "Ready": 1}, None, None,
                         {"Reset": 1}, {"Reset": 0}, None])
            first = sim.next_event(limit=2, steps=plan, loaded=lambda e: e.rising("clk"))
            self.assertEqual(42, first.after.read("Q"))
            self.assertEqual(2, len(events))
            reset = sim.next_event(limit=2, steps=plan, clear=lambda e: e.after.read("Reset"))
            self.assertFalse(reset.restarted)
            self.assertEqual((2, 2), (reset.before.ticks, reset.after.ticks))
            self.assertEqual(0, reset.after.read("Q"))
            self.assertTrue(events[-2].falling("clk"))
            with self.assertRaises(TypeError):
                reset.inputs["Reset"] = 0
            self.assertEqual(42, sim.next_event(limit=2, steps=plan,
                                                loaded=lambda e: e.rising("clk")).after.read("Q"))
            self.assert_code("NO_STIMULUS", sim.next_event, limit=1, steps=plan, stop=accepted)
            sim.reset()
            self.assertTrue(events[-1].restarted)
            self.assertFalse(events[-1].falling("clk"))
            self.assertEqual((0, 1), (sim.ticks, sim.sample.source.epoch))
            self.assertEqual(7, len(events))

    def test_only_declared_writers_and_no_partial_reply(self):
        with self.simulate() as sim:
            initial = sim.sample
            sim.respond(lambda e: {"Ready": 1}, drives="Ready")
            before = sim.sample
            self.assertEqual(initial, before)
            self.assertEqual((), initial.source.responders)
            self.assertEqual(("Ready",), before.source.responders)
            self.assert_code("DRIVE_CONFLICT", sim.respond, lambda e: {}, drives=["Ready", "D"])
            self.assert_code("DRIVE_CONFLICT", sim.set, Ready=1, D=77)
            self.assert_code("REFERENCE", sim.respond, lambda e: {}, drives="Missing")
            self.assertIs(before, sim.sample)
            events = []
            sim.watch(events.append)
            sim.respond(lambda e: {"Seen": 1}, drives="D")
            self.assert_code("DRIVE_CONFLICT", sim.tick)
            self.assertEqual([], events)
            self.assert_code("RESPONSE_FAILED", sim.tick)
            self.assert_code("RESPONSE_FAILED", sim.read, "D")
            self.assert_code("RESPONSE_FAILED", sim.reset)

    def test_failed_or_recursive_response_cannot_be_retried(self):
        for callback in (lambda e: sim.tick(), lambda e: {"D": 256}, lambda e: None):
            with self.simulate() as sim:
                sim.respond(callback, drives="D")
                with self.assertRaises((SDKError, TypeError)):
                    sim.set(Ready=1)
                self.assert_code("RESPONSE_FAILED", sim.set, Ready=0)

    def test_readers_cannot_interleave_drives(self):
        with self.simulate() as sim:
            trace = []

            def watch(event):
                self.assert_code("RUN_OWNER", sim.set, D=1)
                self.assert_code("RUN_OWNER", sim.close)
                self.assert_code("RUN_OWNER", sim.watch, trace.append)
                trace.append(event)

            sim.watch(watch)
            sim.tick(0)
            edge = sim.next_edge("clk", limit=1)
            self.assertEqual([edge], trace)
            self.assertEqual(0, sim.read("D"))
            self.assertIs(sim.sample, sim.until("D", 0, limit=0))
            self.assertEqual(1, len(trace))

            def steps():
                sim.set(D=2)
                yield None

            self.assert_code("RUN_OWNER", sim.next_event, steps=steps(), limit=1, start=accepted)
            self.assertEqual(1, len(trace))

    def test_reply_clock_uses_the_last_enable_before_the_edge(self):
        with TemporaryDirectory() as td:
            path = Path(td) / "reply.circ"
            path.write_text(register_file().replace(
                '<comp lib="0" name="Clock" loc="(150,140)"/>',
                '<comp lib="0" name="Pin" loc="(150,140)"><a name="label" val="clk"/>'
                '<a name="tristate" val="false"/></comp>'), encoding="utf-8")
            with Project.open(path) as p:
                c = p.main
                probes = dict(clk=c.pin("clk"), Ready=c.pin("Ready"), Q=c.one("Register").out)
                for engine in ("rust", "compatibility"):
                    for enable in (0, 1):
                        with c.simulate(observe=probes, engine=engine) as sim:
                            sim.set(D=42, Ready=1-enable)
                            def reply(event):
                                self.assertIsNone(event.settled)
                                self.assertFalse(event.rising("clk"))
                                return {"clk": 1}
                            sim.respond(reply, drives="clk")
                            changed = sim.next_event(steps=[{"Ready": enable}], limit=1,
                                                     rise=lambda e: e.rising("clk"))
                            self.assertEqual(bool(enable), changed.accepted("clk", "Ready"))
                            self.assertEqual(42*enable, changed.settled.read("Q"))

    def test_edge_wait_can_see_the_completed_reply(self):
        with self.simulate() as sim:
            sim.respond(lambda e: {"Valid": int(e.rising("clk"))}, drives="Valid")
            edge = sim.next_edge("clk", "Valid", limit=1)
            self.assertEqual(("clk", "Valid"), edge.matches)
            self.assertEqual(0, edge.after.read("Valid"))
            self.assertEqual(1, edge.settled.read("Valid"))
            self.assertFalse(edge.accepted("clk", "Valid"))

    def test_replace_pending_byte_model_with_a_second_register(self):
        def run(source):
            with self.simulate() as receiver:
                trace = []
                receiver.watch(trace.append)
                receiver.respond(source, drives=("D", "Valid"))
                receiver.set(Ready=0, Reset=0, Seen=0)
                receiver.tick(2)
                self.assertEqual((65, 0), (receiver.read("D"), receiver.read("Q")))
                # Withdraw A between ticks. The next request must receive B only.
                receiver.set(Reset=1)
                receiver.set(Reset=0, Ready=1, Seen=1)
                self.assertEqual(0, receiver.read("Valid"))
                event = receiver.next_event(limit=3, received=accepted)
                self.assertEqual((5, 66), (event.after.ticks, event.after.read("Q")))
                self.assertEqual([66], [e.before.read("D") for e in trace if accepted(e)])
                receiver.reset()
                self.assertEqual(0, receiver.read("Valid"))
                return trace

        def outputs(byte):
            return {"D": byte, "Valid": int(byte != 0)}

        def model(e):
            if e.restarted or e.after.read("Reset"):
                return outputs(0)
            if e.rising("clk"):
                return outputs(65 + e.before.read("Seen"))
            return outputs(e.before.read("D"))

        with self.simulate() as register:
            def circuit(e):
                if e.restarted:
                    register.reset()
                elif e.inputs is None:
                    register.tick()
                else:
                    register.set(D=65 + e.after.read("Seen"), Reset=e.after.read("Reset"), Ready=1)
                return outputs(register.read("Q"))

            self.assertEqual(run(model), run(circuit))


if __name__ == "__main__":
    unittest.main()

"""Build a one-byte receiver, then send A, A, B while the receiver can stall."""
from collections import deque

from vibelogisim import Project, Transition


def receiver(c):
    data = c.input("Data", (70, 100), width=8)
    valid = c.input("Valid", (70, 130))
    ready = c.input("Ready", (70, 170))
    take = c.place("AND Gate", (180, 150), library="#Gates", inputs="2")
    clock = c.place("Clock", (270, 150), library="#Wiring")
    reset = c.input("Reset", (270, 200))
    reg = c.place("Register", (370, 100), library="#Memory",
                  width="8", trigger="rising", Select="low")
    out = c.output("Last", (480, 100), width=8)
    c.connect(data, reg["d"])
    c.connect(valid, take.inputs[0])
    c.connect(ready, take.inputs[1])
    c.connect(take.out, reg["enable"], via=((210, 150), (210, 110)))
    c.connect(clock.out, reg["clock"], via=((350, 150),))
    c.connect(reset, reg["clear"], via=((360, 200),))
    c.connect(reg.out, out)


def received(event):
    return event.accepted("clk", "Valid", "Ready")


def sender(message):
    pending = deque(message)

    def respond(event):
        if event.restarted:
            pending.clear()
            pending.extend(message)
        if event.after.read("Reset"):
            return {"Valid": 0}
        if received(event):
            pending.popleft()
        elif event.after.read("Valid"):
            return {}
        if not pending:
            return {"Valid": 0}
        return {"Valid": 1, "Data": pending[0]}

    return respond


def exercise(c):
    probes = {pin.label: pin for pin in c.find("Pin")}
    probes["clk"] = c.one("Clock").out
    with c.simulate(observe=probes) as s:
        s.respond(sender(b"AAB"), drives=("Valid", "Data"))
        trace: list[Transition] = []
        s.watch(trace.append)

        s.set(Reset=1, Ready=0)
        s.set(Reset=0)
        s.tick(4)
        assert not any(received(e) for e in trace) and s.read("Last") == 0

        s.set(Ready=1)
        for expected in b"AAB":
            event = s.next_event(limit=2, received=received)
            assert event.before.read("Data") == expected
            assert event.after.read("Last") == expected
            print(f"T{event.after.ticks}  {chr(expected)}")
        assert bytes(e.before.read("Data") for e in trace if received(e)) == b"AAB"
        assert s.read("Valid") == 0


if __name__ == "__main__":
    with Project.new() as project, project.edit() as draft:
        receiver(draft.main)
        exercise(draft.main)

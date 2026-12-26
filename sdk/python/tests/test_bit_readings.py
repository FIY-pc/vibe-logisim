"""Selecting from a sample must preserve both its instant and its physical index."""
from dataclasses import FrozenInstanceError
import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

from vibelogisim import BitReading, Capture, Project, SDKError, Sample
from vibelogisim._transport import Pipe

REGISTER = Path(__file__).parents[1] / "examples/register.circ"


class BitReadings(unittest.TestCase):
    def test_order_is_explicit_and_values_remain_raw(self):
        with patch.object(Pipe, "request", side_effect=AssertionError("offline")):
            sample = Sample(0, {"a": "1ex0", "b": "0"})
            self.assertEqual(sample.bits("a"), "1ex0")
            self.assertEqual([b.value for b in sample.select_bits("a")], list("0xe1"))
            high = sample.select_bits("a", iter([2, 0, 2, 1]))[::-1]
            low = sample.select_bits("b")
            self.assertEqual([(b.signal, b.index, b.value) for b in low + high[::2]],
                             [("b", 0, "0"), ("a", 1, "x"), ("a", 0, "0")])
            self.assertTrue(all(b.sample is sample for b in high))
            self.assertEqual(sample.select_bits("a", []), ())
            self.assertIsInstance(high[0], BitReading)
            with self.assertRaises(FrozenInstanceError):
                high[0].index = 0
            with self.assertRaises(TypeError):
                json.dumps(high[0])
            with self.assertRaises(SDKError) as error:
                sample.select_bits("no", [])
            self.assertEqual(error.exception.code, "NOT_FOUND")
            with self.assertRaises(SDKError) as error:
                Sample(0, {"a": "?"}).bit("a", 0)
            self.assertEqual(error.exception.code, "PROTOCOL")
            for i in (-1, 4, True, "1", 1.0):
                with self.subTest(index=i), self.assertRaises((TypeError, IndexError)):
                    sample.select_bits("a", [0, i])

    def test_follow_after_reorder_and_exchange(self):
        with Project.open(REGISTER) as doc, doc.simulate(initial={"D": 5, "Enable": 1, "Reset": 0}) as run:
            a = run.tick()
            b = run.set(D=0)
            self.assertEqual((a.ticks, a.bits("Q")), (b.ticks, b.bits("Q")))
            packet = Capture([b, a]).to_json()
        with patch.object(Pipe, "request", side_effect=AssertionError("offline")):
            later, earlier = Capture.from_json(packet).samples
            view = later.select_bits("Q", [2, 0]) + earlier.select_bits("Q")[::2]
            self.assertEqual([b.value for b in view], list("1111"))
            self.assertEqual([(b.sample.source.batch, b.index) for b in view],
                             [(1, 2), (1, 0), (0, 0), (0, 2)])
        with Project.open(REGISTER) as doc:
            bit = view[0].resolve(doc)
            self.assertEqual((bit.port.component.label, bit.index), ("Q", 2))
            self.assertIn(("Register", 2), [(b.port.component.kind, b.index) for b in bit.contacts])
            with doc.edit() as draft:
                draft.main.input("more", (80, 360))
                doc.apply(draft)
            with self.assertRaises(SDKError) as error:
                view[0].resolve(doc)
            self.assertEqual(error.exception.code, "STALE_REVISION")
        with TemporaryDirectory() as tmp:
            copy = Path(tmp) / "copy.circ"
            copy.write_bytes(REGISTER.read_bytes())
            with Project.open(copy) as other, self.assertRaises(SDKError) as error:
                view[0].resolve(other)
            self.assertEqual(error.exception.code, "REFERENCE")

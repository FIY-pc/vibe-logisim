"""Check the generated workload without requiring a simulator installation."""
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
import xml.etree.ElementTree as ET

from workloads import cache


def rom_images(path):
    images = {}
    for rom in ET.parse(path).findall(".//comp[@name='ROM']"):
        header, body = rom.find("a[@name='contents']").text.split("\n", 1)
        images[header] = [int(word, 16) for word in body.split()]
    return images["addr/data: 13 13"], images["addr/data: 13 16"]


def replay(trace, memory, passes):
    # Replay the emitted ROM words directly. An empty slot must miss even
    # when the first request has a zero tag.
    cache_lines = [None] * 64
    hits = misses = total = 0
    for _ in range(passes):
        for address in trace:
            slot = address % 64
            if cache_lines[slot] == address:
                hits += 1
            else:
                misses += 1
                cache_lines[slot] = address
            total += memory[address]
    return dict(ticks=2 * hits + 4 * misses - 1, reads=hits + misses,
                hits=hits, misses=misses, value_sum=total,
                last_word=memory[trace[-1]], filling=0, done=1)


class CacheTests(unittest.TestCase):
    def test_reference_matches_both_rom_streams_without_flushing(self):
        with TemporaryDirectory() as folder:
            path = Path(folder) / "cache.circ"
            cache.build(path, 64)
            requests, memory = rom_images(path)
        self.assertEqual(len(requests), 8192)
        self.assertEqual(len(memory), 8192)
        self.assertEqual(len(set(memory)), len(memory))
        for alternate, trace in ((False, requests[:4096]), (True, requests[4096:])):
            with self.subTest(alternate=alternate):
                self.assertEqual(trace[:64], list(range(64)))
                self.assertEqual(sorted(trace[64:128]), list(range(64)))
                self.assertEqual({address >> 6 for address in trace}, set(range(128)))
                self.assertGreater(len(set(trace)), 1500)
                for scale in (1, 2, 64):
                    self.assertEqual(cache.expected(scale, alternate), replay(trace, memory, scale))
                one = cache.expected(1, alternate)
                two = cache.expected(2, alternate)
                self.assertLess(two["misses"], 2 * one["misses"])
                self.assertGreater(cache.expected(64, alternate)["value_sum"], 0xFFFFFFFF)

    def test_alternate_changes_timing_and_response(self):
        normal = cache.expected(1)
        other = cache.expected(1, True)
        self.assertEqual((normal["hits"], normal["misses"], normal["ticks"],
                          normal["value_sum"], normal["last_word"]),
                         (1730, 2366, 12923, 134261944, 17894))
        self.assertEqual((other["hits"], other["misses"], other["ticks"],
                          other["value_sum"], other["last_word"]),
                         (2121, 1975, 12141, 134412920, 21550))

    def test_build_is_reproducible_and_preserves_existing_files(self):
        with TemporaryDirectory() as folder:
            a, b = (Path(folder) / name for name in ("a.circ", "b.circ"))
            cache.build(a, 1)
            cache.build(b, 1)
            with self.assertRaises(FileExistsError):
                cache.build(b, 2)
            self.assertEqual(a.read_bytes(), b.read_bytes())

    def test_invalid_length_never_writes_a_circuit(self):
        with TemporaryDirectory() as folder:
            path = Path(folder) / "bad.circ"
            for scale in (0, -1, 1 << 20, True, 1.5):
                with self.subTest(scale=scale), self.assertRaises(ValueError):
                    cache.build(path, scale)
                with self.assertRaises(ValueError):
                    cache.expected(scale)
            self.assertFalse(path.exists())


if __name__ == "__main__":
    unittest.main()

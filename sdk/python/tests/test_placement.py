"""Terminal geometry can outlive a placement. A net or a changed interface cannot."""
from unittest import TestCase
from unittest.mock import patch

from vibelogisim import Project, SDKError


class PlacementTests(TestCase):
    def test_library_descriptors_follow_placement_and_return_a_copy(self):
        with Project.new() as p, p.edit() as d:
            r = d.main.place("Register", (300, 100), library="#Memory", width="8")
            self.assertEqual("#Memory", d.libraries[r.library])
            self.assertEqual(p.libraries, d.libraries)
            d.libraries.clear()
            self.assertEqual("#Memory", d.libraries[r.library])

    def test_reading_placed_ports_does_not_reload_the_whole_sheet(self):
        with Project.new() as p, p.edit() as d:
            c = d.main
            with patch.object(d, "_request", wraps=d._request) as request:
                sources = [c.input(f"D{i}", (80, 100 + i * 60), width=8) for i in range(4)]
                registers = [c.place("Register", (300, 100 + i * 60), library="#Memory",
                                     width="8", trigger="rising") for i in range(4)]
                for i, (src, reg) in enumerate(zip(sources, registers)):
                    pin = reg["d"]
                    self.assertEqual((270, 100 + i * 60), pin.location)
                    c.connect(src.location, pin.location)
                self.assertFalse(any(call.args[0] == "observe" for call in request.call_args_list))
                self.assertTrue(c.same_net(sources[0], registers[0]["d"]))
                self.assertFalse(c.same_net(sources[0], registers[1]["d"]))
                self.assertEqual(1, sum(call.args[0] == "observe" for call in request.call_args_list))
                self.assertEqual(sources[0].net_ids, registers[0]["d"].net_ids)

    def test_port_changes_cannot_retain_old_geometry(self):
        with Project.new() as p, p.edit() as d:
            c = d.main
            reg = c.place("Register", (300, 100), library="#Memory", width="8")
            old = reg["d"]
            reg.update(width="4")
            self.assertEqual(4, reg["d"].width)
            with self.assertRaises(SDKError) as stale:
                _ = old.net_ids
            self.assertEqual("STALE_REVISION", stale.exception.code)
            cell = d.add_circuit("Cell")
            cell.input("D", (50, 70))
            unit = c.place(cell, (500, 300))
            first = unit["D"]
            cell.pin("D").update(label="Enable")
            self.assertEqual(1, unit["Enable"].width)
            with self.assertRaises(SDKError) as stale:
                _ = first.net_ids
            self.assertEqual("STALE_REVISION", stale.exception.code)

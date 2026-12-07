"""Run beside migration.py after asking the original chat for a regression test."""
import unittest

from migration import setup


class BindingConstraints(unittest.TestCase):
    def test_only_the_slab_is_fixed(self):
        for bound in (False, True):
            with self.subTest(bound=bound):
                atoms = setup(bound)
                copper = {a.index for a in atoms if a.symbol == "Cu"}
                self.assertEqual(len(copper), 300)
                fixed = {int(i) for c in atoms.constraints for i in c.get_indices()}
                self.assertEqual(fixed, copper, "Only the copper slab should be fixed")


if __name__ == "__main__":
    unittest.main()

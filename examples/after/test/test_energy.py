import unittest

from src.energy import energy_per_atom


class EnergyTests(unittest.TestCase):
    def test_numeric_result(self):
        self.assertIsInstance(energy_per_atom(), float)

    def test_matches_primitive_reference(self):
        from ase.build import bulk
        from ase.calculators.emt import EMT

        reference = bulk("Cu", "fcc", a=3.61)
        reference.calc = EMT()
        self.assertAlmostEqual(
            energy_per_atom(), reference.get_potential_energy(), places=8
        )

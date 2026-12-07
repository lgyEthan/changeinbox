import unittest

from src.energy import energy_per_atom


class EnergyTests(unittest.TestCase):
    def test_numeric_result(self):
        self.assertIsInstance(energy_per_atom(), float)

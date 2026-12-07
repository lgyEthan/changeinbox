import unittest

from src.copper import A, viewer_cell


class PreviewTests(unittest.TestCase):
    def test_element(self):
        self.assertEqual(set(viewer_cell().symbols), {"Cu"})

    def test_cubic_cell(self):
        atoms = viewer_cell()
        self.assertEqual(len(atoms), 4)
        self.assertTrue(atoms.cell.orthorhombic)
        for length in atoms.cell.lengths():
            self.assertAlmostEqual(length, A)

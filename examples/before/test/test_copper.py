import unittest

from src.copper import A, viewer_cell


class PreviewTests(unittest.TestCase):
    def test_element(self):
        self.assertEqual(set(viewer_cell().symbols), {"Cu"})

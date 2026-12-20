import unittest

from app.pricing import add_tax


class TaxTest(unittest.TestCase):
    def test_tax(self):
        self.assertEqual(add_tax(10), 12.0)
        self.assertEqual(add_tax(9.99, 0.07), 10.69)
        with self.assertRaises(ValueError):
            add_tax(10, -0.1)


if __name__ == "__main__":
    unittest.main()

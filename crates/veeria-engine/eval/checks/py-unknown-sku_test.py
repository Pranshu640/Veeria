import unittest

from app.cart import cart_total
from app.pricing import unit_price


class SkuTest(unittest.TestCase):
    def test_unknown(self):
        with self.assertRaises(ValueError) as e:
            unit_price("kiwi")
        self.assertIn("kiwi", str(e.exception))

    def test_zero_qty_skipped(self):
        self.assertAlmostEqual(cart_total([{"sku": "kiwi", "qty": 0}, {"sku": "pear", "qty": 2}]), 1.5)


if __name__ == "__main__":
    unittest.main()

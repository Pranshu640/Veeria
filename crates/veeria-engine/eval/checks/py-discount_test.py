import unittest

from app.cart import cart_total
from app.discounts import apply_discount


class DiscountTest(unittest.TestCase):
    def test_codes(self):
        self.assertAlmostEqual(apply_discount(10, "SAVE10"), 9)
        self.assertAlmostEqual(apply_discount(10, "HALF"), 5)
        with self.assertRaises(ValueError):
            apply_discount(10, "NOPE")

    def test_cart(self):
        items = [{"sku": "apple", "qty": 4}]
        self.assertAlmostEqual(cart_total(items), 2)
        self.assertAlmostEqual(cart_total(items, "HALF"), 1)


if __name__ == "__main__":
    unittest.main()

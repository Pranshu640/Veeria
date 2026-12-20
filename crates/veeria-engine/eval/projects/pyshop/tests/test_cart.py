import unittest

from app.cart import cart_total, item_count


class CartTest(unittest.TestCase):
    def test_total(self):
        self.assertAlmostEqual(cart_total([{"sku": "apple", "qty": 2}, {"sku": "pear", "qty": 1}]), 1.75)

    def test_count(self):
        self.assertEqual(item_count([{"sku": "apple", "qty": 2}, {"sku": "fig", "qty": 3}]), 5)


if __name__ == "__main__":
    unittest.main()

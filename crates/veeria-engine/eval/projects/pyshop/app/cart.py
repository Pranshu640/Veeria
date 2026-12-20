from app.pricing import unit_price


def cart_total(items):
    total = 0
    for item in items:
        total += unit_price(item["sku"]) * item["qty"]
    return total


def item_count(items):
    return sum(item["qty"] for item in items)

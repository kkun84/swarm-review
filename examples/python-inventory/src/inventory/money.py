from decimal import ROUND_HALF_UP, Decimal


def to_yen(amount: Decimal) -> int:
    return int(amount.quantize(Decimal("1"), rounding=ROUND_HALF_UP))


def total_price(unit_price: Decimal, quantity: int) -> Decimal:
    if quantity < 0:
        raise ValueError("数量は0以上にしてください")
    return unit_price * quantity

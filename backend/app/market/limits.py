"""상한가·하한가: 기준가(전일 종가) ±30%, 호가 단위에 맞춰 범위 안쪽으로 맞춘다

상한가는 기준가 × 1.3을 그 가격대의 호가 단위로 내림, 하한가는 기준가 × 0.7을 올림한다.
예) 기준가 72,000원 → 상한가 93,600원, 하한가 50,400원
"""

import math

from app.edu.orderbook import tick_size

LIMIT_PCT = 30


def price_limits(base_price: float | None, tick: int | None = None) -> tuple[int, int] | None:
    """(하한가, 상한가). 기준가를 모르면 None

    tick: 그 종목에서 실제로 쓰는 호가 단위 (가상계좌는 분봉에서 구한 값). 없으면 거래소 표를 쓴다.
    """
    if not base_price or base_price <= 0:
        return None
    raw_upper = base_price * (100 + LIMIT_PCT) / 100
    raw_lower = base_price * (100 - LIMIT_PCT) / 100
    up_tick = tick or tick_size(raw_upper)
    low_tick = tick or tick_size(raw_lower)
    # 부동소수 오차(93,600.00000001 등)로 한 호가 밀리지 않게 조금 깎고 반올림한다
    upper = math.floor(round(raw_upper / up_tick, 6)) * up_tick
    lower = math.ceil(round(raw_lower / low_tick, 6)) * low_tick
    return lower, upper


def violation(price: float, limits: tuple[int, int] | None) -> tuple[str, str, dict] | None:
    """지정가가 범위 밖이면 (code, message, data), 안이면 None"""
    if not limits:
        return None
    lower, upper = limits
    if price > upper:
        return "PRICE_ABOVE_UPPER_LIMIT", f"상한가({upper:,}원)보다 높게 주문할 수 없어요", {"upper_limit": upper}
    if price < lower:
        return "PRICE_BELOW_LOWER_LIMIT", f"하한가({lower:,}원)보다 낮게 주문할 수 없어요", {"lower_limit": lower}
    return None


def base_from_quote(quote: dict | None) -> float | None:
    """시세에서 기준가 구하기: 전일 대비(change)가 있으면 현재가 − 전일 대비, 없으면 None"""
    if not quote or not quote.get("price") or quote.get("change") is None:
        return None
    return quote["price"] - quote["change"]


def fields(limits: tuple[int, int] | None, base_price: float | None) -> dict:
    """호가창 응답에 붙일 필드"""
    if not limits:
        return {"base_price": None, "upper_limit": None, "lower_limit": None}
    return {"base_price": round(base_price), "upper_limit": limits[1], "lower_limit": limits[0]}


def clip_book(book: dict, limits: tuple[int, int] | None) -> dict:
    """호가창에서 상한가·하한가 밖의 호가를 뺀다"""
    if limits:
        lower, upper = limits
        book["asks"] = [a for a in book["asks"] if lower <= a["price"] <= upper]
        book["bids"] = [b for b in book["bids"] if lower <= b["price"] <= upper]
        book["total_ask"] = sum(a["quantity"] for a in book["asks"])
        book["total_bid"] = sum(b["quantity"] for b in book["bids"])
    return book

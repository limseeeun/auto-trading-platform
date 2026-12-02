"""타임머신 트레이딩 세션 (직접 매매 모드)

과거 특정 날짜로 돌아가 그날까지의 차트만 보면서 하루씩(또는 자동 재생으로) 시간을 진행하고,
여러 종목을 골라 가며 직접 매수·매도한다. 미래 시세는 서버가 보내지 않으므로 '미리 보기'가 불가능하다.
종료하면 같은 기간의 단순 보유, 대표 전략 백테스트와 성과를 비교한다.

- 달력(calendar): 출발할 때 고른 첫 종목의 거래일. 하루 진행 = 달력에서 한 칸 이동
- 지금 보는 종목(symbol): 차트·주문 기본 대상. focus()로 바꾼다
- 다른 종목 가격은 '오늘 이전 마지막 일봉'으로 평가하고, 주문은 오늘 일봉이 있을 때만 받는다

세션 상태는 dict로 관리하고 API 계층에서 Redis에 저장한다.
book: {종목코드: 일봉 목록}. 달력·지금 보는 종목·보유 종목의 일봉이 들어 있어야 한다.
테스트 편의를 위해 일봉 목록 하나만 넘기면 달력 종목의 일봉으로 본다.
"""

import bisect
import uuid
from datetime import datetime, timezone

from app.backtest.engine import max_drawdown_pct, run_backtest, summarize
from app.backtest.presets import COMPARE_PRESETS
from app.strategy.indicators import chart_series, clean

WARMUP = 60  # 시작일 이전에 필요한 일봉 수 (지표 계산용)
VISIBLE = 120  # 화면에 보여줄 과거 일봉 수
FEE_PCT = 0.015
MAX_WATCH = 20  # 담아 둔 종목 최대 개수


class SessionError(ValueError):
    pass


def create(
    bars: list[dict],
    symbol: str,
    name: str,
    start_date: str,
    initial_cash: float,
    *,
    fee_pct: float = FEE_PCT,
    currency: str = "KRW",
) -> dict:
    idx = next((i for i, b in enumerate(bars) if b["date"] >= start_date), None)
    if idx is None or idx < WARMUP or idx > len(bars) - 20:
        lo, hi = bars[min(WARMUP, len(bars) - 1)]["date"], bars[max(len(bars) - 20, 0)]["date"]
        raise SessionError(f"시작일은 {lo} ~ {hi} 사이여야 합니다")
    return {
        "id": uuid.uuid4().hex[:12],
        "calendar": symbol,
        "symbol": symbol,
        "name": name,
        "names": {symbol: name},
        "watch": [symbol],
        "start_index": idx,
        "cursor": idx,
        "initial_cash": float(initial_cash),
        "fee_pct": float(fee_pct),
        "currency": currency,
        "cash": float(initial_cash),
        "positions": {},  # {종목: {"qty": 수량, "avg_price": 평균 단가}}
        "trades": [],
        "equity": [{"date": bars[idx]["date"], "equity": float(initial_cash)}],
        "finished": False,
        "created_at": datetime.now(timezone.utc).isoformat(),
    }


# ---------- 조회 도우미 ----------
def _book(st: dict, bars) -> dict[str, list[dict]]:
    return bars if isinstance(bars, dict) else {st["calendar"]: bars}


def _decimals(st: dict) -> int:
    return 2 if st.get("currency") == "USD" else 0


def calendar(st: dict, book) -> list[dict]:
    return _book(st, book)[st["calendar"]]


def today(st: dict, book) -> str:
    return calendar(st, book)[st["cursor"]]["date"]


def bar_index(bars: list[dict], day: str) -> int | None:
    """day 이전(포함) 마지막 일봉 위치. 그 전에 일봉이 없으면 None"""
    i = bisect.bisect_right(bars, day, key=lambda b: b["date"]) - 1
    return i if i >= 0 else None


def price_of(book: dict, symbol: str, day: str) -> float | None:
    bars = book.get(symbol) or []
    i = bar_index(bars, day)
    return None if i is None else bars[i]["close"]


def symbols_needed(st: dict, extra: tuple[str, ...] = ()) -> list[str]:
    """이 세션을 계산하는 데 일봉이 필요한 종목 (달력, 지금 보는 종목, 보유 종목)"""
    out = [st["calendar"], st["symbol"], *st["positions"], *extra]
    return list(dict.fromkeys(out))


def _equity(st: dict, book: dict, day: str) -> float:
    value = st["cash"]
    for sym, p in st["positions"].items():
        px = price_of(book, sym, day)
        value += p["qty"] * (px if px is not None else p["avg_price"])
    return value


def chart_range(bars: list[dict], start_day: str, end_day: str, pad: int = 10) -> list[dict]:
    """start_day 조금 앞(pad 거래일)부터 end_day까지 차트 (복기 화면용, 미래 없음)"""
    end = bar_index(bars, end_day)
    if end is None:
        return []
    start = bar_index(bars, start_day)
    return _chart(bars, end, lo=max(0, (start or 0) - pad))


def _chart(bars: list[dict], end: int, lo: int | None = None) -> list[dict]:
    past = bars[: end + 1]
    series = chart_series([b["close"] for b in past])
    lo = max(0, end + 1 - VISIBLE) if lo is None else lo
    return [
        {
            "date": b["date"],
            "open": b["open"],
            "high": b["high"],
            "low": b["low"],
            "close": b["close"],
            "volume": b["volume"],
            **{k: clean(v[i]) for k, v in series.items()},
        }
        for i, b in enumerate(past)
        if i >= lo
    ]


def positions(st: dict, book, day: str | None = None) -> list[dict]:
    """보유 종목 평가 (평가금액 큰 순)"""
    book = _book(st, book)
    day = day or today(st, book)
    d = _decimals(st)
    equity = _equity(st, book, day)
    rows = []
    for sym, p in st["positions"].items():
        px = price_of(book, sym, day) or p["avg_price"]
        value = p["qty"] * px
        rows.append(
            {
                "symbol": sym,
                "name": st["names"].get(sym, sym),
                "qty": p["qty"],
                "avg_price": round(p["avg_price"], d),
                "price": px,
                "value": round(value, d),
                "pnl": round(p["qty"] * (px - p["avg_price"]), d),
                "pnl_pct": round((px / p["avg_price"] - 1) * 100, 2) if p["avg_price"] else None,
                "weight_pct": round(value / equity * 100, 1) if equity > 0 else 0,
            }
        )
    rows.sort(key=lambda r: r["value"], reverse=True)
    return rows


def view(st: dict, bars) -> dict:
    """현재 날짜까지의 차트와 계좌 상태 (미래 데이터 없음)"""
    book = _book(st, bars)
    cal = book[st["calendar"]]
    cur = st["cursor"]
    day = cal[cur]["date"]
    fbars = book[st["symbol"]]
    fi = bar_index(fbars, day)
    if fi is None:
        raise SessionError("이 날짜에는 이 종목의 시세가 없어요")
    price = fbars[fi]["close"]
    prev = fbars[fi - 1]["close"] if fi > 0 else None
    d = _decimals(st)
    equity = _equity(st, book, day)
    held = st["positions"].get(st["symbol"])
    rows = positions(st, book, day)
    return {
        "id": st["id"],
        "symbol": st["symbol"],
        "name": st["name"],
        "calendar": st["calendar"],
        "source": fbars[fi].get("source", "synthetic"),
        "tradable": fbars[fi]["date"] == day,  # 오늘 일봉이 없으면(거래정지 등) 주문 불가
        "date": day,
        "start_date": cal[st["start_index"]]["date"],
        "end_date": cal[-1]["date"],
        "days_passed": cur - st["start_index"],
        "days_left": len(cal) - 1 - cur,
        "price": price,
        "change_pct": round((price / prev - 1) * 100, 2) if prev else None,
        "chart": _chart(fbars, fi),
        "account": {
            "cash": round(st["cash"], d),
            "equity": round(equity, d),
            "stock_value": round(equity - st["cash"], d),
            "return_pct": round((equity / st["initial_cash"] - 1) * 100, 2),
            "positions": rows,
            # 지금 보는 종목 기준 (예전 화면 호환)
            "qty": held["qty"] if held else 0,
            "avg_price": round(held["avg_price"], d) if held else 0,
            "unrealized_pct": round((price / held["avg_price"] - 1) * 100, 2) if held else None,
        },
        "watch": [{"symbol": s, "name": st["names"].get(s, s)} for s in st["watch"]],
        "trades": st["trades"],
        "finished": st["finished"],
        "currency": st.get("currency", "KRW"),
    }


# ---------- 진행 ----------
def focus(st: dict, bars, symbol: str, name: str) -> dict:
    """지금 보는 종목을 바꾼다 (담은 종목 목록 맨 앞에 추가)"""
    book = _book(st, bars)
    if bar_index(book.get(symbol) or [], today(st, book)) is None:
        raise SessionError("이 날짜에는 아직 시세가 없는 종목이에요 (상장 전일 수 있어요)")
    st["symbol"], st["name"] = symbol, name
    st["names"][symbol] = name
    st["watch"] = [symbol, *[s for s in st["watch"] if s != symbol]][:MAX_WATCH]
    return st


def unwatch(st: dict, symbol: str) -> dict:
    if symbol == st["symbol"] or symbol == st["calendar"] or symbol in st["positions"]:
        raise SessionError("지금 보는 종목이나 보유 중인 종목은 뺄 수 없어요")
    st["watch"] = [s for s in st["watch"] if s != symbol]
    return st


def step(st: dict, bars, days: int = 1, until: str | None = None) -> dict:
    """하루씩 진행. until(YYYY-MM-DD)을 주면 그 날짜(그 전 마지막 거래일)까지 한 번에 간다"""
    if st["finished"]:
        raise SessionError("이미 종료된 세션입니다")
    book = _book(st, bars)
    cal = book[st["calendar"]]
    if until is not None:
        if until <= cal[st["cursor"]]["date"]:
            raise SessionError("지금보다 뒤의 날짜만 고를 수 있어요 (과거로는 돌아갈 수 없어요)")
        target = bar_index(cal, until)
        days = target - st["cursor"]
    else:
        days = max(1, min(days, 60))
    for _ in range(days):
        if st["cursor"] >= len(cal) - 1:
            break
        st["cursor"] += 1
        day = cal[st["cursor"]]["date"]
        st["equity"].append({"date": day, "equity": _equity(st, book, day)})
    return st


def order(st: dict, bars, side: str, qty: int, symbol: str | None = None) -> dict:
    if st["finished"]:
        raise SessionError("이미 종료된 세션입니다")
    book = _book(st, bars)
    symbol = symbol or st["symbol"]
    day = today(st, book)
    sbars = book.get(symbol) or []
    i = bar_index(sbars, day)
    if i is None or sbars[i]["date"] != day:
        raise SessionError("이 종목은 오늘 거래가 없었어요 (휴장·거래정지)")
    price = sbars[i]["close"]
    fee = st.get("fee_pct", FEE_PCT) / 100
    if qty <= 0:
        raise SessionError("수량은 1 이상이어야 합니다")
    pos = st["positions"].get(symbol, {"qty": 0, "avg_price": 0.0})
    pnl = amount = None
    if side == "buy":
        cost = qty * price * (1 + fee)
        if cost > st["cash"]:
            raise SessionError(f"현금이 부족합니다 (최대 {int(st['cash'] // (price * (1 + fee)))}주)")
        pos["avg_price"] = (pos["avg_price"] * pos["qty"] + price * qty) / (pos["qty"] + qty)
        pos["qty"] += qty
        st["cash"] -= cost
        st["positions"][symbol] = pos
    elif side == "sell":
        if qty > pos["qty"]:
            raise SessionError(f"보유 수량이 부족합니다 (보유 {pos['qty']}주)")
        st["cash"] += qty * price * (1 - fee)
        pnl = round((price * (1 - fee) / (pos["avg_price"] * (1 + fee)) - 1) * 100, 2)
        amount = round(qty * (price * (1 - fee) - pos["avg_price"] * (1 + fee)), _decimals(st))
        pos["qty"] -= qty
        if pos["qty"] == 0:
            st["positions"].pop(symbol, None)
    else:
        raise SessionError("side는 buy 또는 sell")
    st["trades"].append(
        {
            "date": day,
            "symbol": symbol,
            "name": st["names"].get(symbol, symbol),
            "side": side,
            "quantity": qty,
            "price": price,
            "return_pct": pnl,
            "pnl": amount,
        }
    )
    st["equity"][-1]["equity"] = _equity(st, book, day)
    return st


def by_symbol(st: dict, bars) -> list[dict]:
    """종목별 성적: 매매 횟수, 실현손익, 남은 보유 평가손익"""
    book = _book(st, bars)
    held = {p["symbol"]: p for p in positions(st, book)}
    out: dict[str, dict] = {}
    for t in st["trades"]:
        sym = t.get("symbol", st["calendar"])
        row = out.setdefault(
            sym, {"symbol": sym, "name": st["names"].get(sym, sym), "trades": 0, "realized_pnl": 0.0}
        )
        row["trades"] += 1
        row["realized_pnl"] += t.get("pnl") or 0
    d = _decimals(st)
    for sym, row in out.items():
        p = held.get(sym)
        row["realized_pnl"] = round(row["realized_pnl"], d)
        row["qty"] = p["qty"] if p else 0
        row["unrealized_pnl"] = p["pnl"] if p else 0
        row["total_pnl"] = round(row["realized_pnl"] + row["unrealized_pnl"], d)
    return sorted(out.values(), key=lambda r: r["total_pnl"], reverse=True)


def finish(st: dict, bars) -> dict:
    """종료: 내 성과 vs 단순 보유(첫 종목) vs 대표 전략(첫 종목)"""
    book = _book(st, bars)
    cal = book[st["calendar"]]
    st["finished"] = True
    s, e = st["start_index"], st["cursor"]
    period = cal[s : e + 1]
    first, last = cal[s]["close"], cal[e]["close"]
    trades = [{"return_pct": t["return_pct"]} for t in st["trades"] if t["side"] == "sell"]
    mine = summarize(st["initial_cash"], [p["equity"] for p in st["equity"]], trades, first, last)
    base = st["names"].get(st["calendar"], st["calendar"])

    compare = [
        {
            "name": "나의 매매",
            "return_pct": mine["total_return_pct"],
            "max_drawdown_pct": mine["max_drawdown_pct"],
            "trades": len(st["trades"]),
            "me": True,
        },
        {
            "name": f"{base} 단순 보유",
            "return_pct": mine["buy_and_hold_pct"],
            "max_drawdown_pct": max_drawdown_pct([b["close"] for b in period]),
            "trades": 1,
        },
    ]
    if e - s >= 5:
        for p in COMPARE_PRESETS:
            r = run_backtest(
                cal[: e + 1],
                p["buy_conditions"],
                p["sell_conditions"],
                start_index=s,
                initial_cash=st["initial_cash"],
                fee_pct=st.get("fee_pct", FEE_PCT),
            )["metrics"]
            compare.append(
                {
                    "name": f"{p['name']} ({base})",
                    "return_pct": r["total_return_pct"],
                    "max_drawdown_pct": r["max_drawdown_pct"],
                    "trades": r["trades"],
                }
            )
    compare.sort(key=lambda x: x["return_pct"], reverse=True)
    d = _decimals(st)

    return {
        "period": {"start": period[0]["date"], "end": period[-1]["date"], "days": len(period)},
        "currency": st.get("currency", "KRW"),
        "benchmark": base,
        "metrics": mine,
        "ranking": compare,
        "by_symbol": by_symbol(st, book),
        "equity": [
            {
                "date": p["date"],
                "equity": round(p["equity"], d),
                "buy_and_hold": round(st["initial_cash"] * b["close"] / first, d),
            }
            for p, b in zip(st["equity"], period, strict=False)
        ],
    }

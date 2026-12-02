"""타임머신 거래 복기 리포트 분석 엔진

직접 매매 세션의 매매 기록을 그 시점의 차트·공시와 함께 다시 보면서, 초보자가 자주 하는
매매 습관 4가지를 규칙으로 찾아낸다. ai/anomaly/rules.py처럼 규칙마다 함수 하나이고,
기준값은 ReviewConfig로 바꿀 수 있다.

- 추격 매수 (chase_buy): 매수일 기준 5거래일 수익률 +10% 이상이거나 RSI(14) 70 이상에서 매수
- 손절 기준 미준수 (stop_loss_ignored): 종가가 평균 단가 대비 -7%(손절선)를 깬 뒤 다음 거래일까지 팔지 않고 계속 보유
- 뉴스 영향 매수 (news_chase): 공시·실적 발표 당일이나 다음 거래일, 이미 공시 전날 종가보다 +5% 오른 상태에서 매수
- 자금 과도 집중 (over_concentration): 한 번의 매수에 그 시점 총자산의 50% 이상을 사용

입력은 세션 dict에 의존하지 않는 단순한 형태라서, 다른 화면(가상계좌 등)의 매매 기록에도 쓸 수 있다.
- trades: [{"date": "YYYY-MM-DD", "side": "buy"|"sell", "quantity": int, "price": float}, ...] (시간순)
- bars:   [{"date", "open", "high", "low", "close", "volume"}, ...] (날짜순 일봉, 매매일 이전 구간 포함)
- events: [{"date", "category", "title", "symbol"}, ...] (공시·실적 등)
"""

from dataclasses import asdict, dataclass, field

import numpy as np

from app.strategy.indicators import compute

FEE_PCT = 0.015
NEWS_CATEGORIES = ("공시", "실적")  # 종목 자체의 공식 발표만 (시장 전체 금리 발표, 뉴스 기사는 제외)


@dataclass
class ReviewConfig:
    chase_days: int = 5
    chase_return_pct: float = 10.0
    chase_rsi: float = 70.0
    stop_loss_pct: float = 7.0
    stop_grace_days: int = 2  # 손절선을 깬 날이나 다음 거래일까지 팔면 지킨 것으로 본다
    news_window_days: int = 1  # 공시 당일(0)과 다음 거래일(1)까지
    news_rise_pct: float = 5.0
    concentration_pct: float = 50.0


RULES = {
    "chase_buy": {
        "title": "추격 매수",
        "description": "이미 많이 오른 뒤(5거래일 +10% 이상 또는 RSI 70 이상)에 따라 산 매수",
        "advice": "급등 직후에는 되돌림이 잦아요. 눌림을 기다리거나 나눠서 사는 연습을 해 보세요.",
    },
    "stop_loss_ignored": {
        "title": "손절 기준 미준수",
        "description": "평균 단가 대비 손절선 아래로 내려간 뒤에도 팔지 않고 버틴 경우",
        "advice": "매수 전에 손절선을 정하고, 닿으면 기계적으로 지키는 습관이 손실을 작게 만들어요.",
    },
    "news_chase": {
        "title": "뉴스 영향 매수",
        "description": "공시·실적 발표 당일이나 다음 날, 이미 크게 오른 가격에 산 매수",
        "advice": "발표 직후 급등은 기대가 이미 반영된 경우가 많아요. 내용을 읽고 하루 이틀 지켜본 뒤 판단해 보세요.",
    },
    "over_concentration": {
        "title": "자금 과도 집중",
        "description": "한 번의 매수에 총자산의 절반 이상을 넣은 경우",
        "advice": "한 번에 몰아 사면 예상이 틀렸을 때 회복이 어려워요. 2~3번에 나눠 사 보세요.",
    },
}
SEVERITY_PENALTY = {"high": 15, "medium": 8}


@dataclass
class Finding:
    rule: str
    date: str
    severity: str  # high | medium
    message: str
    trade_index: int | None = None
    metrics: dict = field(default_factory=dict)

    def to_dict(self) -> dict:
        d = asdict(self)
        d["title"] = RULES[self.rule]["title"]
        return d


def _josa(word: str, with_batchim: str, without: str) -> str:
    """받침에 맞는 조사 (예: 집중이 / 매수가)"""
    code = ord(word[-1]) - 0xAC00
    return with_batchim if 0 <= code <= 11171 and code % 28 else without


def _index_by_date(bars: list[dict]) -> dict[str, int]:
    return {b["date"]: i for i, b in enumerate(bars)}


def _bar_index(bars: list[dict], by_date: dict[str, int], day: str) -> int | None:
    """그 날짜의 일봉 위치. 휴장일이면 그 직후 거래일"""
    if day in by_date:
        return by_date[day]
    return next((i for i, b in enumerate(bars) if b["date"] >= day), None)


# ---------- 규칙 1: 추격 매수 ----------
def chase_buys(trades: list[dict], bars: list[dict], rsi: np.ndarray, cfg: ReviewConfig) -> list[Finding]:
    by_date = _index_by_date(bars)
    found = []
    for k, t in enumerate(trades):
        if t["side"] != "buy" or t["date"] not in by_date:
            continue
        i = by_date[t["date"]]
        ret = None
        if i >= cfg.chase_days and bars[i - cfg.chase_days]["close"] > 0:
            ret = (t["price"] / bars[i - cfg.chase_days]["close"] - 1) * 100
        r = None if np.isnan(rsi[i]) else float(rsi[i])
        hot_ret = ret is not None and ret >= cfg.chase_return_pct
        hot_rsi = r is not None and r >= cfg.chase_rsi
        if not (hot_ret or hot_rsi):
            continue
        run = f"{cfg.chase_days}거래일 동안 {ret:+.1f}% " if hot_ret else ""
        if hot_ret and hot_rsi:
            msg = f"{run}오르고 RSI {r:.0f}로 과열된 상태에서 매수했어요"
        elif hot_ret:
            msg = f"{run}오른 상태에서 매수했어요"
        else:
            msg = f"RSI {r:.0f}로 과열된 상태에서 매수했어요"
        found.append(
            Finding(
                "chase_buy",
                t["date"],
                "high" if hot_ret and hot_rsi else "medium",
                msg,
                k,
                {"return_pct": None if ret is None else round(ret, 2), "rsi": None if r is None else round(r, 1)},
            )
        )
    return found


# ---------- 규칙 2: 손절 기준 미준수 ----------
def ignored_stop_losses(trades: list[dict], bars: list[dict], end_index: int, cfg: ReviewConfig) -> list[Finding]:
    """보유 구간마다 종가가 손절선(평균 단가 × (1 - 손절%))을 처음 깬 날을 찾고,
    그날부터 stop_grace_days거래일 안에(기본: 그날이나 다음 거래일) 전량 매도하지 않았으면 미준수로 본다."""
    by_date = _index_by_date(bars)
    found = []
    qty, avg, breach = 0, 0.0, None  # breach: (bar index, 그날 종가, 손절선)
    by_day: dict[str, list[tuple[int, dict]]] = {}
    for k, t in enumerate(trades):
        by_day.setdefault(t["date"], []).append((k, t))
    start = min((by_date[t["date"]] for t in trades if t["date"] in by_date), default=end_index + 1)

    def close_breach(sell_k: int | None, i: int, price: float, still_holding: bool) -> None:
        bi, bclose, line = breach
        held = i - bi
        if held < cfg.stop_grace_days:
            return
        extra = (price / bclose - 1) * 100
        loss = (price / avg - 1) * 100
        outcome = "아직 보유 중" if still_holding else f"{bars[i]['date']}에 매도"
        head = f"손절선 -{cfg.stop_loss_pct:g}%를 깬 뒤 {held}거래일 더 버텼"
        if extra < 0:
            msg = f"{head}고, 손실이 {loss:.1f}%까지 커졌어요 ({outcome})"
        else:
            msg = f"{head}어요. 이번엔 손실이 줄었지만 운에 기댄 결과예요 ({outcome})"
        found.append(
            Finding(
                "stop_loss_ignored",
                bars[bi]["date"],
                "high" if extra < 0 else "medium",
                msg,
                sell_k,
                {
                    "breach_date": bars[bi]["date"],
                    "stop_price": round(line),
                    "held_days_after_breach": held,
                    "exit_date": None if still_holding else bars[i]["date"],
                    "exit_return_pct": round(loss, 2),
                    "extra_move_pct": round(extra, 2),
                },
            )
        )

    for i in range(start, min(end_index, len(bars) - 1) + 1):
        day = bars[i]["date"]
        # 1) 그날 종가로 손절선 확인 (그날 매매 전 보유분 기준)
        if qty and breach is None:
            line = avg * (1 - cfg.stop_loss_pct / 100)
            if bars[i]["close"] <= line:
                breach = (i, bars[i]["close"], line)
        # 2) 그날 매매 반영
        for k, t in by_day.get(day, []):
            if t["side"] == "buy":
                avg = (avg * qty + t["price"] * t["quantity"]) / (qty + t["quantity"])
                qty += t["quantity"]
                if breach and bars[i]["close"] > avg * (1 - cfg.stop_loss_pct / 100):
                    breach = None  # 물타기로 평균 단가가 내려가 손절선 위로 돌아옴
            else:
                qty -= t["quantity"]
                if qty <= 0:
                    if breach:
                        close_breach(k, i, t["price"], still_holding=False)
                    qty, avg, breach = 0, 0.0, None
    if qty and breach:
        close_breach(None, min(end_index, len(bars) - 1), bars[min(end_index, len(bars) - 1)]["close"], True)
    return found


# ---------- 규칙 3: 뉴스 영향 매수 ----------
def news_chases(trades: list[dict], bars: list[dict], events: list[dict], cfg: ReviewConfig) -> list[Finding]:
    by_date = _index_by_date(bars)
    news = [e for e in events if e.get("category") in NEWS_CATEGORIES]
    found = []
    for k, t in enumerate(trades):
        if t["side"] != "buy" or t["date"] not in by_date:
            continue
        i = by_date[t["date"]]
        for e in news:
            ei = _bar_index(bars, by_date, e["date"])
            if ei is None or not (0 <= i - ei <= cfg.news_window_days) or ei == 0:
                continue
            prev_close = bars[ei - 1]["close"]  # 발표 전날 종가
            rise = (t["price"] / prev_close - 1) * 100 if prev_close else 0
            if rise >= cfg.news_rise_pct:
                when = "발표 당일" if i == ei else "발표 다음 거래일"
                found.append(
                    Finding(
                        "news_chase",
                        t["date"],
                        "high" if rise >= cfg.news_rise_pct * 2 else "medium",
                        f"'{e['title']}' {when}, 발표 전보다 이미 {rise:+.1f}% 오른 가격에 매수했어요",
                        k,
                        {"event_date": e["date"], "event_title": e["title"], "rise_pct": round(rise, 2)},
                    )
                )
                break
    return found


# ---------- 규칙 4: 자금 과도 집중 ----------
def over_concentrations(trades: list[dict], bars: list[dict], initial_cash: float, cfg: ReviewConfig) -> list[Finding]:
    found = []
    cash, qty = float(initial_cash), 0
    fee = FEE_PCT / 100
    for k, t in enumerate(trades):
        amount = t["quantity"] * t["price"]
        if t["side"] == "buy":
            equity = cash + qty * t["price"]  # 매수 직전 총자산 (보유 주식은 지금 가격으로 평가)
            share = amount * (1 + fee) / equity * 100 if equity > 0 else 0
            if share >= cfg.concentration_pct:
                found.append(
                    Finding(
                        "over_concentration",
                        t["date"],
                        "high" if share >= 90 else "medium",
                        f"한 번에 총자산의 {share:.0f}%를 매수했어요",
                        k,
                        {"share_pct": round(share, 1), "amount": round(amount)},
                    )
                )
            cash -= amount * (1 + fee)
            qty += t["quantity"]
        else:
            cash += amount * (1 - fee)
            qty -= t["quantity"]
    return found


def review(
    trades: list[dict],
    bars: list[dict],
    events: list[dict] | None = None,
    initial_cash: float = 10_000_000,
    end_date: str | None = None,
    cfg: ReviewConfig | None = None,
) -> dict:
    """거래 복기 리포트. end_date는 세션의 현재 날짜 (그 뒤 시세는 쓰지 않는다)"""
    cfg = cfg or ReviewConfig()
    if end_date:
        bars = [b for b in bars if b["date"] <= end_date]
    closes = np.array([b["close"] for b in bars], dtype=float)
    rsi = compute("RSI", closes, 14) if len(closes) else np.array([])
    end_index = len(bars) - 1

    findings = (
        chase_buys(trades, bars, rsi, cfg)
        + ignored_stop_losses(trades, bars, end_index, cfg)
        + news_chases(trades, bars, events or [], cfg)
        + over_concentrations(trades, bars, initial_cash, cfg)
    )
    return _report(trades, [(f, {}) for f in findings], cfg)


def _report(trades: list[dict], tagged: list[tuple[Finding, dict]], cfg: ReviewConfig) -> dict:
    """지적 사항 목록으로 점수·요약을 만든다. tagged: (지적 사항, 응답에 덧붙일 값)"""
    tagged.sort(key=lambda x: (x[0].date, list(RULES).index(x[0].rule)))
    findings = [f for f, _ in tagged]
    buys = [t for t in trades if t["side"] == "buy"]
    flagged_buys = {
        f.trade_index for f in findings if f.trade_index is not None and trades[f.trade_index]["side"] == "buy"
    }
    score = max(0, 100 - sum(SEVERITY_PENALTY[f.severity] for f in findings))
    by_rule = [
        {
            "rule": rule,
            **meta,
            "count": sum(1 for f in findings if f.rule == rule),
        }
        for rule, meta in RULES.items()
    ]
    worst = max(by_rule, key=lambda r: r["count"]) if findings else None
    return {
        "summary": {
            "trades": len(trades),
            "buys": len(buys),
            "flagged_buys": len(flagged_buys),
            "findings": len(findings),
            "score": score,
            "grade": "좋음" if score >= 85 else "보통" if score >= 60 else "개선 필요",
            "headline": (
                "규칙에 걸린 매매가 없어요. 원칙대로 매매했어요!"
                if not findings
                else f"'{worst['title']}'{_josa(worst['title'], '이', '가')} {worst['count']}번으로 가장 많았어요. "
                f"{worst['advice']}"
            ),
        },
        "rules": by_rule,
        "findings": [{**f.to_dict(), **extra} for f, extra in tagged],
        "config": asdict(cfg),
        "disclaimer": "교육용 분석이에요. 규칙에 걸렸다고 틀린 매매라는 뜻은 아니고, 돌아볼 지점이라는 뜻이에요.",
    }


# ---------- 여러 종목 세션 ----------
def _portfolio_concentrations(
    trades: list[dict], book: dict[str, list[dict]], initial_cash: float, cfg: ReviewConfig
) -> list[Finding]:
    """자금 과도 집중 (여러 종목): 매수 직전 총자산 = 현금 + 보유 종목을 그날 종가로 평가"""
    found = []
    cash = float(initial_cash)
    held: dict[str, int] = {}
    fee = FEE_PCT / 100

    def close_on(sym: str, day: str, fallback: float) -> float:
        bars = book.get(sym) or []
        px = fallback
        for b in bars:
            if b["date"] > day:
                break
            px = b["close"]
        return px

    last_price: dict[str, float] = {}
    for k, t in enumerate(trades):
        sym = t.get("symbol", "")
        amount = t["quantity"] * t["price"]
        last_price[sym] = t["price"]
        if t["side"] == "buy":
            equity = cash + sum(q * close_on(s, t["date"], last_price.get(s, 0)) for s, q in held.items() if q)
            share = amount * (1 + fee) / equity * 100 if equity > 0 else 0
            if share >= cfg.concentration_pct:
                found.append(
                    Finding(
                        "over_concentration",
                        t["date"],
                        "high" if share >= 90 else "medium",
                        f"한 번에 총자산의 {share:.0f}%를 매수했어요",
                        k,
                        {"share_pct": round(share, 1), "amount": round(amount)},
                    )
                )
            cash -= amount * (1 + fee)
            held[sym] = held.get(sym, 0) + t["quantity"]
        else:
            cash += amount * (1 - fee)
            held[sym] = held.get(sym, 0) - t["quantity"]
    return found


def review_portfolio(
    trades: list[dict],
    book: dict[str, list[dict]],
    events: dict[str, list[dict]] | None = None,
    initial_cash: float = 10_000_000,
    end_date: str | None = None,
    cfg: ReviewConfig | None = None,
    names: dict[str, str] | None = None,
) -> dict:
    """여러 종목을 매매한 세션의 복기. 종목별로 규칙 1~3을 돌리고, 자금 집중은 계좌 전체로 본다.

    trades: 세션 매매 기록 (각 매매에 symbol), book: {종목: 일봉}, events: {종목: 사건}
    지적 사항마다 symbol·name을 붙이고 trade_index는 세션 전체 매매 기록 기준이다.
    """
    cfg = cfg or ReviewConfig()
    events = events or {}
    names = names or {}
    tagged: list[tuple[Finding, dict]] = []
    symbols = list(dict.fromkeys(t["symbol"] for t in trades))
    for sym in symbols:
        idx = [k for k, t in enumerate(trades) if t["symbol"] == sym]
        sub = [trades[k] for k in idx]
        bars = [b for b in book.get(sym, []) if not end_date or b["date"] <= end_date]
        if not bars:
            continue
        closes = np.array([b["close"] for b in bars], dtype=float)
        rsi = compute("RSI", closes, 14)
        found = (
            chase_buys(sub, bars, rsi, cfg)
            + ignored_stop_losses(sub, bars, len(bars) - 1, cfg)
            + news_chases(sub, bars, events.get(sym, []), cfg)
        )
        for f in found:
            if f.trade_index is not None:
                f.trade_index = idx[f.trade_index]
            tagged.append((f, {"symbol": sym, "name": names.get(sym, sym)}))
    for f in _portfolio_concentrations(trades, book, initial_cash, cfg):
        sym = trades[f.trade_index]["symbol"]
        tagged.append((f, {"symbol": sym, "name": names.get(sym, sym)}))
    result = _report(trades, tagged, cfg)
    result["symbols"] = [{"symbol": s, "name": names.get(s, s)} for s in symbols]
    return result

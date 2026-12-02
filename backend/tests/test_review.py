"""타임머신 거래 복기 리포트 (추격 매수, 손절 기준 미준수, 뉴스 영향 매수, 자금 과도 집중)"""

from datetime import date, timedelta

from app.timemachine.review import ReviewConfig, review, review_portfolio


def make_bars(closes, start=date(2024, 1, 1)):
    days, d = [], start
    while len(days) < len(closes):
        if d.weekday() < 5:
            days.append(d.isoformat())
        d += timedelta(days=1)
    rows = zip(days, closes, strict=True)
    return [{"date": day, "open": c, "high": c, "low": c, "close": c, "volume": 1000} for day, c in rows]


def flat_then(path, n_flat=40, base=10000):
    """잔잔한 구간(RSI 계산용, 지그재그) 뒤에 path로 이어지는 종가"""
    flat = [base + (50 if i % 2 else -50) for i in range(n_flat)]
    return flat + path


def buy(day, qty, price):
    return {"date": day, "side": "buy", "quantity": qty, "price": price}


def sell(day, qty, price):
    return {"date": day, "side": "sell", "quantity": qty, "price": price}


def rules_of(r):
    return [f["rule"] for f in r["findings"]]


def test_clean_trading_has_no_findings():
    bars = make_bars(flat_then([10000] * 20))
    d = [b["date"] for b in bars]
    r = review([buy(d[42], 100, 10000), sell(d[50], 100, 10000)], bars)
    assert r["findings"] == [] and r["summary"]["score"] == 100 and r["summary"]["grade"] == "좋음"
    assert "원칙대로" in r["summary"]["headline"]


def test_chase_buy_after_10pct_run_and_rsi():
    path = [10000, 10300, 10600, 10900, 11200, 11500]  # 5거래일 +15%
    bars = make_bars(flat_then(path + [11500] * 5))
    i = 40 + 5
    r = review([buy(bars[i]["date"], 10, bars[i]["close"])], bars)
    f = r["findings"][0]
    assert f["rule"] == "chase_buy" and f["severity"] == "high"
    assert f["metrics"]["return_pct"] == 15.0 and f["metrics"]["rsi"] >= 70
    assert f["title"] == "추격 매수" and f["message"].startswith("5거래일 동안 +15.0% 오르고 RSI")
    assert r["summary"]["headline"].startswith("'추격 매수'가 1번으로")


def test_buying_on_quiet_day_is_not_chase():
    bars = make_bars(flat_then([10000] * 10))
    r = review([buy(bars[45]["date"], 10, 10000)], bars)
    assert "chase_buy" not in rules_of(r)


def test_stop_loss_ignored_and_loss_grew():
    path = [10000, 9800, 9500, 9200, 9000, 8800, 8500]  # 3번째 날 -8% (손절선 -7% 아래)
    bars = make_bars(flat_then(path))
    d = [b["date"] for b in bars]
    trades = [buy(d[40], 100, 10000), sell(d[46], 100, 8500)]
    f = [x for x in review(trades, bars)["findings"] if x["rule"] == "stop_loss_ignored"][0]
    assert f["metrics"]["breach_date"] == d[43] and f["metrics"]["held_days_after_breach"] == 3
    assert f["severity"] == "high" and f["metrics"]["exit_return_pct"] == -15.0 and "커졌어요" in f["message"]


def test_selling_by_next_day_keeps_stop_loss():
    path = [10000, 9800, 9500, 9200, 9000]
    bars = make_bars(flat_then(path))
    d = [b["date"] for b in bars]
    assert review([buy(d[40], 100, 10000), sell(d[44], 100, 9000)], bars)["findings"] == []  # 깬 다음 날 매도


def test_stop_loss_ignored_while_still_holding():
    bars = make_bars(flat_then([10000, 9500, 9200, 9000, 8900, 8800]))
    d = [b["date"] for b in bars]
    f = review([buy(d[40], 100, 10000)], bars)["findings"]
    hit = [x for x in f if x["rule"] == "stop_loss_ignored"][0]
    assert hit["metrics"]["exit_date"] is None and "아직 보유 중" in hit["message"]


def test_stop_loss_uses_session_end_date():
    bars = make_bars(flat_then([10000, 9500, 9200, 9000, 8900, 8800]))
    d = [b["date"] for b in bars]
    # 세션이 아직 손절선 깬 날에 머물러 있으면 '미래' 시세로 판단하지 않는다
    assert review([buy(d[40], 100, 10000)], bars, end_date=d[42])["findings"] == []


def test_news_chase_on_disclosure_day_and_next_day():
    bars = make_bars(flat_then([10000, 10000, 10700, 10900, 11000]))
    d = [b["date"] for b in bars]
    events = [
        {"date": d[42], "category": "공시", "title": "단일판매ㆍ공급계약체결", "symbol": "005930"},
        {"date": d[42], "category": "뉴스", "title": "기사", "symbol": "005930"},
    ]
    r = review([buy(d[43], 10, 10900)], bars, events)
    f = [x for x in r["findings"] if x["rule"] == "news_chase"]
    assert len(f) == 1 and f[0]["metrics"]["rise_pct"] == 9.0 and "다음 거래일" in f[0]["message"]
    # 이틀 뒤 매수는 해당 없음, 뉴스 기사만 있으면 해당 없음
    assert "news_chase" not in rules_of(review([buy(d[44], 10, 11000)], bars, events))
    assert "news_chase" not in rules_of(review([buy(d[43], 10, 10900)], bars, events[1:]))


def test_over_concentration_counts_current_equity():
    bars = make_bars(flat_then([10000] * 10))
    d = [b["date"] for b in bars]
    trades = [buy(d[41], 300, 10000), buy(d[43], 600, 10000)]  # 30% → 남은 자산 기준 60%
    f = [x for x in review(trades, bars, initial_cash=10_000_000)["findings"] if x["rule"] == "over_concentration"]
    assert len(f) == 1 and f[0]["trade_index"] == 1 and f[0]["metrics"]["share_pct"] == 60.0
    assert review(trades, bars)["summary"]["headline"].startswith("'자금 과도 집중'이 1번으로")


def test_summary_and_custom_config():
    path = [10000, 10300, 10600, 10900, 11200, 11500, 10500, 10400, 10300, 10200]
    bars = make_bars(flat_then(path))
    d = [b["date"] for b in bars]
    trades = [buy(d[45], 800, 11500)]  # 추격 + 몰빵 + (이후 -11%) 손절 미준수
    r = review(trades, bars)
    assert set(rules_of(r)) == {"chase_buy", "over_concentration", "stop_loss_ignored"}
    assert r["summary"]["flagged_buys"] == 1 and r["summary"]["score"] < 60 and r["summary"]["grade"] == "개선 필요"
    assert {x["rule"]: x["count"] for x in r["rules"]}["news_chase"] == 0
    loose = review(trades, bars, cfg=ReviewConfig(stop_loss_pct=15, concentration_pct=95))
    assert set(rules_of(loose)) == {"chase_buy"}


def test_portfolio_review_tags_symbols_and_keeps_trade_index():
    a = make_bars(flat_then([10000] * 10))
    b = make_bars(flat_then([10000, 10500, 11000, 11500, 12000, 12500, 12500, 12500, 12500, 12500]))
    day = a[-5]["date"]
    trades = [
        {**buy(a[-8]["date"], 100, 10000), "symbol": "A"},  # 총자산 10%
        {**buy(day, 300, 12500), "symbol": "B"},  # 5거래일 +25% 뒤 매수 → 추격 매수, 37.5%
    ]
    r = review_portfolio(trades, {"A": a, "B": b}, initial_cash=10_000_000, names={"A": "에이", "B": "비"})
    chase = [f for f in r["findings"] if f["rule"] == "chase_buy"]
    assert chase and chase[0]["symbol"] == "B" and chase[0]["name"] == "비" and chase[0]["trade_index"] == 1
    assert "over_concentration" not in rules_of(r)
    assert [s["symbol"] for s in r["symbols"]] == ["A", "B"]


def test_portfolio_concentration_counts_other_holdings():
    a = make_bars(flat_then([10000] * 10))
    b = make_bars(flat_then([10000] * 10))
    trades = [
        {**buy(a[-9]["date"], 500, 10000), "symbol": "A"},  # 50%
        {**buy(a[-8]["date"], 400, 10000), "symbol": "B"},  # 400만 / 총자산 1,000만 = 40% (보유 A 포함)
    ]
    r = review_portfolio(trades, {"A": a, "B": b}, initial_cash=10_000_000)
    hits = [f for f in r["findings"] if f["rule"] == "over_concentration"]
    assert [f["symbol"] for f in hits] == ["A"]

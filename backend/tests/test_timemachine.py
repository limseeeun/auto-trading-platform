from datetime import date

import pytest
from fastapi.testclient import TestClient

from app.backtest.engine import max_drawdown_pct, run_backtest
from app.history.models import PriceBar
from app.history.service import load_bars, sync_public_bars
from app.history.synthetic import generate_daily
from app.main import app
from app.timemachine import session as tm
from tests.conftest import login


def _bars(closes):
    return [{"date": f"2024-01-{i + 1:02d}" if i < 31 else f"2024-02-{i - 30:02d}", "open": c, "high": c, "low": c,
             "close": c, "volume": 1000} for i, c in enumerate(closes)]


# ---------- 가상 일봉 ----------
def test_synthetic_is_deterministic_and_business_days_only():
    a = generate_daily("005930", 70000, date(2024, 1, 1), date(2024, 3, 31))
    b = generate_daily("005930", 70000, date(2024, 1, 1), date(2024, 3, 31))
    assert a == b
    assert all(d["date"].weekday() < 5 for d in a)
    assert all(d["low"] <= min(d["open"], d["close"]) and d["high"] >= max(d["open"], d["close"]) for d in a)


def test_public_history_replaces_synthetic(sqlite_db):
    class Stocks:
        async def daily(self, symbol, start, end):
            return [
                {"date": "2024-01-02", "open": 100, "high": 110, "low": 90, "close": 105, "volume": 1234},
                {"date": "2024-01-03", "open": 105, "high": 120, "low": 100, "close": 115, "volume": 2345},
            ]

    import asyncio

    from app import db

    with db.new_session() as s:
        s.add(PriceBar(symbol="005930", date=date(2023, 12, 29), open=1, high=1, low=1, close=1, volume=1))
        s.commit()
        assert asyncio.run(sync_public_bars(s, Stocks(), "005930", date(2024, 1, 1), date(2024, 1, 31))) == 2
        bars = load_bars(s, "005930")
        assert [b["date"] for b in bars] == ["2024-01-02", "2024-01-03"]
        assert all(b["source"] == "public_data" for b in bars)


# ---------- 백테스트 엔진 ----------
def test_mdd():
    assert max_drawdown_pct([100, 120, 90, 130]) == -25.0


def test_backtest_buy_low_sell_high():
    closes = [100, 90, 80, 90, 100, 110, 120]
    buy = [{"left": {"name": "PRICE"}, "op": "<=", "right": 80}]
    sell = [{"left": {"name": "PRICE"}, "op": ">=", "right": 120}]
    r = run_backtest(_bars(closes), buy, sell, initial_cash=10_000, fee_pct=0)
    t = r["trades"][0]
    assert (t["entry_price"], t["exit_price"]) == (80, 120)
    assert t["return_pct"] == 50.0
    assert r["metrics"]["total_return_pct"] == 50.0  # 125주 * 80 = 10,000 → 125 * 120 = 15,000
    assert r["metrics"]["buy_and_hold_pct"] == 20.0
    assert [p["side"] for p in r["points"]] == ["buy", "sell"]


def test_backtest_stop_loss_and_open_position():
    closes = [100, 100, 95, 89, 100, 100]
    buy = [{"left": {"name": "PRICE"}, "op": ">=", "right": 100}]
    r = run_backtest(_bars(closes), buy, [], initial_cash=1000, fee_pct=0, stop_loss_pct=10)
    assert r["trades"][0]["exit_reason"].startswith("손절")
    assert r["trades"][-1]["exit_reason"] == "보유 중"  # 다시 매수 후 기간 종료


def test_backtest_does_not_use_future_data():
    """조건 평가에 그날 종가까지만 써야 한다: 마지막 날 가격을 바꿔도 이전 매매는 같아야 함"""
    closes = list(range(100, 140)) + list(range(140, 100, -1))
    buy = [{"left": {"name": "PRICE"}, "op": "cross_down", "right": {"name": "SMA", "period": 5}}]
    sell = [{"left": {"name": "PRICE"}, "op": "cross_up", "right": {"name": "SMA", "period": 5}}]
    a = run_backtest(_bars(closes), buy, sell, start_index=10)["trades"]
    b = run_backtest(_bars(closes[:-1] + [999]), buy, sell, start_index=10)["trades"]
    assert a[: len(a) - 1] == b[: len(a) - 1]


# ---------- 타임머신 세션 ----------
def test_session_flow():
    bars = [{**b, "date": b["date"].isoformat()} for b in generate_daily("005930", 70000, date(2024, 1, 1),
                                                                        date(2024, 12, 31))]
    st = tm.create(bars, "005930", "삼성전자", bars[80]["date"], 10_000_000)
    v = tm.view(st, bars)
    assert v["chart"][-1]["date"] == bars[80]["date"]  # 미래 데이터 없음
    assert len(v["chart"]) == 81 or len(v["chart"]) == tm.VISIBLE

    tm.order(st, bars, "buy", 10)
    with pytest.raises(tm.SessionError):
        tm.order(st, bars, "sell", 11)
    tm.step(st, bars, 20)
    tm.order(st, bars, "sell", 10)
    assert "005930" not in st["positions"] and st["trades"][-1]["return_pct"] is not None

    result = tm.finish(st, bars)
    names = [r["name"] for r in result["ranking"]]
    assert "나의 매매" in names and "삼성전자 단순 보유" in names and len(names) == 5
    with pytest.raises(tm.SessionError):
        tm.step(st, bars)


def test_session_start_date_validation():
    bars = [{**b, "date": b["date"].isoformat()} for b in generate_daily("005930", 70000, date(2024, 1, 1),
                                                                        date(2024, 6, 30))]
    with pytest.raises(tm.SessionError):
        tm.create(bars, "005930", "삼성전자", bars[10]["date"], 1_000_000)  # 워밍업 부족


def test_overseas_session_uses_dollars_and_overseas_fee():
    bars = [
        {**b, "date": b["date"].isoformat()}
        for b in generate_daily("AAPL", 200, date(2024, 1, 1), date(2024, 12, 31))
    ]
    st = tm.create(
        bars,
        "AAPL",
        "Apple",
        bars[80]["date"],
        100_000,
        fee_pct=0.25,
        currency="USD",
    )
    price = bars[80]["close"]
    tm.order(st, bars, "buy", 10)
    view = tm.view(st, bars)
    assert view["currency"] == "USD"
    assert view["account"]["cash"] == round(100_000 - price * 10 * 1.0025, 2)
    assert tm.finish(st, bars)["currency"] == "USD"


def _daily(symbol, base, start=date(2024, 1, 1), end=date(2024, 12, 31)):
    return [{**b, "date": b["date"].isoformat()} for b in generate_daily(symbol, base, start, end)]


def test_multi_stock_session_trades_several_symbols():
    a, b = _daily("005930", 70000), _daily("000660", 180000)
    book = {"005930": a, "000660": b}
    st = tm.create(a, "005930", "삼성전자", a[80]["date"], 10_000_000)
    tm.order(st, book, "buy", 10)  # 지금 보는 종목(삼성전자)
    tm.focus(st, book, "000660", "SK하이닉스")
    tm.order(st, book, "buy", 5)  # 이제 SK하이닉스
    v = tm.view(st, book)
    assert v["symbol"] == "000660" and v["chart"][-1]["date"] == a[80]["date"]
    assert [w["symbol"] for w in v["watch"]] == ["000660", "005930"]
    held = {p["symbol"]: p for p in v["account"]["positions"]}
    assert held["005930"]["qty"] == 10 and held["000660"]["qty"] == 5
    assert v["account"]["equity"] == round(st["cash"] + 10 * a[80]["close"] + 5 * b[80]["close"])
    assert v["account"]["qty"] == 5  # 지금 보는 종목 기준
    assert {t["symbol"] for t in st["trades"]} == {"005930", "000660"}

    tm.step(st, book, 10)
    tm.order(st, book, "sell", 10, "005930")  # 보고 있지 않은 보유 종목도 팔 수 있다
    with pytest.raises(tm.SessionError):
        tm.unwatch(st, "000660")  # 보유 중
    result = tm.finish(st, book)
    rows = {r["symbol"]: r for r in result["by_symbol"]}
    assert rows["005930"]["qty"] == 0 and rows["005930"]["realized_pnl"] == st["trades"][-1]["pnl"]
    assert rows["000660"]["qty"] == 5 and rows["000660"]["trades"] == 1
    assert result["benchmark"] == "삼성전자"


def test_multi_stock_rejects_symbol_without_bar_today():
    a = _daily("005930", 70000)
    late = _daily("373220", 400000, start=date(2024, 6, 3))  # 세션 날짜 이후에 시세가 생기는 종목
    book = {"005930": a, "373220": late}
    st = tm.create(a, "005930", "삼성전자", a[80]["date"], 10_000_000)
    with pytest.raises(tm.SessionError):
        tm.focus(st, book, "373220", "LG에너지솔루션")
    with pytest.raises(tm.SessionError):
        tm.order(st, book, "buy", 1, "373220")


# ---------- API ----------
@pytest.fixture
def client(sqlite_db, fake_redis, monkeypatch):
    monkeypatch.setattr("app.main.settings.enable_consumer", False)
    monkeypatch.setattr("app.main.aioredis.from_url", lambda *a, **k: fake_redis)
    monkeypatch.setattr("app.api.timemachine.settings.ai_service_url", "http://127.0.0.1:9")  # AI 없음
    with TestClient(app) as c:
        login(c)
        yield c


def test_history_seeded(client):
    syms = client.get("/history/symbols").json()
    assert len(syms) == 5 and syms[0]["source"] == "synthetic"
    assert len(client.get("/history/005930?start=2024-01-01&end=2024-01-31").json()) == 23


def test_history_events_are_filtered_by_symbol_and_period(client):
    events = client.get("/history/005930/events?start=2024-04-01&end=2024-05-31").json()
    assert [e["id"] for e in events] == ["samsung-2024-q1"]
    assert events[0]["source_url"].startswith("https://")
    assert "인과관계를 단정하지 않습니다" in events[0]["educational_note"]

    market_events = client.get("/history/035420/events?start=2024-01-01&end=2024-12-31").json()
    assert {e["id"] for e in market_events} >= {"bok-2024-01-hold", "naver-2024-q1", "bok-2024-10-cut"}
    assert client.get("/history/005930/events?start=2025-01-01&end=2024-01-01").status_code == 422


def test_backtest_api(client):
    presets = client.get("/backtest/presets").json()
    body = {"symbol": "005930", "start": "2024-01-02", "end": "2025-06-30",
            "buy_conditions": presets[0]["buy_conditions"], "sell_conditions": presets[0]["sell_conditions"]}
    r = client.post("/backtest", json=body).json()
    assert {"total_return_pct", "buy_and_hold_pct", "max_drawdown_pct", "win_rate_pct"} <= r["metrics"].keys()
    assert r["trades"] and r["chart"][0]["date"] >= "2024-01-02" and r["source"] == "synthetic"
    assert {"open", "high", "low", "close", "volume"} <= r["chart"][0].keys()

    no_exit = {**body, "sell_conditions": []}
    assert client.post("/backtest", json=no_exit).status_code == 422


def test_timemachine_api(client):
    v = client.post("/timemachine/sessions", json={"symbol": "000660", "start_date": "2024-06-03"}).json()
    sid, start = v["id"], v["date"]
    assert v["chart"][-1]["date"] == start and v["anomalies"] == []
    assert all(e["date"] <= v["date"] for e in v["events"])

    v = client.post(f"/timemachine/sessions/{sid}/order", json={"side": "buy", "quantity": 5}).json()
    assert v["account"]["qty"] == 5
    assert client.post(f"/timemachine/sessions/{sid}/order", json={"side": "sell", "quantity": 9}).status_code == 422

    v = client.post(f"/timemachine/sessions/{sid}/step", json={"days": 10}).json()
    assert v["date"] > start and v["days_passed"] == 10
    assert all(c["date"] <= v["date"] for c in v["chart"])

    result = client.post(f"/timemachine/sessions/{sid}/finish").json()
    assert result["period"]["days"] == 11 and len(result["ranking"]) == 5
    assert client.post(f"/timemachine/sessions/{sid}/step", json={"days": 1}).status_code == 409
    assert client.get("/timemachine/sessions/nope").status_code == 404


def test_any_listed_symbol_gets_history(client, monkeypatch):
    """기본 5종목이 아니어도 전 종목 목록에 있으면 타임머신·백테스트를 할 수 있다"""
    from app.stocks.service import StockNotFound

    async def info(code):
        if code == "373220":
            return {"code": code, "name": "LG에너지솔루션"}
        raise StockNotFound(code)

    monkeypatch.setattr(client.app.state.stocks, "info", info)

    v = client.post("/timemachine/sessions", json={"symbol": "373220", "start_date": "2024-06-03"}).json()
    assert v["name"] == "LG에너지솔루션" and v["chart"]
    syms = {s["symbol"]: s["name"] for s in client.get("/history/symbols").json()}
    assert syms["373220"] == "LG에너지솔루션" and len(syms) == 6

    unknown = client.post("/timemachine/sessions", json={"symbol": "999999", "start_date": "2024-06-03"})
    assert unknown.status_code == 404


def test_review_api(client):
    v = client.post("/timemachine/sessions", json={"symbol": "000660", "start_date": "2024-04-15"}).json()
    sid = v["id"]
    empty = client.get(f"/timemachine/sessions/{sid}/review").json()
    assert empty["findings"] == [] and empty["summary"]["trades"] == 0 and empty["symbol"] == "000660"

    max_qty = int(v["account"]["cash"] // (v["price"] * 1.00015))
    client.post(f"/timemachine/sessions/{sid}/order", json={"side": "buy", "quantity": max_qty})
    client.post(f"/timemachine/sessions/{sid}/step", json={"days": 5})
    r = client.get(f"/timemachine/sessions/{sid}/review").json()
    assert "over_concentration" in [f["rule"] for f in r["findings"]]
    assert r["period"]["end"] > r["period"]["start"] and {x["rule"] for x in r["rules"]} == {
        "chase_buy", "stop_loss_ignored", "news_chase", "over_concentration"
    }
    # 집중 기준을 100%로 올리면 걸리지 않는다
    loose = client.get(f"/timemachine/sessions/{sid}/review?concentration_pct=100").json()
    assert "over_concentration" not in [f["rule"] for f in loose["findings"]]
    assert client.get(f"/timemachine/sessions/{sid}/review?stop_loss_pct=0").status_code == 422

    result = client.post(f"/timemachine/sessions/{sid}/finish").json()
    assert result["review"]["summary"]["trades"] == 1
    assert client.get("/timemachine/sessions/nope/review").status_code == 404


# ---------- 해외주식 과거 기간 확장 ----------
@pytest.fixture
def overseas_history(client, monkeypatch):
    """한국투자 대신 3년치 가짜 일봉을 주고, 요청받은 조회 시작일을 기록한다"""
    bars = [
        {**b, "date": b["date"].isoformat()}
        for b in generate_daily("AAPL", 200, date(2023, 12, 1), date(2026, 11, 27))
    ]
    seen = {"since": [], "fail": False}

    async def overseas_daily(symbol, exchange="NAS", since=None):
        seen["since"].append(since)
        if seen["fail"]:
            raise RuntimeError("한국투자 응답 없음")
        return [b for b in bars if since is None or b["date"] >= since.isoformat()]

    async def master_get(symbol):
        if symbol != "AAPL":
            return None
        return {"symbol": "AAPL", "name": "애플", "english_name": "Apple", "exchange": "NAS"}

    monkeypatch.setattr(client.app.state.kis_minutes, "overseas_daily", overseas_daily)
    monkeypatch.setattr("app.api.timemachine.overseas_master.get", master_get)
    return {"bars": bars, "seen": seen}


def test_overseas_history_api_returns_long_period(client, overseas_history):
    seen = overseas_history["seen"]
    got = client.get("/overseas/history/AAPL").json()
    assert (date.today() - seen["since"][-1]).days == 365 * 3  # 최근 100거래일이 아니라 3년치를 요청
    assert got == [b for b in overseas_history["bars"] if b["date"] >= seen["since"][-1].isoformat()]
    assert len(got) > 250

    part = client.get("/overseas/history/AAPL?start=2026-01-01&end=2026-01-31").json()
    assert part and all("2026-01-01" <= b["date"] <= "2026-01-31" for b in part)
    assert client.get("/overseas/history/AAPL?start=2026-02-01&end=2026-01-01").status_code == 422
    assert client.get("/overseas/history/NOPE").status_code == 404

    seen["fail"] = True
    assert client.get("/overseas/history/AAPL").status_code == 502


def test_overseas_session_and_backtest_use_long_history(client, overseas_history):
    bars = client.get("/overseas/history/AAPL").json()
    start = bars[-200]["date"]  # 기존 100거래일 범위로는 고를 수 없던 날짜

    view = client.post(
        "/timemachine/sessions",
        json={"symbol": "AAPL", "start_date": start, "initial_cash": 100000, "market": "overseas"},
    )
    assert view.status_code == 201
    assert view.json()["start_date"] == start and view.json()["currency"] == "USD"

    presets = client.get("/backtest/presets").json()
    result = client.post(
        "/backtest",
        json={"symbol": "AAPL", "market": "overseas", "start": start, "end": bars[-1]["date"],
              "initial_cash": 100000, "buy_conditions": presets[0]["buy_conditions"],
              "sell_conditions": presets[0]["sell_conditions"]},
    )
    assert result.status_code == 200
    body = result.json()
    assert body["currency"] == "USD" and body["source"] == "kis_overseas_daily"
    assert body["chart"][0]["date"] == start and len(body["chart"]) == 200
    assert all(since is not None for since in overseas_history["seen"]["since"])


def test_multi_stock_session_api(client):
    v = client.post("/timemachine/sessions", json={"symbol": "000660", "start_date": "2024-06-03"}).json()
    sid, day = v["id"], v["date"]
    client.post(f"/timemachine/sessions/{sid}/order", json={"side": "buy", "quantity": 3})

    v = client.post(f"/timemachine/sessions/{sid}/focus", json={"symbol": "005930"}).json()
    assert v["symbol"] == "005930" and v["name"] == "삼성전자" and v["date"] == day
    assert v["chart"][-1]["date"] <= day and v["tradable"]
    v = client.post(f"/timemachine/sessions/{sid}/order", json={"side": "buy", "quantity": 4}).json()
    held = {p["symbol"]: p["qty"] for p in v["account"]["positions"]}
    assert held == {"000660": 3, "005930": 4}
    # 다른 보유 종목을 symbol로 지정해 팔기
    sell = {"side": "sell", "quantity": 1, "symbol": "000660"}
    v = client.post(f"/timemachine/sessions/{sid}/order", json=sell).json()
    assert {p["symbol"]: p["qty"] for p in v["account"]["positions"]}["000660"] == 2
    # 고르지 않은 종목은 주문 불가
    assert client.post(f"/timemachine/sessions/{sid}/order",
                       json={"side": "buy", "quantity": 1, "symbol": "035720"}).status_code == 422

    market = client.get(f"/timemachine/sessions/{sid}/market").json()
    rows = {r["symbol"]: r for r in market["rows"]}
    assert market["date"] == day and set(rows) >= {"000660", "005930", "035420"}
    assert rows["005930"]["held"] and rows["005930"]["watched"] and not rows["035420"]["held"]
    assert all(r["price"] > 0 for r in rows.values())

    v = client.post(f"/timemachine/sessions/{sid}/step", json={"days": 3}).json()
    assert v["symbol"] == "005930" and v["days_passed"] == 3

    r = client.get(f"/timemachine/sessions/{sid}/review").json()
    assert {s["symbol"] for s in r["symbols"]} == {"000660", "005930"}
    assert set(r["charts"]) == {"000660", "005930"} and all(r["charts"].values())
    assert all(f["symbol"] in {"000660", "005930"} for f in r["findings"])

    assert client.delete(f"/timemachine/sessions/{sid}/watch/005930").status_code == 422  # 보고 있는 종목
    assert client.post(f"/timemachine/sessions/{sid}/focus", json={"symbol": "999999"}).status_code == 404
    result = client.post(f"/timemachine/sessions/{sid}/finish").json()
    assert {r["symbol"] for r in result["by_symbol"]} == {"000660", "005930"}


# ---------- 달력으로 이동 · 전략 라이브러리 ----------
def test_step_until_date_jumps_and_never_goes_back():
    a = _daily("005930", 70000)
    st = tm.create(a, "005930", "삼성전자", a[80]["date"], 10_000_000)
    target = a[150]["date"]
    tm.step(st, a, until=target)
    assert tm.today(st, a) == target and len(st["equity"]) == 71  # 60일 제한 없이 한 번에
    with pytest.raises(tm.SessionError):
        tm.step(st, a, until=a[100]["date"])  # 과거로는 못 간다
    # 휴일(성탄절)을 고르면 그 전 마지막 거래일까지
    tm.step(st, a, until="2024-12-25")
    assert tm.today(st, a) == max(b["date"] for b in a if b["date"] <= "2024-12-25")


def test_presets_have_beginner_explanations():
    from app.backtest.presets import CATEGORIES, COMPARE_PRESETS, PRESETS

    assert len(PRESETS) >= 8 and len({p["id"] for p in PRESETS}) == len(PRESETS)
    for p in PRESETS:
        assert p["category"] in CATEGORIES and 1 <= p["level"] <= 3
        assert p["how"] and p["good_for"] and p["weak_for"]
        assert p["buy_conditions"] and (p["sell_conditions"] or p["defaults"]["take_profit_pct"])
    assert [p["id"] for p in COMPARE_PRESETS] == ["golden_cross", "rsi_reversal", "bollinger_rebound"]


def test_timemachine_step_to_date_api(client):
    v = client.post("/timemachine/sessions", json={"symbol": "000660", "start_date": "2024-06-03"}).json()
    sid = v["id"]
    v = client.post(f"/timemachine/sessions/{sid}/step", json={"to_date": "2024-09-02"}).json()
    assert v["date"] <= "2024-09-02" and v["days_passed"] > 60
    assert client.post(f"/timemachine/sessions/{sid}/step", json={"to_date": "2024-07-01"}).status_code == 409


def test_backtest_presets_and_compare_api(client):
    presets = client.get("/backtest/presets").json()
    assert all(p["category_label"] and p["how"] for p in presets)
    body = {"symbol": "005930", "start": "2024-01-02", "end": "2025-06-30"}
    r = client.post("/backtest/compare", json=body)
    assert r.status_code == 200
    data = r.json()
    assert data["name"] == "삼성전자" and len(data["rows"]) == len(presets)
    returns = [row["return_pct"] for row in data["rows"]]
    assert returns == sorted(returns, reverse=True)
    first = data["rows"][0]
    assert first["beat_hold_pct"] == round(first["return_pct"] - data["buy_and_hold_pct"], 2)
    assert len(first["equity"]) == data["period"]["days"]
    short = client.post("/backtest/compare", json={**body, "start": "2025-06-27"})
    assert short.status_code == 422


# ---------- 종목 없이 출발 · 여행 기록장 ----------
def test_trip_starts_without_symbol_and_is_archived(client):
    v = client.post("/timemachine/sessions", json={"start_date": "2024-06-03", "initial_cash": 5_000_000}).json()
    assert v["symbol"] == "005930" and v["date"] >= "2024-06-03"  # 시장 대표 종목으로 시작
    sid = v["id"]
    client.post(f"/timemachine/sessions/{sid}/focus", json={"symbol": "000660"})
    client.post(f"/timemachine/sessions/{sid}/order", json={"side": "buy", "quantity": 3})
    client.post(f"/timemachine/sessions/{sid}/step", json={"days": 5})

    # 다른 시점으로 하나 더 (나가기 → 새 출발)
    other = client.post("/timemachine/sessions", json={"start_date": "2024-11-25"}).json()

    trips = client.get("/timemachine/sessions").json()
    assert [t["id"] for t in trips] == [other["id"], sid]  # 최근에 움직인 것부터
    mine = trips[1]
    assert mine["status"] == "active" and mine["start_date"] == v["date"] and mine["days_passed"] == 5
    assert mine["trades"] == 1 and mine["symbols"] == 1 and mine["names"] == ["SK하이닉스"]
    assert mine["initial_cash"] == 5_000_000 and mine["current_date"] > mine["start_date"]

    # 이어 하기: 상태가 그대로 남아 있다
    again = client.get(f"/timemachine/sessions/{sid}").json()
    assert again["days_passed"] == 5 and again["account"]["positions"][0]["symbol"] == "000660"

    assert client.get(f"/timemachine/sessions/{sid}/result").status_code == 409
    result = client.post(f"/timemachine/sessions/{sid}/finish").json()
    assert client.get(f"/timemachine/sessions/{sid}/result").json()["metrics"] == result["metrics"]
    again = client.post(f"/timemachine/sessions/{sid}/finish").json()
    assert again["metrics"] == result["metrics"]  # 다시 눌러도 같은 결과
    assert client.get("/timemachine/sessions").json()[0]["status"] == "finished"

    assert client.delete(f"/timemachine/sessions/{other['id']}").status_code == 204
    assert [t["id"] for t in client.get("/timemachine/sessions").json()] == [sid]


def test_trips_are_private(client):
    sid = client.post("/timemachine/sessions", json={"start_date": "2024-06-03"}).json()["id"]
    login(client, "someone_else", "password123")
    assert client.get("/timemachine/sessions").json() == []
    assert client.get(f"/timemachine/sessions/{sid}").status_code == 404
    assert client.delete(f"/timemachine/sessions/{sid}").status_code == 404

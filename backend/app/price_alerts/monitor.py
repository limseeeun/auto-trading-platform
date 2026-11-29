"""활성 가격 알림 종목을 교육용 재생 시세로 주기적으로 확인한다."""

import asyncio
import logging

from sqlalchemy import select

from app import db
from app.price_alerts.models import PriceAlert
from app.price_alerts.service import check_tick
from app.strategy.engine import push_alert

log = logging.getLogger("uvicorn.error")


def _active_symbols() -> list[str]:
    with db.new_session() as s:
        return list(s.scalars(select(PriceAlert.symbol).where(PriceAlert.active.is_(True)).distinct()))


def _trigger(tick: dict) -> list[dict]:
    with db.new_session() as s:
        return check_tick(s, tick)


async def monitor_forever(state, interval: float = 5.0) -> None:
    while True:
        try:
            symbols = await asyncio.to_thread(_active_symbols)
            for symbol in symbols:
                quote = None
                try:
                    quote = await state.kis_minutes.replay_quote(symbol)
                except Exception:
                    pass
                if not quote:
                    quote = (await state.stocks.quotes([symbol])).get(symbol)
                if not quote or not quote.get("price"):
                    continue
                events = await asyncio.to_thread(_trigger, {"symbol": symbol, "price": quote["price"]})
                for event in events:
                    await push_alert(state.redis, event)
        except asyncio.CancelledError:
            raise
        except Exception as exc:
            log.warning("가격 알림 확인 실패: %s", exc)
        await asyncio.sleep(max(1.0, interval))

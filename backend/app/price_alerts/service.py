from datetime import datetime, timezone

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.price_alerts.models import PriceAlert


def check_tick(s: Session, tick: dict) -> list[dict]:
    """시세 조건에 도달한 알림을 한 번만 발생시키고 비활성화한다."""
    rows = list(
        s.scalars(
            select(PriceAlert).where(PriceAlert.symbol == tick["symbol"], PriceAlert.active.is_(True))
        )
    )
    triggered = []
    price = float(tick["price"])
    now = datetime.now(timezone.utc)
    for alert in rows:
        reached = price >= alert.target_price if alert.direction == "above" else price <= alert.target_price
        if not reached:
            continue
        alert.active = False
        alert.triggered_at = now
        condition = "이상" if alert.direction == "above" else "이하"
        triggered.append(
            {
                "type": "price_alert",
                "user_id": alert.user_id,
                "price_alert_id": alert.id,
                "symbol": alert.symbol,
                "name": alert.name,
                "price": price,
                "target_price": alert.target_price,
                "message": (
                    f"{alert.name}이(가) {alert.target_price:,.0f}원 {condition}에 도달했어요 "
                    f"(현재 {price:,.0f}원)"
                ),
                "timestamp": now.isoformat(),
            }
        )
    if triggered:
        s.commit()
    return triggered

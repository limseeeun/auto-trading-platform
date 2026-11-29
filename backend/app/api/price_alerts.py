from typing import Annotated, Literal

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.auth.deps import CurrentUser
from app.db import get_session
from app.price_alerts.models import PriceAlert

router = APIRouter(prefix="/price-alerts", tags=["price-alerts"])
SessionDep = Annotated[Session, Depends(get_session)]


class PriceAlertIn(BaseModel):
    symbol: str = Field(min_length=6, max_length=12)
    name: str = Field(min_length=1, max_length=80)
    direction: Literal["above", "below"]
    target_price: float = Field(gt=0)


def row(alert: PriceAlert) -> dict:
    return {
        "id": alert.id,
        "symbol": alert.symbol,
        "name": alert.name,
        "direction": alert.direction,
        "target_price": alert.target_price,
        "active": alert.active,
        "created_at": alert.created_at.isoformat(),
        "triggered_at": alert.triggered_at.isoformat() if alert.triggered_at else None,
    }


@router.post("", status_code=201)
def create(body: PriceAlertIn, s: SessionDep, user: CurrentUser):
    alert = PriceAlert(user_id=user["id"], **body.model_dump())
    s.add(alert)
    s.commit()
    s.refresh(alert)
    return row(alert)


@router.get("")
def list_price_alerts(
    s: SessionDep, user: CurrentUser, symbol: str | None = None, active: bool | None = Query(default=None)
):
    q = select(PriceAlert).where(PriceAlert.user_id == user["id"])
    if symbol:
        q = q.where(PriceAlert.symbol == symbol)
    if active is not None:
        q = q.where(PriceAlert.active.is_(active))
    return [row(a) for a in s.scalars(q.order_by(PriceAlert.id.desc()).limit(100))]


@router.delete("/{alert_id}", status_code=204)
def delete(alert_id: int, s: SessionDep, user: CurrentUser):
    alert = s.get(PriceAlert, alert_id)
    if not alert or alert.user_id != user["id"]:
        raise HTTPException(404, "가격 알림을 찾을 수 없습니다")
    s.delete(alert)
    s.commit()

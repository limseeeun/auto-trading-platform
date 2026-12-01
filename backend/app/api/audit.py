"""내 감사 로그 조회 (로그인 필요, 본인 것만). 고치거나 지우는 API는 없다"""

from typing import Literal

from fastapi import APIRouter, Query

from app.api.strategies import SessionDep
from app.audit import log as audit
from app.auth.deps import CurrentUser

router = APIRouter(prefix="/audit", tags=["audit"])


@router.get("/me")
def my_audit_logs(
    s: SessionDep, user: CurrentUser, limit: int = Query(100, ge=1, le=500),
    category: Literal["kiwoom", "paper", "overseas", "live", "kill_switch", "account"] | None = None,
):
    """최근 기록부터. category로 거를 수 있다"""
    return audit.recent(s, user["id"], limit, category)

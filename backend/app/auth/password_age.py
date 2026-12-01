"""비밀번호 변경 권유 (강제 아님)

NIST SP 800-63B는 주기적 강제 변경을 권하지 않는다 (Password1! → Password2! 식으로 약해지기 쉬움).
그래서 바꾸게 막지는 않고, 오래 안 바꾼 사용자에게 로그인 뒤 안내만 띄운다.
  - 마지막 변경(없으면 가입 시각) 뒤 REMIND_DAYS가 지나면 안내
  - "다음에 변경하기"를 누르면 그때부터 다시 REMIND_DAYS 뒤에 안내
"""

from datetime import datetime, timedelta, timezone

from app.auth.models import User

REMIND_DAYS = 180


def _utc(value: datetime | None) -> datetime | None:
    # SQLite는 시간대 없이 돌려주므로 UTC로 본다
    if value is not None and value.tzinfo is None:
        return value.replace(tzinfo=timezone.utc)
    return value


def changed_at(user: User) -> datetime:
    return _utc(user.password_changed_at) or _utc(user.created_at)


def next_reminder_at(user: User) -> datetime:
    base = max(d for d in (changed_at(user), _utc(user.password_reminder_snoozed_at)) if d is not None)
    return base + timedelta(days=REMIND_DAYS)


def status(user: User, now: datetime | None = None) -> dict:
    now = now or datetime.now(timezone.utc)
    last = changed_at(user)
    return {
        "due": now >= next_reminder_at(user),
        "changed_at": last.isoformat(),
        "days_since_change": (now - last).days,
        "remind_days": REMIND_DAYS,
    }

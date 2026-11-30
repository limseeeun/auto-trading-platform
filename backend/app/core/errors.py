"""화면에서 에러 종류를 구분할 수 있는 HTTP 에러

기존 에러는 {"detail": "문장"} 그대로 두고, 새 에러만 {"detail": {"code", "message", ...}} 로 내려 준다.
코드 목록은 docs/api-spec-trading-core.md 0번 참고.
"""

from fastapi import HTTPException


class ApiError(HTTPException):
    def __init__(self, status_code: int, code: str, message: str, **data):
        super().__init__(status_code, {"code": code, "message": message, **data})
        self.code = code
        self.message = message

"""실시간 알림 WebSocket

자동매매 주문(engine)과 AI 이상탐지(ai 컨테이너)가 Redis 'alerts' 채널에 발행한 알림을
브라우저로 즉시 전달한다. (Redis Pub/Sub → WebSocket)
"""

import asyncio
import json
import logging

from fastapi import APIRouter, WebSocket, WebSocketDisconnect

from app.api.strategies import visible_to
from app.auth.security import decode_token
from app.auth.sessions import ACCESS_COOKIE

router = APIRouter()
log = logging.getLogger("uvicorn.error")


@router.websocket("/ws/alerts")
async def alerts_ws(ws: WebSocket):
    """로그인 쿠키(접근 토큰)가 있으면 내 주문 알림까지, 없으면 이상거래 알림만 받는다

    브라우저는 같은 주소의 WebSocket 연결에 쿠키를 자동으로 붙인다 → 토큰을 주소(?token=)에 싣지 않는다
    (주소에 실으면 nginx·서버 접속 기록에 토큰이 남는다)
    """
    token = ws.cookies.get(ACCESS_COOKIE)
    user = decode_token(token) if token else None
    await ws.accept()
    pubsub = ws.app.state.redis.pubsub()
    await pubsub.subscribe("alerts")

    async def forward():
        async for msg in pubsub.listen():
            if msg["type"] == "message" and visible_to(json.loads(msg["data"]), user):
                await ws.send_text(msg["data"])

    async def wait_close():
        try:
            while True:
                await ws.receive_text()  # 클라이언트 ping 무시, 끊기면 예외
        except WebSocketDisconnect:
            pass

    tasks = [asyncio.create_task(forward()), asyncio.create_task(wait_close())]
    try:
        await asyncio.wait(tasks, return_when=asyncio.FIRST_COMPLETED)
    finally:
        for t in tasks:
            t.cancel()
        await pubsub.unsubscribe("alerts")
        await pubsub.aclose()

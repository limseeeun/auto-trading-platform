// 시세 장애 판단 (명세 7번 "시세 장애 표시"). GET /health/deps 응답을 받는다
//   Kafka·Redis가 정상이 아니거나 마지막 시세가 오래됐으면(price_feed.stale) 지연으로 본다
//   응답을 못 받았으면(null) 판단하지 않는다: 헤더의 연결 상태 칩이 따로 보여 준다
export function priceFeedDelayed(health) {
  if (!health) return false
  const deps = health.deps ?? {}
  return deps.kafka === false || deps.redis === false || health.price_feed?.stale === true
}

export const PRICE_FEED_POLL_MS = 30_000

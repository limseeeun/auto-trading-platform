import { describe, expect, it } from 'vitest'
import { isKillSwitchMessage, killSwitchSummary, toKillSwitchState } from './killSwitch.js'
import { priceFeedDelayed } from './priceFeed.js'

describe('긴급 정지 상태', () => {
  it('GET·DELETE 응답 → 상태', () => {
    expect(toKillSwitchState({ active: true, activated_at: '2026-12-01T10:12:03+09:00' }))
      .toEqual({ active: true, activatedAt: '2026-12-01T10:12:03+09:00' })
    expect(toKillSwitchState({ active: false, activated_at: '2026-12-01T10:12:03+09:00' })).toEqual({ active: false, activatedAt: null })
    expect(toKillSwitchState(null)).toEqual({ active: false, activatedAt: null })
  })

  it('WebSocket 메시지는 timestamp를 시작 시각으로', () => {
    expect(toKillSwitchState({ active: true, timestamp: '2026-12-01T10:12:04+09:00' }).activatedAt).toBe('2026-12-01T10:12:04+09:00')
  })

  it('kill_switch 메시지만 골라낸다', () => {
    expect(isKillSwitchMessage({ type: 'kill_switch', active: true })).toBe(true)
    expect(isKillSwitchMessage({ type: 'kill_switch', active: false })).toBe(true)
    expect(isKillSwitchMessage({ type: 'order', active: true })).toBe(false)
    expect(isKillSwitchMessage({ type: 'kill_switch' })).toBe(false)
    expect(isKillSwitchMessage(null)).toBe(false)
  })
})

describe('긴급 정지 결과 요약', () => {
  const res = {
    active: true,
    strategies_disabled: 4,
    kiwoom_disabled: true,
    cancelled: { edu: 2, kiwoom: 1 },
    failed_cancels: [{ order_id: 91, message: '[RC4033] 이미 체결된 주문입니다' }],
  }

  it('끈 전략 수, 실거래, 취소 건수', () => {
    const { lines } = killSwitchSummary(res)
    expect(lines).toEqual([
      '자동매매 전략 4개를 껐어요',
      '실거래(키움)를 껐어요',
      '미체결 주문 3건을 취소했어요 (가상계좌 2건 · 키움 1건)',
    ])
  })

  it('취소 못 한 주문은 주문번호와 메시지를 그대로', () => {
    expect(killSwitchSummary(res).failed).toEqual([{ orderId: 91, message: '[RC4033] 이미 체결된 주문입니다' }])
    expect(killSwitchSummary({ ...res, failed_cancels: undefined }).failed).toEqual([])
  })

  it('취소할 주문이 없었거나, 취소를 고르지 않았을 때', () => {
    expect(killSwitchSummary({ ...res, cancelled: { edu: 0, kiwoom: 0 } }).lines[2]).toBe('취소할 미체결 주문이 없었어요')
    expect(killSwitchSummary({ ...res, cancelled: { edu: 0, kiwoom: 0 } }, false).lines[2]).toBe('미체결 주문은 그대로 두었어요')
    expect(killSwitchSummary({ ...res, kiwoom_disabled: false }).lines).not.toContain('실거래(키움)를 껐어요')
    expect(killSwitchSummary(null)).toEqual({ lines: [], failed: [] })
  })
})

describe('시세 지연 판단 (/health/deps)', () => {
  const healthy = { deps: { kafka: true, redis: true, postgres: true }, price_feed: { last_tick_age_sec: 1.2, stale: false } }
  it('정상이면 띠 없음', () => {
    expect(priceFeedDelayed(healthy)).toBe(false)
    expect(priceFeedDelayed({ deps: { kafka: true, redis: true } })).toBe(false) // price_feed가 없는 예전 서버
  })
  it('Kafka·Redis 장애 또는 오래된 시세면 지연', () => {
    expect(priceFeedDelayed({ ...healthy, deps: { ...healthy.deps, kafka: false } })).toBe(true)
    expect(priceFeedDelayed({ ...healthy, deps: { ...healthy.deps, redis: false } })).toBe(true)
    expect(priceFeedDelayed({ ...healthy, price_feed: { last_tick_age_sec: 45, stale: true } })).toBe(true)
  })
  it('DB 등 다른 장애나 응답이 없으면 이 띠는 띄우지 않는다', () => {
    expect(priceFeedDelayed({ ...healthy, deps: { ...healthy.deps, postgres: false } })).toBe(false)
    expect(priceFeedDelayed(null)).toBe(false)
  })
})

import { describe, expect, it, vi } from 'vitest'
import {
  clampPrice, fmtNextOpen, limitHit, limitViolation, limitViolationFromError, newIdempotencyKey,
  nextOpenText, priceLimits, sendWithKey, sessionBlock,
} from './market.js'

describe('fmtNextOpen (다음 개장 시각)', () => {
  it('명세 예시 형식: 12월 2일(수) 09:00', () => {
    expect(fmtNextOpen('2026-12-02T09:00:00+09:00')).toBe('12월 2일(수) 09:00')
  })

  it('UTC로 와도 한국 시각으로 바꾼다', () => {
    expect(fmtNextOpen('2026-12-02T00:00:00Z')).toBe('12월 2일(수) 09:00')
    // 금요일 장 마감 후 → 월요일
    expect(fmtNextOpen('2026-12-07T00:00:00+00:00')).toBe('12월 7일(월) 09:00')
  })

  it('날짜가 바뀌는 시각과 연말', () => {
    expect(fmtNextOpen('2026-12-31T15:30:00Z')).toBe('1월 1일(금) 00:30')
    expect(fmtNextOpen('2027-01-04T08:30:00+09:00')).toBe('1월 4일(월) 08:30')
  })

  it('값이 없거나 잘못되면 null', () => {
    expect(fmtNextOpen(null)).toBeNull()
    expect(fmtNextOpen('')).toBeNull()
    expect(fmtNextOpen('nope')).toBeNull()
  })

  it('안내 문장', () => {
    expect(nextOpenText('2026-12-02T09:00:00+09:00')).toBe('다음 개장: 12월 2일(수) 09:00')
    expect(nextOpenText(undefined)).toBeNull()
  })
})

describe('sessionBlock (장 상태로 실거래 주문 잠금)', () => {
  it('주문을 받으면 null', () => {
    expect(sessionBlock({ status: 'closing_auction', accepting_orders: true })).toBeNull()
  })
  it('세션을 못 불러왔으면 막지 않는다', () => {
    expect(sessionBlock(null)).toBeNull()
  })
  it('닫혀 있으면 다음 개장 시각과 함께 안내', () => {
    expect(sessionBlock({ status: 'closed', accepting_orders: false, next_open_at: '2026-12-02T09:00:00+09:00' }))
      .toBe('지금은 장이 열려 있지 않아 실거래 주문을 낼 수 없어요 · 다음 개장: 12월 2일(수) 09:00')
    expect(sessionBlock({ status: 'holiday', accepting_orders: false })).toBe('지금은 장이 열려 있지 않아 실거래 주문을 낼 수 없어요')
  })
})

describe('가격 제한', () => {
  const book = { price: 72000, upper_limit: 93600, lower_limit: 50400 }
  const limits = priceLimits(book)

  it('호가창 응답에서 상한가·하한가', () => {
    expect(limits).toEqual({ upper: 93600, lower: 50400 })
    expect(priceLimits({ price: 72000 })).toBeNull() // 예전 서버
  })

  it('범위를 벗어난 지정가', () => {
    expect(limitViolation(93700, limits)).toEqual({ kind: 'upper', limit: 93600 })
    expect(limitViolation(50300, limits)).toEqual({ kind: 'lower', limit: 50400 })
    expect(limitViolation(93600, limits)).toBeNull()
    expect(limitViolation(93700, null)).toBeNull()
  })

  it('서버 에러 코드에서 범위', () => {
    expect(limitViolationFromError({ code: 'PRICE_ABOVE_UPPER_LIMIT', data: { upper_limit: 93600 } })).toEqual({ kind: 'upper', limit: 93600 })
    expect(limitViolationFromError({ code: 'PRICE_BELOW_LOWER_LIMIT', data: { lower_limit: 50400 } })).toEqual({ kind: 'lower', limit: 50400 })
    expect(limitViolationFromError({ code: 'MARKET_CLOSED', data: {} })).toBeNull()
  })

  it('호가 버튼은 범위 안으로', () => {
    expect(clampPrice(93700, limits)).toBe(93600)
    expect(clampPrice(50000, limits)).toBe(50400)
    expect(clampPrice(70000, null)).toBe(70000)
  })

  it('상한가·하한가 도달 배지', () => {
    expect(limitHit(93600, limits)).toBe('upper')
    expect(limitHit(50400, limits)).toBe('lower')
    expect(limitHit(72000, limits)).toBeNull()
  })
})

describe('Idempotency-Key', () => {
  it('UUID 형식', () => {
    expect(newIdempotencyKey()).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
    expect(newIdempotencyKey()).not.toBe(newIdempotencyKey())
  })

  it('ORDER_IN_PROGRESS면 같은 키로 한 번만 다시 보낸다', async () => {
    const busy = Object.assign(new Error('처리 중'), { code: 'ORDER_IN_PROGRESS' })
    const send = vi.fn().mockRejectedValueOnce(busy).mockResolvedValueOnce({ id: 1 })
    await expect(sendWithKey(send, 'k1', 0)).resolves.toEqual({ id: 1 })
    expect(send.mock.calls).toEqual([['k1'], ['k1']])
  })

  it('다른 에러는 다시 보내지 않는다', async () => {
    const err = Object.assign(new Error('장 마감'), { code: 'MARKET_CLOSED' })
    const send = vi.fn().mockRejectedValue(err)
    await expect(sendWithKey(send, 'k1', 0)).rejects.toBe(err)
    expect(send).toHaveBeenCalledTimes(1)
  })

  it('재시도도 실패하면 그 에러를 던진다', async () => {
    const busy = Object.assign(new Error('처리 중'), { code: 'ORDER_IN_PROGRESS' })
    const send = vi.fn().mockRejectedValue(busy)
    await expect(sendWithKey(send, 'k1', 0)).rejects.toBe(busy)
    expect(send).toHaveBeenCalledTimes(2)
  })
})

import { describe, expect, it } from 'vitest'
import { KILL_SWITCH_TEXT, apiErrorText } from './orderErrors.js'

// api.js의 apiError()가 만드는 모양: message = detail.message, code, data = detail
const coded = (code, data = {}, message = '서버 문장') => Object.assign(new Error(message), { code, data: { code, message, ...data } })

describe('apiErrorText (에러 코드 → 사용자 문장)', () => {
  it('KILL_SWITCH_ACTIVE: 긴급 정지 해제 안내', () => {
    expect(apiErrorText(coded('KILL_SWITCH_ACTIVE'))).toBe(KILL_SWITCH_TEXT)
    expect(KILL_SWITCH_TEXT).toContain('해제')
  })

  it('ORDER_NOT_MODIFIABLE: 이미 끝난 주문', () => {
    expect(apiErrorText(coded('ORDER_NOT_MODIFIABLE'))).toContain('이미 체결·취소·정정된 주문')
  })

  it('MODIFY_QTY_INCREASE: max_quantity를 보여 준다', () => {
    expect(apiErrorText(coded('MODIFY_QTY_INCREASE', { max_quantity: 1200 }))).toContain('남은 1,200주까지만')
    expect(apiErrorText(coded('MODIFY_QTY_INCREASE'))).toContain('줄이기만')
  })

  it('MARKET_CLOSED: 다음 개장 시각', () => {
    const t = apiErrorText(coded('MARKET_CLOSED', { next_open_at: '2026-12-02T09:00:00+09:00' }))
    expect(t).toBe('지금은 장이 열려 있지 않아 주문할 수 없어요 · 다음 개장: 12월 2일(수) 09:00')
    expect(apiErrorText(coded('MARKET_CLOSED'))).toBe('지금은 장이 열려 있지 않아 주문할 수 없어요')
  })

  it('가격 제한: 상한가·하한가 값', () => {
    expect(apiErrorText(coded('PRICE_ABOVE_UPPER_LIMIT', { upper_limit: 93600 }))).toBe('상한가(93,600원)보다 높게 주문할 수 없어요')
    expect(apiErrorText(coded('PRICE_BELOW_LOWER_LIMIT', { lower_limit: 50400 }))).toBe('하한가(50,400원)보다 낮게 주문할 수 없어요')
  })

  it('위험 제한 코드(block_code 대문자): 사유 + 서버 문장', () => {
    expect(apiErrorText(coded('MAX_POSITION_PCT', {}, '매수 후 42% > 30%'))).toBe('한 종목 비중 한도를 넘어 주문을 막았어요 · 매수 후 42% > 30%')
    expect(apiErrorText(coded('DISABLED', {}, 'DISABLED'))).toBe('실거래가 꺼져 있어 주문을 막았어요')
  })

  it('중복 주문 방지 코드', () => {
    expect(apiErrorText(coded('ORDER_IN_PROGRESS'))).toContain('처리하고 있어요')
    expect(apiErrorText(coded('IDEMPOTENCY_CONFLICT'))).toContain('다시 시도')
  })

  it('코드가 없으면 서버 문장 그대로 (JSON 따옴표 제거)', () => {
    expect(apiErrorText(new Error('"키움이 정정을 거부했습니다"'))).toBe('키움이 정정을 거부했습니다')
    expect(apiErrorText(coded('SOMETHING_NEW', {}, '새 에러'))).toBe('새 에러')
  })
})

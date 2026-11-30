import { describe, expect, it } from 'vitest'
import {
  RISK_DEFAULTS, blockReason, canCancel, canModify, checkOrder, dailyOrderProgress, errText, isOpen, keyStatus, lossRatio,
  modifiedToMap, openOrderCancelable, openOrderModifiable, orderAmount, orderStatusView, riskSettingsProblem, settingsDirty, settingsToForm,
  statusInfo, toOrderBody, toSettingsBody, unknownOrderWarning,
} from './logic.js'

const on = { enabled: true, max_order_amount: 1_000_000 }

describe('주문 금액·검사', () => {
  it('시장가는 현재가, 지정가는 입력 가격으로 계산', () => {
    expect(orderAmount({ quantity: 3, orderType: 'market' }, 70000)).toBe(210000)
    expect(orderAmount({ quantity: 3, orderType: 'limit', price: 69000 }, 70000)).toBe(207000)
  })

  it('입력이 잘못되면 이유를 돌려준다', () => {
    const base = { symbol: '005930', side: 'buy', quantity: 1, orderType: 'market' }
    expect(checkOrder({ ...base, symbol: '' }, 70000, on)).toMatch('종목')
    expect(checkOrder({ ...base, quantity: 0 }, 70000, on)).toMatch('수량')
    expect(checkOrder({ ...base, quantity: 1.5 }, 70000, on)).toMatch('수량')
    expect(checkOrder({ ...base, orderType: 'limit', price: '' }, 70000, on)).toMatch('지정가')
    expect(checkOrder(base, null, on)).toMatch('현재가')
    expect(checkOrder(base, 70000, { ...on, enabled: false })).toMatch('꺼져')
    expect(checkOrder({ ...base, quantity: 20 }, 70000, on)).toMatch('한도')
    expect(checkOrder(base, 70000, on)).toBeNull()
  })

  it('요청 본문: 시장가는 price 없음', () => {
    expect(toOrderBody({ symbol: '005930', side: 'buy', quantity: '2', orderType: 'market', price: 1 })).toEqual({
      symbol: '005930', side: 'buy', quantity: 2,
    })
    expect(toOrderBody({ symbol: '005930', side: 'sell', quantity: 1, orderType: 'limit', price: '71000' }).price).toBe(71000)
  })
})

describe('표시', () => {
  it('상태 라벨과 미체결 여부', () => {
    expect(statusInfo('BLOCKED').label).toBe('차단')
    expect(statusInfo('UNKNOWN').label).toBe('확인 중')
    expect(statusInfo('MODIFIED').label).toBe('정정됨')
    expect(statusInfo('SOMETHING_NEW').label).toBe('SOMETHING_NEW')
    expect(isOpen({ status: 'PARTIAL' })).toBe(true)
    expect(isOpen({ status: 'FILLED' })).toBe(false)
  })

  it('손실 비율은 0~1', () => {
    expect(lossRatio({ loss: 50000 }, 100000)).toBe(0.5)
    expect(lossRatio({ loss: 500000 }, 100000)).toBe(1)
    expect(lossRatio(null, 100000)).toBe(0)
  })

  it('API 오류 메시지에서 따옴표 제거', () => {
    expect(errText(new Error('"등록된 키움 키가 없습니다"'))).toBe('등록된 키움 키가 없습니다')
    expect(errText(new Error('[{"msg":"too small"}]'))).toBe('too small')
    expect(errText(new Error('500 Internal'))).toBe('500 Internal')
  })
})

describe('등록된 키 표시', () => {
  it('서버별 키를 실전/모의 계좌로 보여 준다', () => {
    const s = { env: 'mock', keys: { mock: { registered: true }, real: { registered: false } } }
    expect(keyStatus(s)).toEqual({ text: '등록된 키: 모의투자 계좌', real: false, missing: null })
    const r = keyStatus({ ...s, env: 'real' })
    expect(r.missing).toContain('실전 계좌')
    expect(keyStatus({ env: 'mock', keys: { mock: { registered: false }, real: { registered: false } } }).text).toBe('등록된 키움 키가 없어요')
    expect(keyStatus(null)).toBe(null)
  })
})

describe('주문 상태 배지 (BLOCKED·MODIFIED·UNKNOWN)', () => {
  it('BLOCKED: block_code 사유 + 서버 문장', () => {
    const v = orderStatusView({ id: 1, status: 'BLOCKED', block_code: 'max_position_pct', message: '종목 비중 한도 초과: 매수 후 42% > 30%' })
    expect(v.label).toBe('차단')
    expect(v.cls).toBe('st-bad')
    expect(v.rowCls).toBe('rt-row-blocked')
    expect(v.note).toBe('한 종목 비중 한도를 넘어 주문을 막았어요 · 종목 비중 한도 초과: 매수 후 42% > 30%')
  })

  it('BLOCKED: 모르는 사유 코드면 서버 문장만, 둘 다 없으면 note 없음', () => {
    expect(orderStatusView({ status: 'BLOCKED', block_code: 'new_rule', message: '새 규칙' }).note).toBe('새 규칙')
    expect(orderStatusView({ status: 'BLOCKED' }).note).toBeNull()
  })

  it('block_code는 대소문자 상관없이 (정정 에러 code는 대문자)', () => {
    expect(blockReason('kill_switch')).toContain('긴급 정지')
    expect(blockReason('MAX_DAILY_ORDERS')).toContain('주문 횟수')
    expect(blockReason('risk_unavailable')).toContain('위험 제한')
    expect(blockReason(undefined)).toBeNull()
    expect(blockReason('PRICE_ABOVE_UPPER_LIMIT')).toBeNull()
  })

  it('MODIFIED: 새 주문의 modified_from으로 "→ #88로 정정"', () => {
    const orders = [
      { id: 88, status: 'SUBMITTED', modified_from: 87 },
      { id: 87, status: 'MODIFIED' },
      { id: 86, status: 'MODIFIED' },
    ]
    const to = modifiedToMap(orders)
    expect(to.get(87)).toBe(88)
    expect(orderStatusView(orders[1], to)).toMatchObject({ label: '정정됨', cls: 'st-off', note: '→ #88로 정정', rowCls: 'rt-row-modified' })
    // 새 주문이 목록 밖(이전 페이지)이면 일반 안내
    expect(orderStatusView(orders[2], to).note).toBe('새 주문으로 정정됐어요')
    // 새 주문 쪽은 원래 주문 번호를 알려 준다
    expect(orderStatusView(orders[0], to).note).toBe('#87에서 정정')
  })

  it('UNKNOWN: 노란 확인 중 배지와 다시 넣지 말라는 안내', () => {
    const v = orderStatusView({ id: 3, status: 'UNKNOWN' })
    expect(v).toMatchObject({ label: '확인 중', cls: 'st-unknown', rowCls: 'rt-row-unknown' })
    expect(v.note).toBe('증권사에 접수됐는지 확인하고 있어요. 같은 주문을 다시 넣지 마세요')
  })

  it('일반 상태는 note 없음', () => {
    expect(orderStatusView({ id: 1, status: 'FILLED' })).toMatchObject({ label: '체결', note: null, rowCls: '' })
  })
})

describe('정정·취소 버튼', () => {
  it('지정가는 정정·취소, 시장가는 취소만, UNKNOWN은 둘 다 숨김', () => {
    expect(canModify({ status: 'SUBMITTED', order_type: 'limit' })).toBe(true)
    expect(canCancel({ status: 'PARTIAL', order_type: 'limit' })).toBe(true)
    expect(canModify({ status: 'SUBMITTED', order_type: 'market' })).toBe(false)
    expect(canCancel({ status: 'SUBMITTED', order_type: 'market' })).toBe(true)
    expect(canCancel({ status: 'PARTIAL', order_type: 'market' })).toBe(true)
    expect(canModify({ status: 'UNKNOWN', order_type: 'market' })).toBe(false)
    expect(canCancel({ status: 'UNKNOWN', order_type: 'market' })).toBe(false)
    expect(canCancel({ status: 'FILLED', order_type: 'market' })).toBe(false)
    expect(canModify({ status: 'UNKNOWN', order_type: 'limit' })).toBe(false)
    expect(canCancel({ status: 'UNKNOWN', order_type: 'limit' })).toBe(false)
    expect(canModify({ status: 'FILLED', order_type: 'limit' })).toBe(false)
    expect(canModify({ status: 'MODIFIED', order_type: 'limit' })).toBe(false)
  })

  it('가상계좌 미체결 행(status 없음)도 판단', () => {
    expect(openOrderModifiable({ id: 1, price: 70000 })).toBe(true)
    expect(openOrderCancelable({ id: 1, price: 70000 })).toBe(true)
    expect(openOrderModifiable({ id: 1, order_type: 'market' })).toBe(false)
    expect(openOrderCancelable({ id: 1, order_type: 'market' })).toBe(true)
    expect(openOrderCancelable({ id: 1, status: 'UNKNOWN' })).toBe(false)
  })
})

describe('확인 중 주문 경고', () => {
  const orders = [
    { symbol: '005930', side: 'buy', status: 'UNKNOWN' },
    { symbol: '005930', side: 'buy', status: 'UNKNOWN' },
    { symbol: '005930', side: 'sell', status: 'SUBMITTED' },
    { symbol: '000660', side: 'sell', status: 'UNKNOWN' },
  ]
  it('같은 종목·같은 방향의 UNKNOWN만 센다', () => {
    expect(unknownOrderWarning(orders, '005930', 'buy')).toContain('확인 중인 매수 주문이 2건')
    expect(unknownOrderWarning(orders, '005930', 'sell')).toBeNull()
    expect(unknownOrderWarning(orders, '000660', 'buy')).toBeNull()
    expect(unknownOrderWarning(orders, '000660', 'sell')).toContain('매도 주문이 1건')
    expect(unknownOrderWarning(undefined, '005930', 'buy')).toBeNull()
  })
})

describe('위험 제한 설정', () => {
  const ok = { max_position_pct: 30, max_daily_orders: 20 }
  it('기본값', () => {
    expect(RISK_DEFAULTS).toEqual({ max_position_pct: 30, max_daily_orders: 20 })
  })
  it('범위 안의 정수면 통과 (입력칸 문자열도)', () => {
    expect(riskSettingsProblem(ok)).toBeNull()
    expect(riskSettingsProblem({ max_position_pct: '1', max_daily_orders: '200' })).toBeNull()
    expect(riskSettingsProblem({ max_position_pct: '100', max_daily_orders: '1' })).toBeNull()
  })
  it('범위 밖·소수·빈칸이면 안내', () => {
    expect(riskSettingsProblem({ ...ok, max_position_pct: 0 })).toMatch('종목 비중')
    expect(riskSettingsProblem({ ...ok, max_position_pct: 101 })).toMatch('1~100%')
    expect(riskSettingsProblem({ ...ok, max_position_pct: 12.5 })).toMatch('종목 비중')
    expect(riskSettingsProblem({ ...ok, max_position_pct: '' })).toMatch('종목 비중')
    expect(riskSettingsProblem({ ...ok, max_daily_orders: 201 })).toMatch('1~200회')
    expect(riskSettingsProblem({ ...ok, max_daily_orders: 0 })).toMatch('주문 횟수')
    expect(riskSettingsProblem({ ...ok, max_daily_orders: '' })).toMatch('주문 횟수')
  })
})

describe('오늘 주문 수 진행', () => {
  it('횟수·비율과 80% 이상 경고', () => {
    expect(dailyOrderProgress({ today_order_count: 7, max_daily_orders: 20 })).toEqual({ count: 7, max: 20, ratio: 0.35, warn: false })
    expect(dailyOrderProgress({ today_order_count: 16, max_daily_orders: 20 }).warn).toBe(true)
    expect(dailyOrderProgress({ today_order_count: 15, max_daily_orders: 20 }).warn).toBe(false)
    expect(dailyOrderProgress({ today_order_count: 25, max_daily_orders: 20 }).ratio).toBe(1)
  })
  it('예전 서버(필드 없음)면 표시하지 않는다', () => {
    expect(dailyOrderProgress({ max_daily_orders: 20 })).toBeNull()
    expect(dailyOrderProgress({ today_order_count: 3 })).toBeNull()
    expect(dailyOrderProgress(null)).toBeNull()
    expect(dailyOrderProgress({ today_order_count: 0, max_daily_orders: 20 }).count).toBe(0)
  })
})

describe('설정 입력칸 변환', () => {
  const saved = { env: 'mock', max_order_amount: 1_000_000, daily_loss_limit: 100_000, max_position_pct: 30, max_daily_orders: 20, enabled: true }
  it('예전 서버 응답이면 위험 제한 2칸은 기본값', () => {
    expect(settingsToForm({ env: 'real', max_order_amount: 1, daily_loss_limit: 2 })).toEqual({
      env: 'real', max_order_amount: 1, daily_loss_limit: 2, ...RISK_DEFAULTS,
    })
  })
  it('문자열 입력도 숫자로 비교해 바뀐 게 없으면 dirty 아님', () => {
    expect(settingsDirty({ ...settingsToForm(saved), max_order_amount: '1000000' }, saved)).toBe(false)
    expect(settingsDirty({ ...settingsToForm(saved), env: 'real' }, saved)).toBe(true)
    expect(settingsDirty({ ...settingsToForm(saved), max_daily_orders: '21' }, saved)).toBe(true)
    expect(settingsDirty(null, saved)).toBe(false)
  })
  it('저장 본문은 숫자로 바꾸고 다른 필드는 넣지 않는다', () => {
    const body = toSettingsBody({ env: 'mock', max_order_amount: '50000', daily_loss_limit: '10000', max_position_pct: '10', max_daily_orders: '5', extra: 1 })
    expect(body).toEqual({ env: 'mock', max_order_amount: 50000, daily_loss_limit: 10000, max_position_pct: 10, max_daily_orders: 5 })
  })
})

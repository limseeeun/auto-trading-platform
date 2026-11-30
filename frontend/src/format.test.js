import { describe, it, expect } from 'vitest'
import { anomalyLevel, canUseExit, conditionLabel, exitLabel, fmtPct, fmtShortDateTime, indicatorLabel, orderStatusLabel, PRESETS, speechText, tradeSource, toApiConditions, toFormCondition, toStrategyPayload } from './format.js'

describe('indicatorLabel', () => {
  it('지표 이름과 기간을 표시한다', () => {
    expect(indicatorLabel({ name: 'RSI', period: 14 })).toBe('RSI(14)')
    expect(indicatorLabel({ name: 'PRICE' })).toBe('현재가')
    expect(indicatorLabel({ name: 'SMA' })).toBe('단순이동평균(20)')
    expect(indicatorLabel(30)).toBe('30')
  })
})

describe('conditionLabel', () => {
  it('조건을 읽기 쉬운 문장으로 만든다', () => {
    const c = { left: { name: 'SMA', period: 5 }, op: 'cross_up', right: { name: 'SMA', period: 20 } }
    expect(conditionLabel(c)).toBe('단순이동평균(5) 상향 돌파 단순이동평균(20)')
  })
})

describe('toStrategyPayload', () => {
  it('폼 상태를 API 형식으로 바꾼다', () => {
    const form = { name: ' 테스트 ', symbol: '005930', side: 'buy', quantity: '10', cooldown_sec: '60', ...PRESETS[1] }
    form.name = ' 테스트 '
    const body = toStrategyPayload(form)
    expect(body.name).toBe('테스트')
    expect(body.quantity).toBe(10)
    expect(body.account).toBe('paper')
    expect(toStrategyPayload({ ...form, account: 'kiwoom' }).account).toBe('kiwoom')
    expect(body.conditions[0]).toEqual({
      left: { name: 'SMA', period: 5 },
      op: 'cross_up',
      right: { name: 'SMA', period: 20 },
    })
  })

  it('숫자 비교 조건과 현재가(기간 없음)를 처리한다', () => {
    const form = { name: 'x', symbol: '005930', side: 'sell', quantity: 1, cooldown_sec: 0, ...PRESETS[2] }
    form.name = 'x'
    const c = toStrategyPayload(form).conditions[0]
    expect(c.left).toEqual({ name: 'PRICE' })
    const rsi = toStrategyPayload({ ...form, ...PRESETS[0], name: 'y' }).conditions[0]
    expect(rsi.right).toBe(30)
  })
})

describe('PRESETS', () => {
  it('매수·매도 신호는 모두 돌파 조건이다 (구간 조건이면 머무는 동안 주문이 반복됨)', () => {
    for (const p of PRESETS) {
      for (const c of p.conditions) expect(['cross_up', 'cross_down']).toContain(c.op)
    }
  })

  it('매수·매도 프리셋이 짝을 이룬다', () => {
    expect(PRESETS.filter((p) => p.side === 'buy').length).toBeGreaterThan(0)
    expect(PRESETS.map((p) => p.name)).toContain('데드크로스 매도')
  })
})

describe('익절·손절', () => {
  const base = { name: 'x', symbol: '005930', side: 'buy', quantity: 1, cooldown_sec: 0, ...PRESETS[0] }

  it('모의 매수 전략에만 보낸다', () => {
    const body = toStrategyPayload({ ...base, take_profit_pct: '5', stop_loss_pct: '3' })
    expect(body.take_profit_pct).toBe(5)
    expect(body.stop_loss_pct).toBe(3)
    expect(toStrategyPayload({ ...base, take_profit_pct: '', stop_loss_pct: '0' }).take_profit_pct).toBeNull()
    expect(toStrategyPayload({ ...base, side: 'sell', take_profit_pct: '5' }).take_profit_pct).toBeNull()
    expect(toStrategyPayload({ ...base, account: 'kiwoom', stop_loss_pct: '3' }).stop_loss_pct).toBeNull()
    expect(canUseExit({ side: 'buy', account: 'paper' })).toBe(true)
    expect(canUseExit({ side: 'buy', account: 'kiwoom' })).toBe(false)
  })

  it('전략 목록에 설정을 표시한다', () => {
    expect(exitLabel({ take_profit_pct: 5, stop_loss_pct: 3 })).toBe('익절 +5% · 손절 -3%')
    expect(exitLabel({ take_profit_pct: null, stop_loss_pct: null })).toBe('')
  })

  it('익절·손절 매도 알림을 읽는다', () => {
    const alert = { type: 'order', message: '[RSI] 삼성전자 3주 익절 매도 (+5.71%) @ 74,000원', order: { status: 'FILLED' } }
    expect(speechText(alert)).toBe('삼성전자 3주 익절 매도 주문 체결')
  })
})

describe('tradeSource', () => {
  it('직접 주문과 자동매매(전략 이름)를 구분한다', () => {
    expect(tradeSource({ strategy_id: null })).toEqual({ auto: false, label: '직접', title: '직접 주문' })
    expect(tradeSource({ strategy_id: 3, strategy_name: 'RSI 매수' })).toEqual({ auto: true, label: 'RSI 매수', title: '자동매매: RSI 매수' })
    expect(tradeSource({ strategy_id: 3, strategy_name: null }).label).toBe('삭제된 전략')
    expect(tradeSource({}).auto).toBe(false) // 예전 응답에는 strategy_id가 없음
  })
})

describe('orderStatusLabel', () => {
  it('주문 상태를 한글로 표시한다', () => {
    expect(orderStatusLabel('FILLED')).toBe('체결')
    expect(orderStatusLabel('REJECTED')).toBe('거부')
    expect(orderStatusLabel('SUBMITTED')).toBe('접수')
    expect(orderStatusLabel(undefined)).toBe('체결')
  })
})

describe('speechText', () => {
  it('주문·이상거래 알림을 음성 문장으로 만든다', () => {
    expect(speechText({ type: 'order', message: '[RSI] 삼성전자 10주 매수 @ 70,000원' })).toBe('삼성전자 10주 매수 주문 체결')
    expect(speechText({ type: 'anomaly', name: '카카오' })).toBe('카카오 이상거래 감지')
    expect(speechText({ type: 'anomaly', name: '카카오', level_label: '경고' })).toBe('카카오 이상거래 경고 감지')
    expect(speechText({ type: 'price_alert', message: '삼성전자가 목표가에 도달했어요' })).toBe('삼성전자가 목표가에 도달했어요')
  })

  it('주문 상태(접수·거부)에 맞게 읽는다', () => {
    const pending = { type: 'order', message: '[RSI] 삼성전자 10주 매수 주문 접수 @ 70,000원', order: { status: 'SUBMITTED' } }
    const rejected = { type: 'order', message: '[RSI] 삼성전자 10주 매수 주문 거부: 현금이 부족해요', order: { status: 'REJECTED' } }
    expect(speechText(pending)).toBe('삼성전자 10주 매수 주문 접수')
    expect(speechText(rejected)).toBe('삼성전자 10주 매수 주문 거부')
  })

  it('키움 실거래 주문 알림을 읽는다', () => {
    const kiwoom = (status, label) => ({
      type: 'order',
      message: `[RSI] 키움 주문 ${label}: 삼성전자 10주 매수 (정상 처리)`,
      order: { status },
    })
    expect(speechText(kiwoom('SUBMITTED', '접수'))).toBe('키움 삼성전자 10주 매수 주문 접수')
    expect(speechText(kiwoom('BLOCKED', '차단'))).toBe('키움 삼성전자 10주 매수 주문 차단')
    expect(speechText(kiwoom('REJECTED', '거부'))).toBe('키움 삼성전자 10주 매수 주문 거부')
  })
})

describe('toFormCondition / toApiConditions', () => {
  it('백엔드 조건을 폼으로 바꿨다가 다시 되돌리면 같아야 한다', () => {
    const api = [
      { left: { name: 'RSI', period: 14 }, op: '<', right: 30 },
      { left: { name: 'SMA', period: 5 }, op: 'cross_up', right: { name: 'SMA', period: 20 } },
      { left: { name: 'PRICE' }, op: '>', right: { name: 'BB_MIDDLE', period: 20 } },
    ]
    expect(toApiConditions(api.map(toFormCondition))).toEqual(api)
  })
})

describe('fmtPct', () => {
  it('부호와 소수 둘째 자리', () => {
    expect(fmtPct(3.456)).toBe('+3.46%')
    expect(fmtPct(-1)).toBe('-1.00%')
    expect(fmtPct(null)).toBe('-')
  })
})

describe('이상거래 경보 등급', () => {
  it('새 등급과 예전 등급을 모두 표시한다', () => {
    expect(anomalyLevel('danger')).toEqual({ key: 'danger', label: '위험' })
    expect(anomalyLevel('caution').label).toBe('주의')
    expect(anomalyLevel('high')).toEqual({ key: 'warning', label: '경고' })
    expect(anomalyLevel(undefined).label).toBe('주의')
  })
})

describe('fmtShortDateTime (거래 기록 짧은 날짜)', () => {
  const now = new Date(2026, 10, 30, 21, 0) // 2026-11-30 21:00 (로컬 시각)

  it('올해 거래는 월.일 시:분', () => {
    expect(fmtShortDateTime(new Date(2026, 10, 30, 19, 52).toISOString(), now)).toBe('11.30 19:52')
    expect(fmtShortDateTime(new Date(2026, 0, 5, 9, 3).toISOString(), now)).toBe('01.05 09:03')
  })

  it('지난해 이전 거래는 연.월.일', () => {
    expect(fmtShortDateTime(new Date(2025, 10, 30, 19, 52).toISOString(), now)).toBe('25.11.30')
    expect(fmtShortDateTime(new Date(2009, 1, 3, 10, 0).toISOString(), now)).toBe('09.02.03')
  })

  it('시간대 표시가 없으면 UTC로 읽는다 (fmtDateTime과 같은 규칙)', () => {
    const utc = new Date(Date.UTC(2026, 10, 30, 10, 52))
    const local = `${String(utc.getMonth() + 1).padStart(2, '0')}.${String(utc.getDate()).padStart(2, '0')} ${String(utc.getHours()).padStart(2, '0')}:52`
    expect(fmtShortDateTime('2026-11-30T10:52:00', now)).toBe(local)
  })

  it('값이 없거나 날짜가 아니면 -', () => {
    expect(fmtShortDateTime(null, now)).toBe('-')
    expect(fmtShortDateTime('', now)).toBe('-')
    expect(fmtShortDateTime('not-a-date', now)).toBe('-')
  })
})

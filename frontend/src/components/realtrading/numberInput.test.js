import { describe, expect, it } from 'vitest'
import { caretAfterDigits, digitsOnly, koreanWon, reformatWithCaret, withCommas } from './numberInput.js'
import { riskSettingsProblem, settingsDirty, toSettingsBody } from './logic.js'

describe('digitsOnly (입력 글자 → 저장할 숫자 문자열)', () => {
  it('쉼표를 지운다', () => {
    expect(digitsOnly('1,000,000')).toBe('1000000')
  })
  it('빈 값은 빈 문자열', () => {
    expect(digitsOnly('')).toBe('')
    expect(digitsOnly(null)).toBe('')
    expect(digitsOnly(undefined)).toBe('')
  })
  it('숫자 아닌 문자는 버린다 (소수점·음수 부호 포함 → 정수만)', () => {
    expect(digitsOnly('abc')).toBe('')
    expect(digitsOnly('12a3원')).toBe('123')
    expect(digitsOnly('12.5')).toBe('125')
    expect(digitsOnly('-30')).toBe('30')
  })
  it('앞자리 0은 지우고 0 하나는 남긴다', () => {
    expect(digitsOnly('007')).toBe('7')
    expect(digitsOnly('000')).toBe('0')
  })
})

describe('withCommas (천 단위 쉼표)', () => {
  it('숫자와 숫자 문자열 모두', () => {
    expect(withCommas(1000000)).toBe('1,000,000')
    expect(withCommas('1000000')).toBe('1,000,000')
    expect(withCommas('999')).toBe('999')
    expect(withCommas(0)).toBe('0')
  })
  it('쉼표가 섞인 입력도 다시 맞춘다', () => {
    expect(withCommas('1,0000')).toBe('10,000')
  })
  it('빈 값·숫자 아닌 값은 빈 문자열', () => {
    expect(withCommas('')).toBe('')
    expect(withCommas(null)).toBe('')
    expect(withCommas('abc')).toBe('')
    expect(withCommas(NaN)).toBe('')
  })
})

describe('reformatWithCaret (쉼표가 바뀌어도 커서 유지)', () => {
  it('끝에 숫자를 치면 커서는 끝', () => {
    expect(reformatWithCaret('1,0000', 6)).toEqual({ digits: '10000', text: '10,000', caret: 6 })
  })
  it('가운데에 숫자를 넣어도 커서가 그 숫자 바로 뒤에 남는다', () => {
    // '1,0|00' 자리에 5 입력 → '1,05|00' → '10,5|00'
    expect(reformatWithCaret('1,0500', 4)).toEqual({ digits: '10500', text: '10,500', caret: 4 })
  })
  it('지워서 쉼표가 사라져도 커서가 같은 숫자 뒤에 있다', () => {
    // '1,00|0' 에서 백스페이스 → '1,0|0' → '10|0'
    expect(reformatWithCaret('1,00', 3)).toEqual({ digits: '100', text: '100', caret: 2 })
  })
  it('숫자 아닌 글자를 치면 값은 그대로, 커서는 제자리', () => {
    // '1,0|00' 에 'a' 입력 → '1,0a|00'
    expect(reformatWithCaret('1,0a00', 4)).toEqual({ digits: '1000', text: '1,000', caret: 3 })
  })
  it('쉼표 붙여넣기·빈 값', () => {
    expect(reformatWithCaret('5,000,000', 9)).toEqual({ digits: '5000000', text: '5,000,000', caret: 9 })
    expect(reformatWithCaret('', 0)).toEqual({ digits: '', text: '', caret: 0 })
  })
  it('앞자리 0을 지워도 커서가 음수로 가지 않는다', () => {
    expect(reformatWithCaret('05', 1)).toEqual({ digits: '5', text: '5', caret: 0 })
  })
  it('caretAfterDigits: 숫자 n개 뒤 위치', () => {
    expect(caretAfterDigits('1,234,567', 0)).toBe(0)
    expect(caretAfterDigits('1,234,567', 1)).toBe(1)
    expect(caretAfterDigits('1,234,567', 2)).toBe(3)
    expect(caretAfterDigits('1,234,567', 7)).toBe(9)
  })
})

describe('koreanWon (한국식 읽기 보조)', () => {
  it('만·억·조 단위로 읽는다', () => {
    expect(koreanWon(1000000)).toBe('100만 원')
    expect(koreanWon('15000000')).toBe('1,500만 원')
    expect(koreanWon(100000000)).toBe('1억 원')
    expect(koreanWon(120000000)).toBe('1억 2,000만 원')
    expect(koreanWon(12345)).toBe('1만 2,345원')
    expect(koreanWon(5000)).toBe('5,000원')
    expect(koreanWon(2000000000000)).toBe('2조 원')
    expect(koreanWon(0)).toBe('0원')
  })
  it('빈 값·숫자 아닌 값은 빈 문자열', () => {
    expect(koreanWon('')).toBe('')
    expect(koreanWon(null)).toBe('')
    expect(koreanWon('abc')).toBe('')
  })
})

describe('쉼표 표시와 기존 검증·dirty·저장의 연결', () => {
  const settings = { env: 'mock', max_order_amount: 1000000, daily_loss_limit: 500000, max_position_pct: 30, max_daily_orders: 50 }
  it('입력칸이 저장하는 숫자 문자열은 저장값과 같으면 dirty가 아니다', () => {
    const form = { env: 'mock', max_order_amount: digitsOnly('1,000,000'), daily_loss_limit: '500000', max_position_pct: '30', max_daily_orders: '50' }
    expect(settingsDirty(form, settings)).toBe(false)
    expect(toSettingsBody(form)).toEqual(settings)
    expect(riskSettingsProblem(form)).toBeNull()
  })
  it('값을 바꾸면 dirty, 저장 본문은 숫자', () => {
    const form = { env: 'mock', max_order_amount: digitsOnly('2,000,000'), daily_loss_limit: 500000, max_position_pct: 30, max_daily_orders: 50 }
    expect(settingsDirty(form, settings)).toBe(true)
    expect(toSettingsBody(form).max_order_amount).toBe(2000000)
  })
})

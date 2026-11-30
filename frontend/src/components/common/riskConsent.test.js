import { describe, expect, it } from 'vitest'
import {
  allConsented, checkedCount, consentIds, consentMissingText, consentSummary, emptyConsent, liveConfirmLabel,
  liveNoticeVariant, toggleAllConsent, toggleConsent,
} from './riskConsent.js'
import { RISK_NOTICE_VERSION, SIGNUP_NOTICE } from './riskNotice.js'

describe('위험 고지 문구', () => {
  it('버전과 회원가입 필수 항목 5개', () => {
    expect(RISK_NOTICE_VERSION).toBe('2026-12-01')
    expect(SIGNUP_NOTICE.items).toHaveLength(5)
    expect(consentIds('signup')).toEqual(['age', 'loss', 'no-advice', 'no-guarantee', 'education'])
  })

  it('실거래 고지는 "이해했어요" 하나', () => {
    expect(consentIds('live-mock')).toEqual(['ack'])
    expect(consentIds('live-real')).toEqual(['ack'])
  })
})

describe('체크 상태', () => {
  it('처음에는 아무것도 체크 안 됨', () => {
    const s = emptyConsent('signup')
    expect(s).toEqual({ age: false, loss: false, 'no-advice': false, 'no-guarantee': false, education: false })
    expect(allConsented(s, 'signup')).toBe(false)
    expect(consentSummary(s, 'signup')).toBe('none')
  })

  it('하나씩 체크 → 일부 → 전부', () => {
    let s = emptyConsent('signup')
    s = toggleConsent(s, 'signup', 'loss', true)
    expect(checkedCount(s, 'signup')).toBe(1)
    expect(consentSummary(s, 'signup')).toBe('some')
    s = toggleConsent(s, 'signup', 'no-guarantee', true)
    expect(allConsented(s, 'signup')).toBe(false)
    s = toggleConsent(s, 'signup', 'education', true)
    s = toggleConsent(s, 'signup', 'age', true)
    expect(allConsented(s, 'signup')).toBe(false)
    s = toggleConsent(s, 'signup', 'no-advice', true)
    expect(allConsented(s, 'signup')).toBe(true)
    expect(consentSummary(s, 'signup')).toBe('all')
    s = toggleConsent(s, 'signup', 'loss', false)
    expect(allConsented(s, 'signup')).toBe(false)
  })

  it('원래 상태를 바꾸지 않고 모르는 id는 무시', () => {
    const s = emptyConsent('signup')
    const next = toggleConsent(s, 'signup', 'loss', true)
    expect(s.loss).toBe(false)
    expect(next).not.toBe(s)
    expect(toggleConsent(s, 'signup', 'hack', true)).toBe(s)
  })

  it('빈 객체·null에서도 동작', () => {
    expect(toggleConsent({}, 'signup', 'education', true))
      .toEqual({ age: false, loss: false, 'no-advice': false, 'no-guarantee': false, education: true })
    expect(allConsented(null, 'signup')).toBe(false)
    expect(checkedCount(undefined, 'live-real')).toBe(0)
  })

  it('true가 아닌 값은 체크로 보지 않음', () => {
    expect(allConsented({ age: true, loss: 1, 'no-advice': true, 'no-guarantee': 'yes', education: true }, 'signup')).toBe(false)
  })

  it('전체 동의 토글', () => {
    const on = toggleAllConsent('signup', true)
    expect(on).toEqual({ age: true, loss: true, 'no-advice': true, 'no-guarantee': true, education: true })
    expect(allConsented(on, 'signup')).toBe(true)
    const off = toggleAllConsent('signup', false)
    expect(off).toEqual(emptyConsent('signup'))
  })

  it('실거래 확인 체크', () => {
    expect(allConsented(emptyConsent('live-real'), 'live-real')).toBe(false)
    expect(allConsented(toggleConsent({}, 'live-real', 'ack', true), 'live-real')).toBe(true)
  })
})

describe('안내 문구', () => {
  it('남은 필수 항목 수', () => {
    expect(consentMissingText(emptyConsent('signup'), 'signup')).toBe('필수 동의 항목 5개를 더 체크해야 가입할 수 있어요')
    expect(consentMissingText({ age: true, loss: true, 'no-advice': true, education: true }, 'signup')).toBe('필수 동의 항목 1개를 더 체크해야 가입할 수 있어요')
    expect(consentMissingText(toggleAllConsent('signup', true), 'signup')).toBeNull()
  })

  it('서버 종류 → 고지 종류·확인 버튼', () => {
    expect(liveNoticeVariant('real')).toBe('live-real')
    expect(liveNoticeVariant('mock')).toBe('live-mock')
    expect(liveNoticeVariant(undefined)).toBe('live-mock')
    expect(liveConfirmLabel('real')).toBe('실거래 시작')
    expect(liveConfirmLabel('mock')).toBe('모의 실거래 시작')
  })
})

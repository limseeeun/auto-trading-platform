import { describe, expect, it } from 'vitest'
import { KEY_NOTICE, PRIVACY_POLICY, PRIVACY_ROWS } from './privacyNotice.js'

describe('개인정보 안내 문구', () => {
  it('수집 항목 4줄과 보유기간 (실제 동작과 같아야 함)', () => {
    expect(PRIVACY_ROWS).toHaveLength(4)
    expect(PRIVACY_ROWS.map((r) => r.period)).toEqual(['탈퇴할 때까지', '탈퇴할 때까지', '탈퇴 후 1년', '3개월'])
    expect(PRIVACY_ROWS[3].items).toContain('IP 주소') // 로그인 시도 기록에 IP를 남긴다 (backend/app/auth/lockout.py)
  })

  it('처리방침 6개 항목, 첫 항목은 안내 표, 잠금 기준·보호책임자 포함', () => {
    expect(PRIVACY_POLICY.sections).toHaveLength(6)
    expect(PRIVACY_POLICY.sections[0].table).toBe(true)
    const text = PRIVACY_POLICY.sections.map((s) => s.text ?? '').join(' ')
    expect(text).toContain('5번 연속 실패하면 15분') // backend lockout.MAX_FAILURES, LOCK_SECONDS
    expect(text).toContain('ballduk04@kyonggi.ac.kr')
  })

  it('키 등록 안내 3줄', () => {
    expect(KEY_NOTICE).toHaveLength(3)
    expect(KEY_NOTICE[2]).toContain('전자금융거래법')
  })
})

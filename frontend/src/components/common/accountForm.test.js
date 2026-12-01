import { describe, expect, it } from 'vitest'
import { passwordProblem, reminderText, WITHDRAW_ITEMS, withdrawProblem } from './accountForm.js'

describe('비밀번호 변경 입력 검사', () => {
  const ok = { current: 'old-pass-1', next: 'new-pass-1', confirm: 'new-pass-1' }
  it('모두 맞으면 null', () => expect(passwordProblem(ok)).toBeNull())
  it('빈 칸', () => expect(passwordProblem({ ...ok, current: '' })).toBe('모든 칸을 입력해 주세요'))
  it('8자 미만', () => expect(passwordProblem({ ...ok, next: 'short', confirm: 'short' })).toContain('8자 이상'))
  it('확인 불일치', () => expect(passwordProblem({ ...ok, confirm: 'new-pass-2' })).toBe('새 비밀번호와 확인이 달라요'))
  it('지금과 같음', () => expect(passwordProblem({ current: 'same-pass', next: 'same-pass', confirm: 'same-pass' })).toContain('다른 비밀번호'))
})

describe('회원 탈퇴 입력 검사', () => {
  it('체크하고 비밀번호를 넣어야 함', () => {
    expect(withdrawProblem({ agreed: false, password: 'pw' })).toContain('체크')
    expect(withdrawProblem({ agreed: true, password: '' })).toBe('비밀번호를 입력해 주세요')
    expect(withdrawProblem({ agreed: true, password: 'pw' })).toBeNull()
  })
  it('되돌릴 수 없다는 안내 포함', () => expect(WITHDRAW_ITEMS.some((t) => t.includes('되돌릴 수 없어요'))).toBe(true))
})

describe('비밀번호 변경 권유 문장', () => {
  it('개월 단위', () => expect(reminderText({ days_since_change: 200 })).toBe('마지막으로 비밀번호를 바꾼 지 6개월이 지났어요'))
  it('한 달 미만은 일 단위', () => expect(reminderText({ days_since_change: 12 })).toContain('12일'))
  it('값이 없어도 깨지지 않음', () => expect(reminderText()).toContain('0일'))
})

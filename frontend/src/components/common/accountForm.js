// 내 계정 창의 입력 검사 (순수 함수, 단위 테스트 대상)
//   서버도 같은 규칙으로 다시 검사한다 (backend/app/api/auth.py)

export const PASSWORD_MIN = 8

// 비밀번호 변경 폼 → 버튼을 막을 이유 (없으면 null)
export function passwordProblem({ current = '', next = '', confirm = '' }) {
  if (!current || !next || !confirm) return '모든 칸을 입력해 주세요'
  if (next.length < PASSWORD_MIN) return `새 비밀번호는 ${PASSWORD_MIN}자 이상이어야 해요`
  if (next !== confirm) return '새 비밀번호와 확인이 달라요'
  if (next === current) return '지금 쓰는 비밀번호와 다른 비밀번호를 입력해 주세요'
  return null
}

// 회원 탈퇴 폼 → 버튼을 막을 이유 (없으면 null)
export function withdrawProblem({ agreed = false, password = '' }) {
  if (!agreed) return '탈퇴 안내를 확인했다는 항목에 체크해 주세요'
  if (!password) return '비밀번호를 입력해 주세요'
  return null
}

// 탈퇴하면 지워지는 것 (backend/app/auth/withdrawal.py와 맞춘다)
export const WITHDRAW_ITEMS = [
  '회원 정보와 로그인 기록이 지워지고, 모든 기기에서 로그아웃돼요',
  '가상계좌(국내·해외) 잔고·보유 종목·거래 내역, 전략, 가격 알림, 교육 진도가 지워져요',
  '등록한 키움 키가 키 저장소에서 지워져요',
  '로그인 시도 기록은 계정 보호를 위해 3개월 보관한 뒤 지워요',
  '지운 정보는 되돌릴 수 없어요. 같은 아이디로 다시 가입해도 예전 정보는 돌아오지 않아요',
]

// 비밀번호 변경 권유 창 문장 (backend/app/auth/password_age.py, 강제 아님)
//   { days_since_change: 200 } → "마지막으로 비밀번호를 바꾼 지 6개월이 지났어요"
export function reminderText({ days_since_change: days = 0 } = {}) {
  const months = Math.floor(days / 30)
  const ago = months >= 1 ? `${months}개월` : `${days}일`
  return `마지막으로 비밀번호를 바꾼 지 ${ago}이 지났어요`
}

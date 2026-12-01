// 비밀번호 변경 권유 창 (강제 아님, backend/app/auth/password_age.py)
//   로그인 뒤 한 번 서버에 물어보고, 마지막 변경(또는 가입) 뒤 180일이 지났으면 띄운다
//   "지금 변경" → 내 계정 창을 연다 / "다음에 변경하기"·닫기 → 180일 뒤에 다시 안내
import { useEffect, useState } from 'react'
import { KeyRound } from 'lucide-react'
import { api } from '../../api.js'
import ConfirmDialog from './ConfirmDialog.jsx'
import { reminderText } from './accountForm.js'
import './AccountDialog.css'

export default function PasswordReminder({ onChangeNow }) {
  const [status, setStatus] = useState(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    let alive = true
    api.passwordReminder()
      .then((st) => alive && st?.due && setStatus(st))
      .catch(() => {}) // 안내일 뿐이라 실패해도 조용히 넘어간다
    return () => { alive = false }
  }, [])

  const later = async () => {
    setBusy(true)
    await api.snoozePasswordReminder().catch(() => {}) // 실패하면 다음 로그인 때 다시 뜰 뿐
    setBusy(false)
    setStatus(null)
  }

  const changeNow = () => {
    setStatus(null)
    onChangeNow()
  }

  return (
    <ConfirmDialog open={!!status} title="비밀번호를 바꿔 보세요" tone="plain" confirmLabel="지금 변경"
      cancelLabel="다음에 변경하기" busy={busy} onConfirm={changeNow} onCancel={later}>
      <div className="account-dialog">
        <p className="ac-final ac-reminder">
          <KeyRound size={16} aria-hidden="true" />
          {status && reminderText(status)}.
        </p>
        <p className="muted small">
          다른 사이트와 같은 비밀번호를 쓰고 있다면 바꾸는 것을 권해요. 바꾸지 않아도 계속 쓸 수 있어요.
        </p>
      </div>
    </ConfirmDialog>
  )
}

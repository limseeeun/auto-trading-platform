// 내 계정 창 (헤더의 아이디를 누르면 열림): 비밀번호 변경 + 회원 탈퇴
//   창은 공통 확인 창(ConfirmDialog)을 쓰고, 탈퇴는 안내 → 확인 체크 → 비밀번호 → 마지막 확인 순서
//   입력값은 이 컴포넌트 상태에만 두고, 창을 닫으면 지운다
import { useState } from 'react'
import { KeyRound, TriangleAlert, UserX } from 'lucide-react'
import { api, auth } from '../../api.js'
import ConfirmDialog from './ConfirmDialog.jsx'
import { apiErrorText } from './orderErrors.js'
import { passwordProblem, WITHDRAW_ITEMS, withdrawProblem } from './accountForm.js'
import './AccountDialog.css'

const EMPTY_PW = { current: '', next: '', confirm: '' }

export default function AccountDialog({ open, onClose, username }) {
  const [pw, setPw] = useState(EMPTY_PW)
  const [pwMsg, setPwMsg] = useState(null) // { ok, text }
  const [showWithdraw, setShowWithdraw] = useState(false)
  const [wd, setWd] = useState({ agreed: false, password: '' })
  const [step, setStep] = useState('form') // form | confirm (탈퇴 마지막 확인)
  const [busy, setBusy] = useState(false)
  const [wdErr, setWdErr] = useState(null)

  const close = () => {
    if (busy) return
    setPw(EMPTY_PW)
    setPwMsg(null)
    setShowWithdraw(false)
    setWd({ agreed: false, password: '' })
    setStep('form')
    setWdErr(null)
    onClose()
  }

  const pwProblem = passwordProblem(pw)
  const changePassword = async (e) => {
    e.preventDefault()
    if (pwProblem) return
    setBusy(true)
    setPwMsg(null)
    try {
      await api.changePassword(pw.current, pw.next)
      setPw(EMPTY_PW)
      setPwMsg({ ok: true, text: '비밀번호를 바꿨어요. 다른 기기에서는 다시 로그인해야 해요' })
    } catch (err) {
      setPwMsg({ ok: false, text: apiErrorText(err) })
    } finally {
      setBusy(false)
    }
  }

  const wdProblem = withdrawProblem(wd)
  const withdraw = async () => {
    setBusy(true)
    setWdErr(null)
    try {
      await api.withdraw(wd.password, wd.agreed)
      auth.set(null) // 서버가 로그인 쿠키를 지웠다 → 로그인 화면으로
    } catch (err) {
      setWdErr(apiErrorText(err))
      setStep('form')
      setWd((v) => ({ ...v, password: '' }))
    } finally {
      setBusy(false)
    }
  }

  if (step === 'confirm') {
    return (
      <ConfirmDialog open={open} title="정말 탈퇴할까요?" tone="danger" confirmLabel="탈퇴" cancelLabel="취소"
        busy={busy} onConfirm={withdraw} onCancel={() => setStep('form')}>
        <p className="ac-final">
          <TriangleAlert size={16} aria-hidden="true" />
          <b>{username}</b> 계정과 모든 정보가 지워지고 되돌릴 수 없어요.
        </p>
      </ConfirmDialog>
    )
  }

  return (
    <ConfirmDialog open={open} title="내 계정" tone="plain" confirmLabel="닫기" cancelLabel={null} busy={busy}
      onConfirm={close} onCancel={close}>
      <div className="account-dialog">
        <p className="muted small">아이디: <b className="ac-user">{username}</b></p>

        <form className="ac-section" onSubmit={changePassword}>
          <h3><KeyRound size={15} aria-hidden="true" />비밀번호 변경</h3>
          <label>
            현재 비밀번호
            <input type="password" autoComplete="current-password" value={pw.current}
              onChange={(e) => setPw({ ...pw, current: e.target.value })} />
          </label>
          <label>
            새 비밀번호 (8자 이상)
            <input type="password" autoComplete="new-password" value={pw.next}
              onChange={(e) => setPw({ ...pw, next: e.target.value })} />
          </label>
          <label>
            새 비밀번호 확인
            <input type="password" autoComplete="new-password" value={pw.confirm}
              onChange={(e) => setPw({ ...pw, confirm: e.target.value })} />
          </label>
          {pw.next && pw.confirm && pwProblem && pwProblem !== '모든 칸을 입력해 주세요' && (
            <p className="muted small">{pwProblem}</p>
          )}
          <button type="submit" className="btn btn-primary" disabled={busy || !!pwProblem}>비밀번호 변경</button>
          {pwMsg && <p className={pwMsg.ok ? 'msg-ok' : 'msg-err'} role="status">{pwMsg.text}</p>}
        </form>

        <section className="ac-section ac-danger">
          {!showWithdraw ? (
            <button type="button" className="ac-link" onClick={() => setShowWithdraw(true)}>
              <UserX size={14} aria-hidden="true" />회원 탈퇴
            </button>
          ) : (
            <>
              <h3><UserX size={15} aria-hidden="true" />회원 탈퇴</h3>
              <ul className="ac-list">
                {WITHDRAW_ITEMS.map((t) => <li key={t}>{t}</li>)}
              </ul>
              <p className="muted small">실거래가 켜져 있거나 키움에 미체결 주문이 있으면 먼저 정리해야 탈퇴할 수 있어요.</p>
              <label className="ac-check">
                <input type="checkbox" checked={wd.agreed} onChange={(e) => setWd({ ...wd, agreed: e.target.checked })} />
                위 안내를 확인했어요
              </label>
              <label>
                비밀번호
                <input type="password" autoComplete="current-password" value={wd.password}
                  onChange={(e) => setWd({ ...wd, password: e.target.value })} />
              </label>
              <button type="button" className="btn btn-buy" disabled={busy || !!wdProblem}
                onClick={() => (setWdErr(null), setStep('confirm'))}>
                탈퇴하기
              </button>
              {wdErr && <p className="msg-err" role="alert">{wdErr}</p>}
            </>
          )}
        </section>
      </div>
    </ConfirmDialog>
  )
}

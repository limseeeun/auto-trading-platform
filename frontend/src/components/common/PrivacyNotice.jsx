// 개인정보 수집·이용 안내 (회원가입) + 개인정보 처리방침 창
//   문구는 privacyNotice.js에서만 바꾼다
//   안내는 체크박스 없이 보여 주기만 한다 (위험 고지 동의와 따로)
import { useState } from 'react'
import { ShieldCheck } from 'lucide-react'
import ConfirmDialog from './ConfirmDialog.jsx'
import { PRIVACY_NOTICE, PRIVACY_POLICY, PRIVACY_POLICY_DATE, PRIVACY_ROWS } from './privacyNotice.js'
import './PrivacyNotice.css'

export function PrivacyTable() {
  return (
    <table className="pn-table">
      <thead>
        <tr><th scope="col">항목</th><th scope="col">목적</th><th scope="col">보유기간</th></tr>
      </thead>
      <tbody>
        {PRIVACY_ROWS.map((r) => (
          <tr key={r.items}><td>{r.items}</td><td>{r.purpose}</td><td className="pn-period">{r.period}</td></tr>
        ))}
      </tbody>
    </table>
  )
}

// 처리방침 창. open이 false면 아무것도 그리지 않는다
export function PrivacyPolicyDialog({ open, onClose }) {
  return (
    <ConfirmDialog open={open} title={PRIVACY_POLICY.title} tone="plain" confirmLabel="닫기" cancelLabel={null}
      onConfirm={onClose} onCancel={onClose}>
      <div className="pn-policy">
        <ol>
          {PRIVACY_POLICY.sections.map((sec) => (
            <li key={sec.heading}>
              <b>{sec.heading}</b>
              {sec.table ? <PrivacyTable /> : <p>{sec.text}</p>}
            </li>
          ))}
        </ol>
        <p className="muted small">시행일: {PRIVACY_POLICY_DATE}</p>
      </div>
    </ConfirmDialog>
  )
}

// 처리방침을 여는 글자 버튼 (로그인·회원가입 화면, 헤더 등)
export function PrivacyPolicyLink({ className = '', children = '개인정보 처리방침' }) {
  const [open, setOpen] = useState(false)
  return (
    <>
      <button type="button" className={`pn-link ${className}`} onClick={() => setOpen(true)}>{children}</button>
      <PrivacyPolicyDialog open={open} onClose={() => setOpen(false)} />
    </>
  )
}

// 회원가입 화면의 수집·이용 안내
export default function PrivacyNotice() {
  return (
    <section className="privacy-notice" aria-label={PRIVACY_NOTICE.title}>
      <div className="pn-head">
        <ShieldCheck size={18} aria-hidden="true" className="pn-icon" />
        <h3>{PRIVACY_NOTICE.title}</h3>
      </div>
      <p className="pn-lead">{PRIVACY_NOTICE.lead}</p>
      <PrivacyTable />
      <PrivacyPolicyLink>{PRIVACY_NOTICE.policyLink}</PrivacyPolicyLink>
    </section>
  )
}

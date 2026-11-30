import { useEffect, useId, useRef } from 'react'
import { Info, ScrollText, TriangleAlert } from 'lucide-react'
import EnvBadge from './EnvBadge.jsx'
import { consentSummary, emptyConsent, noticeOf, toggleAllConsent, toggleConsent } from './riskConsent.js'
import './RiskNotice.css'

const HEAD_ICON = { signup: ScrollText, 'live-mock': Info, 'live-real': TriangleAlert }
const ENV_OF = { 'live-mock': 'mock', 'live-real': 'real' }

// 위험 고지 본문 + 동의 체크박스
//   variant: 'signup'(회원가입 동의) | 'live-mock'(키움 모의 실거래 켜기) | 'live-real'(키움 실전 켜기, 빨간 강조)
//   value: { [항목 id]: boolean } — 부모가 들고 있는 체크 상태 (없으면 모두 해제로 본다)
//   onChange(next): 체크가 바뀔 때마다 새 상태를 알림. 모두 체크했는지는 riskConsent.js의 allConsented로 판정
//   문구는 riskNotice.js에서만 바꾼다
export default function RiskNotice({ variant = 'signup', value, onChange, className = '' }) {
  const notice = noticeOf(variant)
  const state = value ?? emptyConsent(variant)
  const summary = consentSummary(state, variant)
  const isSignup = variant === 'signup'
  const Icon = HEAD_ICON[variant] ?? ScrollText
  const titleId = useId()
  const allRef = useRef(null)

  // 일부만 체크했을 때 '전체 동의' 칸을 가운데 줄로
  useEffect(() => {
    if (allRef.current) allRef.current.indeterminate = summary === 'some'
  }, [summary])

  const set = (id) => (e) => onChange?.(toggleConsent(state, variant, id, e.target.checked))

  return (
    <section className={`risk-notice rn-${variant} ${className}`} aria-labelledby={titleId}>
      <div className="rn-head">
        <Icon size={18} aria-hidden="true" className="rn-icon" />
        <h3 id={titleId}>{notice.title}</h3>
        {ENV_OF[variant] && <EnvBadge mode={ENV_OF[variant]} className="rn-env" />}
      </div>

      {isSignup ? (
        // 회원가입: 높이를 제한하고 스크롤 (키보드로도 스크롤되게 포커스 가능)
        <div className="rn-body rn-scroll" tabIndex={0} role="region" aria-label={`${notice.title} 본문`}>
          <p className="rn-lead">{notice.lead}</p>
          <ul className="rn-points">
            {notice.summary.map((t) => <li key={t}>{t}</li>)}
          </ul>
        </div>
      ) : (
        <div className="rn-body">
          <p className="rn-lead">{notice.lead}</p>
          {notice.warnings.length > 0 && (
            <ul className="rn-points rn-warnings">
              {notice.warnings.map((t) => <li key={t}>{t}</li>)}
            </ul>
          )}
          <ul className="rn-points">
            {notice.points.map((t) => <li key={t}>{t}</li>)}
          </ul>
        </div>
      )}

      <div className="rn-checks">
        {isSignup && (
          <label className="rn-check rn-check-all">
            <input ref={allRef} type="checkbox" checked={summary === 'all'}
              onChange={(e) => onChange?.(toggleAllConsent(variant, e.target.checked))} />
            <span>{notice.allLabel}</span>
          </label>
        )}
        {notice.items.map((it) => (
          <label key={it.id} className={`rn-check ${isSignup ? 'rn-check-item' : 'rn-check-ack'}`}>
            <input type="checkbox" checked={state[it.id] === true} onChange={set(it.id)} />
            <span>
              {isSignup && <em className="rn-required">[필수]</em>}
              {it.label}
            </span>
          </label>
        ))}
      </div>
    </section>
  )
}

import { Activity, LogOut, Moon, ShieldCheck, Sun, Volume2, VolumeX } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { api, auth } from '../api.js'
import { usePolling } from '../hooks.js'
import { PAGES } from '../navigation.js'
import { KillSwitchButton } from './common/KillSwitch.jsx'
import AccountDialog from './common/AccountDialog.jsx'
import PasswordReminder from './common/PasswordReminder.jsx'
import { PrivacyPolicyDialog } from './common/PrivacyNotice.jsx'
import Logo from './Logo.jsx'
import './Header.css'

// 상단 헤더: [로고] [메뉴 4개] [긴급 정지 · 시스템 상태 · 음성 알림 · 테마 · 사용자]
// 컨테이너 연결 상태: 평소엔 "시스템 6/6" 한 줄로 접어 두고, 눌러서 자세히 본다 (발표 때 컨테이너 간 통신 시연용)
const SERVICES = [
  ['kafka', 'Kafka', '시세 스트림'],
  ['redis', 'Redis', '캐시·알림'],
  ['postgres', 'PostgreSQL', '전략·주문 저장'],
  ['vault', 'Vault', '키 보관'],
  ['ai', 'AI', '이상거래 탐지'],
]

export default function Header({ voice, onToggleVoice, wsConnected, page, onPage, username, theme, onToggleTheme }) {
  const [privacyOpen, setPrivacyOpen] = useState(false)
  const [accountOpen, setAccountOpen] = useState(false)
  const { data } = usePolling(api.health, 5000)
  const deps = data?.deps ?? {}
  const items = [
    ...SERVICES.map(([key, name, desc]) => ({ name, desc, ok: Boolean(deps[key]) })),
    { name: '실시간', desc: '알림 WebSocket', ok: wsConnected },
  ]
  const nextTheme = theme === 'dark' ? '밝은' : '어두운'

  return (
    <header className="topbar">
      <button className="topbar-brand" onClick={() => onPage('education')} title="교육 화면으로">
        <Logo size={30} />
        <span className="topbar-name">지능형 자동매매 플랫폼</span>
      </button>

      <nav className="topbar-nav" aria-label="메뉴">
        {PAGES.map((item) => (
          <button
            key={item.id}
            className={page === item.id ? 'on' : ''}
            onClick={() => onPage(item.id)}
            title={item.description}
            aria-current={page === item.id ? 'page' : undefined}
          >
            <item.icon size={18} aria-hidden />
            {item.title}
          </button>
        ))}
      </nav>

      <div className="topbar-actions">
        {/* 긴급 정지는 모든 화면에서 바로 누를 수 있게 글자까지 보이는 버튼으로 둔다 */}
        <KillSwitchButton />
        <StatusMenu items={items} />
        <button
          className={`topbar-icon ${voice ? 'on' : ''}`}
          onClick={onToggleVoice}
          title={voice ? '음성 알림 끄기' : '음성 알림 켜기'}
          aria-pressed={voice}
        >
          {voice ? <Volume2 size={18} aria-hidden /> : <VolumeX size={18} aria-hidden />}
        </button>
        <button className="topbar-icon" onClick={onToggleTheme} title={`${nextTheme} 화면으로 변경`} aria-label={`${nextTheme} 화면으로 변경`}>
          {theme === 'dark' ? <Sun size={18} aria-hidden /> : <Moon size={18} aria-hidden />}
        </button>
        <div className="topbar-user">
          <button type="button" className="topbar-account" onClick={() => setAccountOpen(true)} title="내 계정"
            aria-label={`내 계정 (${username})`}>
            <span className="avatar" aria-hidden>
              {username.slice(0, 1).toUpperCase()}
            </span>
            <span className="topbar-username">{username}</span>
          </button>
          <AccountDialog open={accountOpen} onClose={() => setAccountOpen(false)} username={username} />
          <PasswordReminder onChangeNow={() => setAccountOpen(true)} />
          <button className="topbar-icon" onClick={() => setPrivacyOpen(true)} title="개인정보 처리방침" aria-label="개인정보 처리방침">
            <ShieldCheck size={16} aria-hidden />
          </button>
          <PrivacyPolicyDialog open={privacyOpen} onClose={() => setPrivacyOpen(false)} />
          <button className="topbar-icon" onClick={() => api.logout().catch(() => {}).finally(() => auth.set(null))} title="로그아웃" aria-label="로그아웃">
            <LogOut size={16} aria-hidden />
          </button>
        </div>
      </div>
    </header>
  )
}

function StatusMenu({ items }) {
  const [open, setOpen] = useState(false)
  const ref = useRef(null)
  const okCount = items.filter((s) => s.ok).length
  const level = okCount === items.length ? 'ok' : okCount === 0 ? 'bad' : 'warn'

  // 바깥을 누르면 닫기
  useEffect(() => {
    if (!open) return undefined
    const close = (e) => {
      if (!ref.current?.contains(e.target)) setOpen(false)
    }
    document.addEventListener('mousedown', close)
    return () => document.removeEventListener('mousedown', close)
  }, [open])

  return (
    <div className="status-menu" ref={ref}>
      <button className={`status-btn ${level}`} onClick={() => setOpen((v) => !v)} aria-expanded={open}>
        <i aria-hidden /> 시스템 {okCount}/{items.length}
      </button>
      {open && (
        <div className="status-pop" role="dialog" aria-label="시스템 연결 상태">
          <p className="status-pop-title">
            <Activity size={14} aria-hidden /> 컨테이너 연결 상태
          </p>
          <ul>
            {items.map((s) => (
              <li key={s.name} className={s.ok ? 'ok' : 'bad'}>
                <i aria-hidden />
                <b>{s.name}</b>
                <span>{s.desc}</span>
                <em>{s.ok ? '연결됨' : '끊김'}</em>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  )
}

import { LogOut, Moon, Sun, User, Volume2, VolumeX } from 'lucide-react'
import { api, auth } from '../api.js'
import { usePolling } from '../hooks.js'
import { PAGE_INFO, PAGES } from '../navigation.js'
import { KillSwitchButton } from './common/KillSwitch.jsx'

const LABEL = { kafka: 'Kafka', redis: 'Redis', postgres: 'DB', vault: 'Vault', ai: 'AI' }

export default function Header({ voice, onToggleVoice, wsConnected, page, onPage, username, theme, onToggleTheme }) {
  const { data } = usePolling(api.health, 5000)
  const deps = data?.deps ?? {}
  const current = PAGE_INFO[page] ?? PAGE_INFO.education

  return (
    <header className="header">
      <div className="brand">
        <span className="logo">◆</span>
        <div>
          <h1>지능형 자동매매 플랫폼</h1>
          <p>보조지표 전략 자동 실행 · AI 이상거래 탐지 · 모의투자</p>
        </div>
      </div>
      <nav className="tabs">
        {PAGES.map((item) => (
          <button key={item.id} className={page === item.id ? 'on' : ''} onClick={() => onPage(item.id)}>
            <item.icon size={18} aria-hidden />
            <span className="tab-text">
              <small>{item.eyebrow}</small><span>{item.title}</span>
            </span>
          </button>
        ))}
      </nav>
      <div className="header-right">
        <div className="mode-chip" title={current.description}>
          <small>{current.eyebrow}</small><b>{current.title}</b>
        </div>
        <div className="status-chips">
          {Object.keys(LABEL).map((k) => (
            <span key={k} className={`chip ${deps[k] ? 'ok' : 'bad'}`} title={deps[k] ? '연결됨' : '연결 안 됨'}>
              <i /> {LABEL[k]}
            </span>
          ))}
          <span className={`chip ${wsConnected ? 'ok' : 'bad'}`} title="실시간 알림 연결">
            <i /> 실시간
          </span>
        </div>
        <KillSwitchButton />
        <button className={`btn ${voice ? 'btn-on' : ''}`} onClick={onToggleVoice}>
          {voice ? <Volume2 size={16} aria-hidden /> : <VolumeX size={16} aria-hidden />}
          {voice ? '음성 알림 켜짐' : '음성 알림 꺼짐'}
        </button>
        <button
          className="btn theme-toggle"
          onClick={onToggleTheme}
          aria-label={`${theme === 'dark' ? '라이트' : '다크'} 모드로 변경`}
          title={`${theme === 'dark' ? '밝은' : '어두운'} 화면으로 변경`}
        >
          {theme === 'dark' ? <Sun size={16} aria-hidden /> : <Moon size={16} aria-hidden />}
          {theme === 'dark' ? '라이트 모드' : '다크 모드'}
        </button>
        <span className="user-chip" title="로그인한 계정">
          <User size={14} aria-hidden /> {username}
          <button className="icon-btn" onClick={() => auth.set(null)} title="로그아웃">
            <LogOut size={14} aria-hidden />
            로그아웃
          </button>
        </span>
      </div>
    </header>
  )
}

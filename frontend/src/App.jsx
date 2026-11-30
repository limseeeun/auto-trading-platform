import { useCallback, useEffect, useMemo, useState } from 'react'
import { api, auth } from './api.js'
import { KillSwitchBanner } from './components/common/KillSwitch.jsx'
import { KillSwitchContext, isKillSwitchMessage, toKillSwitchState } from './components/common/killSwitch.js'
import PriceFeedBanner from './components/common/PriceFeedBanner.jsx'
import EducationPage from './components/education/EducationPage.jsx'
import Header from './components/Header.jsx'
import LoginScreen from './components/LoginScreen.jsx'
import PaperTradingPage from './components/PaperTradingPage.jsx'
import RealTradingPage from './components/realtrading/RealTradingPage.jsx'
import TimeMachinePage from './components/timemachine/TimeMachinePage.jsx'
import { speechText } from './format.js'
import { useAlertSocket, usePolling } from './hooks.js'

function speak(text) {
  if (!('speechSynthesis' in window) || window.speechSynthesis.pending) return // 밀려 있으면 건너뜀
  const u = new SpeechSynthesisUtterance(text)
  u.lang = 'ko-KR'
  u.rate = 1.1
  window.speechSynthesis.speak(u)
}

export default function App() {
  const [user, setUser] = useState(auth.get())
  const [theme, setTheme] = useState(() => localStorage.getItem('atp-theme') || 'dark')

  useEffect(() => {
    const onChange = (e) => setUser(e.detail)
    window.addEventListener('auth:change', onChange)
    return () => window.removeEventListener('auth:change', onChange)
  }, [])

  useEffect(() => {
    document.documentElement.dataset.theme = theme
    document.documentElement.style.colorScheme = theme
    localStorage.setItem('atp-theme', theme)
    window.dispatchEvent(new CustomEvent('theme:change', { detail: theme }))
  }, [theme])

  if (!user) {
    return (
      <LoginScreen
        theme={theme}
        onToggleTheme={() => setTheme((current) => (current === 'dark' ? 'light' : 'dark'))}
      />
    )
  }
  // key: 다른 계정으로 바꾸면 화면 상태·WebSocket을 새로 시작
  return <Dashboard key={user.username} username={user.username} theme={theme} onTheme={setTheme} />
}

function Dashboard({ username, theme, onTheme }) {
  const [page, setPage] = useState('education')
  const [voice, setVoice] = useState(false)
  const [alerts, setAlerts] = useState([])
  const { data: prices } = usePolling(api.prices, 5000)
  const { data: anomaliesData } = usePolling(() => api.anomalies(30), 2000)

  // 긴급 정지 상태 (명세 6번): 로그인 후 GET으로 불러오고, 알림 WebSocket의 kill_switch 메시지로 갱신
  const [killSwitch, setKillSwitch] = useState({ active: false, activatedAt: null, loaded: false })
  const [killResult, setKillResult] = useState(null) // 이 화면에서 켰을 때의 결과 (취소 못 한 주문 표시용)
  const setKillStatus = useCallback((s) => setKillSwitch({ ...toKillSwitchState(s), loaded: true }), [])
  const refreshKillSwitch = useCallback(() => api.killSwitchStatus().then(setKillStatus).catch(() => {}), [setKillStatus])
  const killSwitchValue = useMemo(
    () => ({ ...killSwitch, lastResult: killResult, setStatus: setKillStatus, setResult: setKillResult, refresh: refreshKillSwitch }),
    [killSwitch, killResult, setKillStatus, refreshKillSwitch],
  )

  // 처음 열었을 때 최근 알림·긴급 정지 상태 불러오기
  useEffect(() => {
    api.alerts(30).then(setAlerts).catch(() => {})
    refreshKillSwitch()
  }, [refreshKillSwitch])

  const onAlert = useCallback(
    (a) => {
      if (isKillSwitchMessage(a)) {
        // 다른 탭·기기에서 켜고 끈 것도 반영. 해제됐으면 이 화면의 지난 결과도 지운다
        setKillStatus({ active: a.active, timestamp: a.timestamp })
        if (!a.active) setKillResult(null)
      }
      setAlerts((prev) => [a, ...prev].slice(0, 50))
      // 음성은 주문 체결과 '경고' 이상 이상거래만 (주의 등급은 화면에만)
      if (voice && (a.type === 'order' || a.type === 'price_alert' || ['warning', 'danger', 'high'].includes(a.level))) speak(speechText(a))
    },
    [voice, setKillStatus],
  )
  const wsConnected = useAlertSocket(onAlert)

  // 알림 WebSocket이 끊겼다 다시 붙으면 그 사이 놓친 긴급 정지 변화를 다시 확인
  useEffect(() => {
    if (wsConnected) refreshKillSwitch()
  }, [wsConnected, refreshKillSwitch])

  const symbols = prices ?? []
  const anomalies = anomaliesData ?? []

  return (
    <KillSwitchContext.Provider value={killSwitchValue}>
      <div className="app">
        <div className="app-top">
          <Header
            voice={voice}
            onToggleVoice={() => setVoice((v) => !v)}
            wsConnected={wsConnected}
            page={page}
            onPage={setPage}
            username={username}
            theme={theme}
            onToggleTheme={() => onTheme((current) => (current === 'dark' ? 'light' : 'dark'))}
          />
          <KillSwitchBanner />
          <PriceFeedBanner />
        </div>
        {page === 'education' ? (
          <main className="tm-main">
            <EducationPage onNavigate={setPage} />
          </main>
        ) : page === 'paper' ? (
          <PaperTradingPage symbols={symbols} alerts={alerts} anomalies={anomalies} />
        ) : page === 'timemachine' ? (
          <main className="tm-main">
            <TimeMachinePage />
          </main>
        ) : (
          <RealTradingPage symbols={symbols} alerts={alerts} anomalies={anomalies} />
        )}
      </div>
    </KillSwitchContext.Provider>
  )
}

import { useState } from 'react'
import { CalendarRange, Clock3, ChevronRight, ChevronsRight, ClipboardCheck, FastForward, Flag, LogOut, Pause, Play, X } from 'lucide-react'
import Calendar from './Calendar.jsx'
import { marketClock, progressPct, travelDate } from './travel.js'

export const SPEEDS = [
  { label: '1일/초', ms: 1000 },
  { label: '2일/초', ms: 500 },
  { label: '5일/초', ms: 200 },
]

// 시간 콘솔: 지금 날짜, 출발일 → 마지막 거래일 진행 막대, 재생·건너뛰기·중간 점검·종료
export default function TravelConsole({
  view, playing, onTogglePlay, speed, onSpeed, onStep, onJump, tradingDays, onCheck, checking, onFinish, onExit,
}) {
  const [calOpen, setCalOpen] = useState(false)
  const when = travelDate(view.date)
  const clock = marketClock(view.market)
  const pct = progressPct(view)
  const done = view.days_left === 0

  return (
    <div className="tt-console">
      <div className="tt-clock">
        <span className="tt-kicker">지금 여기는</span>
        <div className="tt-now">
          <b className="num tt-today">{when.dots}</b>
          <span className="tt-time" title={clock.hint}>
            <Clock3 size={14} aria-hidden="true" />
            <b className="num">{clock.time}</b>
            <span>{clock.label}</span>
          </span>
        </div>
        <span className="tt-weekday">{when.weekday} · D+{view.days_passed}</span>
      </div>

      <div className="tt-track" aria-label={`진행 ${pct}%`}>
        <div className="tt-rail">
          <i style={{ width: `${pct}%` }} />
          <em style={{ left: `${pct}%` }} />
        </div>
        <div className="tt-track-labels num">
          <span>출발 {view.start_date}</span>
          <span>남은 거래일 {view.days_left}</span>
          <span>{view.end_date}</span>
        </div>
      </div>

      <div className="tt-controls">
        <button
          type="button"
          className={`tt-playbtn${playing ? ' is-on' : ''}`}
          onClick={onTogglePlay}
          disabled={done}
          aria-label={playing ? '일시정지' : '재생'}
          title={playing ? '일시정지' : '재생'}
        >
          {playing ? <Pause size={18} aria-hidden="true" /> : <Play size={18} aria-hidden="true" />}
        </button>
        <div className="seg tt-speed" role="group" aria-label="재생 속도">
          {SPEEDS.map((s) => (
            <button key={s.ms} type="button" className={speed === s.ms ? 'on' : ''} onClick={() => onSpeed(s.ms)}>{s.label}</button>
          ))}
        </div>
        <button type="button" className="btn" onClick={() => onStep(1)} disabled={playing || done}>
          다음 날 <ChevronRight size={15} aria-hidden="true" />
        </button>
        <button type="button" className="btn" onClick={() => onStep(5)} disabled={playing || done}>
          +5일 <ChevronsRight size={15} aria-hidden="true" />
        </button>
        <button type="button" className="btn" onClick={() => onStep(20)} disabled={playing || done} title="약 20거래일">
          +1달 <FastForward size={15} aria-hidden="true" />
        </button>
        <button
          type="button"
          className={`btn${calOpen ? ' btn-on' : ''}`}
          onClick={() => setCalOpen((o) => !o)}
          disabled={playing || done}
          aria-expanded={calOpen}
        >
          <CalendarRange size={15} aria-hidden="true" /> 날짜로 이동
        </button>
        <button type="button" className="btn" onClick={onCheck} disabled={checking}>
          <ClipboardCheck size={15} aria-hidden="true" /> 중간 점검
        </button>
        <button type="button" className="btn btn-primary" onClick={onFinish}>
          <Flag size={15} aria-hidden="true" /> 여행 끝내기
        </button>
        <button type="button" className="btn btn-ghost tt-exit" onClick={onExit} title="이 여행은 기록장에 남아서 나중에 이어 할 수 있어요">
          <LogOut size={15} aria-hidden="true" /> 나가기
        </button>
      </div>

      {calOpen && (
        <div className="tt-jump" role="dialog" aria-label="날짜로 이동">
          <div className="tt-jump-head">
            <div>
              <b>어디까지 건너뛸까요?</b>
              <p className="muted small">지금({view.date})보다 뒤의 거래일만 고를 수 있어요. 건너뛴 날들의 시세는 차트에 그대로 쌓여요.</p>
            </div>
            <button type="button" className="icon-btn" onClick={() => setCalOpen(false)} aria-label="닫기"><X size={16} /></button>
          </div>
          <Calendar
            value={null}
            current={view.date}
            min={nextDay(view.date)}
            max={view.end_date}
            tradingDays={tradingDays?.size ? tradingDays : undefined}
            onPick={(iso) => {
              setCalOpen(false)
              onJump(iso)
            }}
          />
        </div>
      )}
    </div>
  )
}

function nextDay(iso) {
  const d = new Date(`${iso}T00:00:00`)
  d.setDate(d.getDate() + 1)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

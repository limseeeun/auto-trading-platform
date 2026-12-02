import { useEffect, useState } from 'react'
import { ChevronLeft, ChevronRight } from 'lucide-react'
import { addMonths, beforeMonth, dayState, monthGrid, monthOf, startMonth, yearsBetween } from './calendar.js'

const WEEK = ['일', '월', '화', '수', '목', '금', '토']

// 펼쳐 보는 달력: 거래일만 누를 수 있고, 연도·월 버튼으로 빠르게 건너뛴다
//   tradingDays: Set<'YYYY-MM-DD'> (없으면 범위 안 모든 날), marks: { 'YYYY-MM-DD': '설명' }
//   current: 지금 날짜 표시(타임머신 진행 중), months: 나란히 펼칠 달 수
export default function Calendar({ value, onPick, min, max, tradingDays, marks = {}, current, months = 2 }) {
  const [view, setView] = useState(() => startMonth(value || current, { min, max, months }))
  const years = yearsBetween(min, max)

  // 범위가 바뀌면(다른 종목) 고른 날짜가 보이게
  useEffect(() => {
    setView(startMonth(value || current, { min, max, months }))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [min, max, months])

  const first = min ? monthOf(min) : null
  const last = max ? monthOf(max) : null
  const shown = Array.from({ length: months }, (_, i) => addMonths(view, i))
  const canPrev = !first || beforeMonth(first, view)
  const canNext = !last || beforeMonth(shown.at(-1), last)
  const jump = (target) => {
    let next = target
    if (last && beforeMonth(last, addMonths(next, months - 1))) next = addMonths(last, -(months - 1))
    if (first && beforeMonth(next, first)) next = first
    setView(next)
  }

  return (
    <div className="tt-cal">
      <div className="tt-cal-nav">
        <button type="button" className="icon-btn" onClick={() => setView((v) => addMonths(v, -1))} disabled={!canPrev} aria-label="이전 달">
          <ChevronLeft size={16} />
        </button>
        <div className="tt-cal-years" role="group" aria-label="연도">
          {years.map((y) => (
            <button key={y} type="button" className={y === view.y ? 'is-on' : ''} onClick={() => jump({ y, m: view.m })}>{y}</button>
          ))}
        </div>
        <button type="button" className="icon-btn" onClick={() => setView((v) => addMonths(v, 1))} disabled={!canNext} aria-label="다음 달">
          <ChevronRight size={16} />
        </button>
      </div>
      <div className="tt-cal-months" role="group" aria-label="월">
        {Array.from({ length: 12 }, (_, m) => {
          const target = { y: view.y, m }
          const off = (first && beforeMonth(target, first)) || (last && beforeMonth(last, target))
          const on = shown.some((s) => s.y === view.y && s.m === m)
          return (
            <button key={m} type="button" className={on ? 'is-on' : ''} disabled={off} onClick={() => jump(target)}>{m + 1}월</button>
          )
        })}
      </div>

      <div className="tt-cal-grid" style={{ gridTemplateColumns: `repeat(${months}, minmax(0, 1fr))` }}>
        {shown.map((mo) => (
          <div key={`${mo.y}-${mo.m}`} className="tt-cal-month">
            <h5 className="num">{mo.y}년 {mo.m + 1}월</h5>
            <div className="tt-cal-week">
              {WEEK.map((w, i) => <span key={w} className={i === 0 ? 'sun' : i === 6 ? 'sat' : ''}>{w}</span>)}
            </div>
            {monthGrid(mo).map((week, wi) => (
              <div key={wi} className="tt-cal-week">
                {week.map((iso, di) => {
                  const state = dayState(iso, { tradingDays, min, max })
                  if (state === 'blank') return <span key={di} />
                  const mark = marks[iso]
                  const cls = [
                    'tt-cal-day', state,
                    iso === value && 'is-on',
                    iso === current && 'is-now',
                    current && iso < current && 'is-past',
                    mark && 'has-mark',
                  ].filter(Boolean).join(' ')
                  return (
                    <button
                      key={di}
                      type="button"
                      className={cls}
                      disabled={state !== 'open'}
                      onClick={() => onPick(iso)}
                      title={mark ?? (state === 'closed' ? '휴장일' : undefined)}
                      aria-pressed={iso === value}
                    >
                      {Number(iso.slice(8))}
                    </button>
                  )
                })}
              </div>
            ))}
          </div>
        ))}
      </div>
      <div className="tt-cal-legend muted small">
        <span><i className="dot open" /> 거래일</span>
        <span><i className="dot closed" /> 휴장·범위 밖</span>
        {Object.keys(marks).length > 0 && <span><i className="dot mark" /> 역사적 순간</span>}
        {current && <span><i className="dot now" /> 오늘(여행 중)</span>}
      </div>
    </div>
  )
}

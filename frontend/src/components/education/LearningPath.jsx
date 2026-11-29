import { useEffect, useRef, useState } from 'react'
import { LESSONS } from './content/index.js'
import { currentUnitIndex, unitState } from './engine.js'

const STEP_ICON = { done: '✓', locked: '🔒' }

// 학습 경로: 단계(유닛)를 한 장씩 가로로 넘긴다 (‹ › 버튼, 단계 번호, 키보드 ←→, 화면 밀기)
export default function LearningPath({ progress, onStart, onGo }) {
  const units = progress.units
  const all = units.flatMap((u) => u.lessons)
  const done = all.filter((l) => l.stars).length
  const [index, setIndex] = useState(() => currentUnitIndex(units))
  const touch = useRef(null)
  const last = units.length - 1
  const go = (i) => setIndex(Math.max(0, Math.min(last, i)))

  useEffect(() => {
    const onKey = (e) => {
      if (['INPUT', 'TEXTAREA', 'SELECT'].includes(e.target.tagName)) return
      if (e.key === 'ArrowLeft') setIndex((i) => Math.max(0, i - 1))
      if (e.key === 'ArrowRight') setIndex((i) => Math.min(last, i + 1))
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [last])

  const onTouchStart = (e) => (touch.current = e.touches[0].clientX)
  const onTouchEnd = (e) => {
    if (touch.current == null) return
    const dx = e.changedTouches[0].clientX - touch.current
    if (Math.abs(dx) > 50) go(index + (dx < 0 ? 1 : -1))
    touch.current = null
  }

  return (
    <div className="path">
      {done === all.length ? (
        <div className="graduate">
          <div className="grad-icon">🎓</div>
          <div>
            <b>교육 과정 수료!</b>
            <p className="muted small">레슨 {all.length}개를 모두 마쳤어요. 이제 실제 화면에서 전략을 검증하고 운영해 보세요.</p>
          </div>
          {onGo && (
            <div className="grad-actions">
              <button className="btn" onClick={() => onGo('timemachine')}>타임머신에서 검증</button>
              <button className="btn btn-primary" onClick={() => onGo('paper')}>모의투자에서 운영</button>
            </div>
          )}
        </div>
      ) : (
        <div className="course-progress">
          <span>교육 과정 진행률</span>
          <div className="lesson-progress"><i style={{ width: `${(done / all.length) * 100}%` }} /></div>
          <b>{done}/{all.length}</b>
        </div>
      )}

      <nav className="unit-steps" aria-label="학습 단계">
        {units.map((u, i) => {
          const st = unitState(u)
          return (
            <button
              key={u.id}
              className={`unit-step ${st} ${i === index ? 'on' : ''}`}
              onClick={() => go(i)}
              aria-current={i === index ? 'step' : undefined}
              title={`${i + 1}단계 ${u.title}`}
            >
              {STEP_ICON[st] ?? i + 1}
            </button>
          )
        })}
      </nav>

      <div className="unit-carousel" aria-roledescription="carousel" onTouchStart={onTouchStart} onTouchEnd={onTouchEnd}>
        <button className="unit-arrow prev" onClick={() => go(index - 1)} disabled={index === 0} aria-label="이전 단계">
          ‹
        </button>
        <div className="unit-viewport">
          <div className="unit-track" style={{ transform: `translateX(-${index * 100}%)` }}>
            {units.map((u, ui) => {
              const unitLocked = !u.lessons[0].unlocked
              return (
                <section
                  key={u.id}
                  className={`unit ${unitLocked ? 'locked' : ''}`}
                  aria-roledescription="slide"
                  aria-label={`${ui + 1} / ${units.length}단계`}
                  aria-hidden={ui !== index}
                >
                  <div className="unit-head">
                    <div>
                      <span className="unit-no">{ui + 1}단계</span>
                      <h3>{u.title}</h3>
                      <p className="muted small">{u.description}</p>
                    </div>
                    <span className="unit-count">{u.completed}/{u.total}</span>
                  </div>
                  <div className="nodes">
                    {u.lessons.map((l, i) => {
                      const ready = l.available && LESSONS[l.id]
                      const state = !ready ? 'soon' : l.stars ? 'done' : l.unlocked ? 'open' : 'locked'
                      return (
                        <button
                          key={l.id}
                          className={`node ${state}`}
                          style={{ marginLeft: `${[0, 40, 70, 40][i % 4]}px` }}
                          disabled={state === 'locked' || state === 'soon' || ui !== index}
                          onClick={() => onStart(l.id)}
                          title={state === 'soon' ? '준비 중' : state === 'locked' ? '이전 레슨을 먼저 완료하세요' : l.title}
                        >
                          <span className="node-circle">
                            {state === 'done' ? '✓' : state === 'locked' ? '🔒' : state === 'soon' ? '…' : '▶'}
                          </span>
                          <span className="node-label">
                            {l.title}
                            {l.stars && <span className="node-stars">{'★'.repeat(l.stars)}{'☆'.repeat(3 - l.stars)}</span>}
                            {state === 'soon' && <span className="muted small"> 준비 중</span>}
                          </span>
                        </button>
                      )
                    })}
                  </div>
                  {unitLocked && ui > 0 && (
                    <p className="unit-lock-note muted small">‘{units[ui - 1].title}’ 단계를 마치면 열려요</p>
                  )}
                </section>
              )
            })}
          </div>
        </div>
        <button className="unit-arrow next" onClick={() => go(index + 1)} disabled={index === last} aria-label="다음 단계">
          ›
        </button>
      </div>

      <div className="unit-pager muted small">
        <span>{index > 0 ? `‹ ${units[index - 1].title}` : ''}</span>
        <b>{index + 1} / {units.length}</b>
        <span>{index < last ? `${units[index + 1].title} ›` : ''}</span>
      </div>
    </div>
  )
}

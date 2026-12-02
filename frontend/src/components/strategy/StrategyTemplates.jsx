import { useState } from 'react'
import { BookOpen, Download, FlaskConical, Layers, ThumbsDown, ThumbsUp } from 'lucide-react'
import { conditionLabel, exitLabel } from '../../format.js'
import { CATEGORIES, LEVELS, LIVE_TEMPLATES, longestPeriod } from './liveTemplates.js'
import './StrategyTemplates.css'

const FILTERS = [{ key: 'all', label: '전체' }, ...Object.entries(CATEGORIES).map(([key, label]) => ({ key, label }))]

function Level({ level }) {
  return (
    <span className="st-level" title={`난이도: ${LEVELS[level]}`}>
      {[1, 2, 3].map((i) => <i key={i} className={i <= level ? 'on' : ''} />)}
      {LEVELS[level]}
    </span>
  )
}

// 자동매매 전략 템플릿: 유명 전략을 골라 설명을 보고, 매수·매도 한 쌍으로 등록하거나 폼에 불러와 고쳐 쓴다
//   account: 'paper' | 'kiwoom' (키움이면 익절·손절 없이 매도 전략으로만 판다)
//   onPair(template): 한 쌍 등록, onLoad(template, side): 폼에 불러오기, busy: 등록 중
export default function StrategyTemplates({ account = 'paper', beginner = false, disabled = false, busy = false, onPair, onLoad }) {
  const [filter, setFilter] = useState('all')
  const [open, setOpen] = useState(null)
  const list = LIVE_TEMPLATES.filter((t) => filter === 'all' || t.category === filter)
  const kiwoom = account === 'kiwoom'

  return (
    <div className="st-box">
      <div className="st-head">
        <b><BookOpen size={14} aria-hidden="true" /> 전략 템플릿</b>
        <span className="muted small">실시간 시세 기준 · 백테스트 전략 라이브러리와 같은 전략</span>
      </div>
      <p className="st-note">
        자동매매는 일봉이 아니라 <b>최근 실시간 시세</b>(몇 초 간격, 최대 300개)로 지표를 계산해요.
        그래서 여기서 '20개 평균'은 20일이 아니라 최근 시세 20개의 평균이에요.
      </p>
      <div className="st-filters" role="tablist">
        {FILTERS.map((f) => (
          <button key={f.key} type="button" role="tab" aria-selected={filter === f.key} className={filter === f.key ? 'is-on' : ''} onClick={() => setFilter(f.key)}>
            {f.label}
          </button>
        ))}
      </div>

      <ul className="st-list">
        {list.map((t) => {
          const on = open === t.id
          const exits = kiwoom ? '' : exitLabel(t.exits)
          return (
            <li key={t.id} className={`st-card${on ? ' is-on' : ''}`}>
              <button
                type="button"
                className="st-card-btn"
                onClick={() => setOpen(on ? null : t.id)}
                aria-expanded={on}
                data-explain={beginner && t.explain ? t.explain : undefined}
              >
                <span className="st-card-top">
                  <span className={`st-cat ${t.category}`}>{CATEGORIES[t.category]}</span>
                  <Level level={t.level} />
                </span>
                <b>{t.name}</b>
                <span className="st-summary">{t.summary}</span>
              </button>

              {on && (
                <div className="st-more">
                  <h4><FlaskConical size={13} aria-hidden="true" /> 이렇게 동작해요</h4>
                  <ol>{t.how.map((line) => <li key={line}>{line}</li>)}</ol>
                  <div className="st-rules">
                    <span><em className="up">매수</em>{t.buy.map(conditionLabel).join('  그리고  ')}</span>
                    <span><em className="down">매도</em>{t.sell.map(conditionLabel).join('  그리고  ')}</span>
                    {exits && <span><em>익절·손절</em>{exits} <small className="muted">(매수 전략에 함께 걸어요)</small></span>}
                  </div>
                  <p className="st-fit"><ThumbsUp size={13} aria-hidden="true" /> <b>잘 맞는 흐름</b> {t.good_for}</p>
                  <p className="st-fit weak"><ThumbsDown size={13} aria-hidden="true" /> <b>약점</b> {t.weak_for}</p>
                  {longestPeriod(t) > 60 && (
                    <p className="muted small">시세가 {longestPeriod(t)}개 넘게 쌓여야 신호가 나기 시작해요 (종목을 연 뒤 몇 분 걸릴 수 있어요)</p>
                  )}
                  {kiwoom && <p className="st-warn">키움 실거래는 익절·손절을 아직 지원하지 않아서 매도 전략이 조건을 만족할 때만 팔아요. 실제 돈이 움직여요.</p>}
                  <div className="st-actions">
                    <button type="button" className="btn btn-primary" onClick={() => onPair(t)} disabled={disabled || busy}>
                      <Layers size={14} aria-hidden="true" /> {busy ? '등록 중...' : '매수·매도 한 쌍으로 등록'}
                    </button>
                    <button type="button" className="btn" onClick={() => onLoad(t, 'buy')}><Download size={13} aria-hidden="true" /> 매수 조건 불러오기</button>
                    <button type="button" className="btn" onClick={() => onLoad(t, 'sell')}><Download size={13} aria-hidden="true" /> 매도 조건 불러오기</button>
                  </div>
                  <p className="muted small">수량·쿨다운은 아래 칸의 값으로 등록돼요. 불러오기를 누르면 아래 칸에서 고친 뒤 등록할 수 있어요.</p>
                </div>
              )}
            </li>
          )
        })}
      </ul>
    </div>
  )
}

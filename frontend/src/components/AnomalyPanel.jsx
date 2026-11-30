import { anomalyLevel, fmtNum, fmtTime } from '../format.js'

export default function AnomalyPanel({ anomalies, onSelect, beginner = false, subtitle = '룰 + LOF 모델 점수제 · 40점 주의 · 60점 경고 · 80점 위험' }) {
  return (
    <section className="card" data-explain={beginner ? 'anomaly' : undefined}>
      <div className="card-head">
        <h2>AI 이상거래 탐지</h2>
        <span className="muted" data-explain={beginner ? 'lof' : undefined}>{subtitle}</span>
      </div>
      {anomalies.length === 0 ? (
        <p className="empty">감지된 이상 징후가 없어요 (신호 점수 합계가 40점을 넘을 때만 알려요)</p>
      ) : (
        <div className="scroll anomaly-list">
          {anomalies.map((a, i) => {
            const lv = anomalyLevel(a.level)
            return (
            <div key={`${a.tick_time}-${a.symbol}-${i}`} className={`anomaly ${lv.key}`} onClick={() => onSelect(a.symbol)}>
              <div className="anomaly-head">
                <span className={`level ${lv.key}`}>{lv.label}{a.escalated ? ' ↑' : ''}</span>
                {a.score != null && <span className="anomaly-score num">{a.score}점</span>}
                <b>{a.name}</b>
                <span className="num">{fmtNum(a.price)}</span>
                <span className="muted num right">{fmtTime(a.timestamp)}</span>
              </div>
              <ul>
                {a.reasons.map((r, j) => (
                  <li key={j}>
                    <span className={`method ${r.method}`}>{r.method === 'model' ? 'AI' : '룰'}</span> {r.message}
                    {r.points != null && <span className="muted num"> +{r.points}</span>}
                  </li>
                ))}
              </ul>
            </div>
            )
          })}
        </div>
      )}
    </section>
  )
}

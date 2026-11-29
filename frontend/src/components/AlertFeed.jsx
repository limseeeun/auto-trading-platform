import { BellRing, CircleDollarSign, TriangleAlert } from 'lucide-react'
import { anomalyLevel, fmtTime } from '../format.js'

export default function AlertFeed({ alerts, beginner = false }) {
  return (
    <section className="card" data-explain={beginner ? 'alerts' : undefined}>
      <div className="card-head">
        <h2>실시간 알림</h2>
        <span className="muted">주문 · 이상거래</span>
      </div>
      {alerts.length === 0 ? (
        <p className="empty">새 알림을 기다리는 중...</p>
      ) : (
        <div className="scroll feed">
          {alerts.map((a, i) => (
            <div key={i} className={`feed-item ${a.type} ${a.type === 'anomaly' ? anomalyLevel(a.level).key : ''}`}>
              <span className="feed-icon">
                {a.type === 'order' ? <CircleDollarSign size={16} aria-hidden /> : a.type === 'price_alert' ? <BellRing size={16} aria-hidden /> : <TriangleAlert size={16} aria-hidden />}
              </span>
              <span className="feed-msg">{a.message}</span>
              <span className="muted num">{fmtTime(a.timestamp)}</span>
            </div>
          ))}
        </div>
      )}
    </section>
  )
}

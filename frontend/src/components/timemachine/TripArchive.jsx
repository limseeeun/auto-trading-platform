import { useState } from 'react'
import { Archive, Eye, Play, Trash2 } from 'lucide-react'
import { fmtPct, pctClass } from '../../format.js'
import ConfirmDialog from '../common/ConfirmDialog.jsx'
import { moneyOf, tripCounts } from './travel.js'

// 여행 기록장: 나갔던 여행은 이어 하고, 끝낸 여행은 결과를 다시 본다
export default function TripArchive({ trips, market = 'domestic', busyId, onResume, onResult, onDelete }) {
  const [removing, setRemoving] = useState(null)
  const [error, setError] = useState(null)
  const money = moneyOf(market)
  const counts = tripCounts(trips)

  const confirmDelete = async () => {
    try {
      await onDelete(removing.id)
      setRemoving(null)
      setError(null)
    } catch (e) {
      setError(e.message)
    }
  }

  return (
    <section className="tt-archive" aria-label="여행 기록장">
      <div className="tt-archive-head">
        <h4><Archive size={14} aria-hidden="true" /> 여행 기록장</h4>
        {trips?.length > 0 && <span className="muted small">진행 중 {counts.active} · 끝낸 여행 {counts.finished}</span>}
      </div>
      {trips == null ? (
        <p className="muted small">기록을 불러오는 중...</p>
      ) : trips.length === 0 ? (
        <p className="tt-archive-empty muted small">아직 다녀온 여행이 없어요. 위에서 날짜를 골라 첫 여행을 떠나 보세요.</p>
      ) : (
        <ul className="tt-trips">
          {trips.map((t) => {
            const active = t.status === 'active'
            return (
              <li key={t.id} className={`tt-trip${active ? ' is-active' : ''}`}>
                <div className="tt-trip-top">
                  <span className={`tt-badge${active ? ' live' : ''}`}>{active ? '진행 중' : '끝낸 여행'}</span>
                  <span className="muted small num">D+{t.days_passed}</span>
                </div>
                <b className="num tt-trip-dates">{t.start_date.replaceAll('-', '.')} → {t.current_date.replaceAll('-', '.')}</b>
                <div className="tt-trip-money">
                  <span className={`num tt-trip-ret ${pctClass(t.return_pct)}`}>{fmtPct(t.return_pct)}</span>
                  <span className="muted small num">{money(t.equity)}</span>
                </div>
                <span className="muted small tt-trip-names">
                  {t.trades ? `${t.names.join(', ')}${t.symbols > t.names.length ? ` 외 ${t.symbols - t.names.length}` : ''} · ${t.trades}건` : '매매 없음'}
                </span>
                <div className="tt-trip-actions">
                  {active ? (
                    <button type="button" className="btn btn-primary" onClick={() => onResume(t.id)} disabled={busyId === t.id}>
                      <Play size={13} aria-hidden="true" /> {busyId === t.id ? '불러오는 중...' : '이어 하기'}
                    </button>
                  ) : (
                    <button type="button" className="btn" onClick={() => onResult(t.id)} disabled={busyId === t.id}>
                      <Eye size={13} aria-hidden="true" /> {busyId === t.id ? '불러오는 중...' : '결과 보기'}
                    </button>
                  )}
                  <button type="button" className="icon-btn tt-trip-del" onClick={() => setRemoving(t)} aria-label="기록 지우기" title="기록 지우기">
                    <Trash2 size={14} />
                  </button>
                </div>
              </li>
            )
          })}
        </ul>
      )}

      <ConfirmDialog
        open={Boolean(removing)}
        title="여행 기록을 지울까요?"
        tone="danger"
        confirmLabel="지우기"
        error={error}
        onConfirm={confirmDelete}
        onCancel={() => (setRemoving(null), setError(null))}
      >
        {removing && (
          <p>
            {removing.start_date} 출발 여행({fmtPct(removing.return_pct)}, 매매 {removing.trades}건)의 기록과 복기가 모두 사라지고 되돌릴 수 없어요.
          </p>
        )}
      </ConfirmDialog>
    </section>
  )
}

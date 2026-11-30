import { useEffect, useState } from 'react'
import { Gauge, Hourglass, Pencil, Power, ShieldAlert } from 'lucide-react'
import { api } from '../../api.js'
import { fmtNum, fmtPct, fmtTime, fmtWon, pctClass } from '../../format.js'
import { usePolling } from '../../hooks.js'
import ConfirmDialog from '../common/ConfirmDialog.jsx'
import ModifyOrderModal from '../common/ModifyOrderModal.jsx'
import RiskNotice from '../common/RiskNotice.jsx'
import { useKillSwitch } from '../common/killSwitch.js'
import { allConsented, emptyConsent, liveConfirmLabel, liveNoticeVariant } from '../common/riskConsent.js'
import { apiErrorText } from '../common/orderErrors.js'
import {
  ENV_LABEL, RISK_DEFAULTS, RISK_RANGE, canCancel, canModify, dailyOrderProgress, errText, lossRatio, modifiedToMap,
  orderStatusView, riskSettingsProblem,
} from './logic.js'
import './RealTradingSafety.css'

// 설정 응답 → 입력칸 값 (위험 제한 2칸이 없는 예전 서버면 기본값)
const toForm = (s) => ({
  env: s.env,
  max_order_amount: s.max_order_amount,
  daily_loss_limit: s.daily_loss_limit,
  max_position_pct: s.max_position_pct ?? RISK_DEFAULTS.max_position_pct,
  max_daily_orders: s.max_daily_orders ?? RISK_DEFAULTS.max_daily_orders,
})

// 오늘 주문 수 진행 막대 ("오늘 주문 7 / 20회", 80% 이상이면 경고 색)
export function DailyOrdersMeter({ settings, className = '' }) {
  const p = dailyOrderProgress(settings)
  if (!p) return null
  return (
    <div className={`rt-orders-meter ${p.warn ? 'warn' : ''} ${className}`}>
      <div className="rt-orders-head">
        <span><Gauge size={14} aria-hidden="true" /> 오늘 주문</span>
        <span className="num"><b>{fmtNum(p.count)}</b> / {fmtNum(p.max)}회</span>
      </div>
      <div className="rt-orders-bar" role="progressbar" aria-valuemin={0} aria-valuemax={p.max} aria-valuenow={p.count} aria-label="오늘 주문 횟수">
        <i style={{ width: `${p.ratio * 100}%` }} />
      </div>
      {p.warn && (
        <small className="rt-orders-note">
          {p.count >= p.max ? '오늘 주문 횟수를 다 썼어요. 더 내는 주문은 막혀요' : '오늘 주문 횟수 한도에 가까워요'}
        </small>
      )}
    </div>
  )
}

// 서버·한도 설정, 확인 문구로 활성화, 실거래 끄기
export function SettingsCard({ settings, onChange }) {
  const [form, setForm] = useState(null)
  const [confirm, setConfirm] = useState('')
  const [msg, setMsg] = useState(null)
  // 활성화 직전 위험 고지 창: null(닫힘) | { consent, busy, error }
  const [notice, setNotice] = useState(null)
  const killSwitch = useKillSwitch()

  // 설정을 주기적으로 다시 받아도 입력 중인 값이 지워지지 않게, 저장된 값이 바뀔 때만 입력칸을 맞춘다
  const saved = settings ? JSON.stringify(toForm(settings)) : null
  useEffect(() => {
    if (saved) setForm(JSON.parse(saved))
  }, [saved])

  if (!settings || !form) return <section className="card"><p className="empty">설정 불러오는 중...</p></section>

  const base = toForm(settings)
  const dirty = form.env !== base.env || Number(form.max_order_amount) !== base.max_order_amount ||
    Number(form.daily_loss_limit) !== base.daily_loss_limit ||
    Number(form.max_position_pct) !== base.max_position_pct || Number(form.max_daily_orders) !== base.max_daily_orders
  const problem = dirty ? riskSettingsProblem(form) : null
  const run = async (fn, okText) => {
    try {
      onChange(await fn())
      setMsg({ ok: true, text: okText })
      setConfirm('')
    } catch (e) {
      if (e.code === 'KILL_SWITCH_ACTIVE') killSwitch.refresh()
      setMsg({ ok: false, text: apiErrorText(e) })
    }
  }
  const save = () =>
    run(() => api.kwSaveSettings({
      ...form,
      max_order_amount: Number(form.max_order_amount),
      daily_loss_limit: Number(form.daily_loss_limit),
      max_position_pct: Number(form.max_position_pct),
      max_daily_orders: Number(form.max_daily_orders),
    }), settings.enabled ? '저장했어요. 설정이 바뀌어 실거래가 꺼졌으니 다시 활성화하세요' : '저장했어요')
  // 확인 문구까지 맞으면 바로 켜지 않고 위험 고지 창을 먼저 띄운다
  const noticeVariant = liveNoticeVariant(settings.env)
  const openNotice = () => setNotice({ consent: emptyConsent(noticeVariant), busy: false, error: null })
  const activate = async () => {
    setNotice((n) => ({ ...n, busy: true, error: null }))
    try {
      onChange(await api.kwActivate(confirm))
      setNotice(null)
      setMsg({ ok: true, text: '실거래를 켰어요' })
      setConfirm('')
    } catch (e) {
      if (e.code === 'KILL_SWITCH_ACTIVE') killSwitch.refresh()
      // 에러는 창 안에 보여 주고 창은 닫지 않는다 (ConfirmDialog 규칙)
      setNotice((n) => n && { ...n, busy: false, error: apiErrorText(e) })
    }
  }
  const [pMin, pMax] = RISK_RANGE.max_position_pct
  const [dMin, dMax] = RISK_RANGE.max_daily_orders

  return (
    <section className={`card rt-settings ${settings.enabled ? 'on' : ''}`}>
      <div className="card-head">
        <h2>실거래 설정</h2>
        <span className={`rt-pill ${settings.enabled ? (settings.env === 'real' ? 'real' : 'on') : ''}`}>
          {settings.enabled ? '주문 가능' : '꺼짐'}
        </span>
      </div>

      <div className="seg rt-env">
        {['mock', 'real'].map((env) => (
          <button key={env} type="button" className={form.env === env ? 'on' : ''} onClick={() => setForm({ ...form, env })}>
            {ENV_LABEL[env]}
          </button>
        ))}
      </div>
      {form.env === 'real' && <p className="notice rt-warn">실전 서버는 실제 돈으로 거래돼요. 손실이 날 수 있어요</p>}

      <div className="form-grid rt-limits">
        <label>
          1회 주문 한도(원)
          <input type="number" min="10000" step="10000" value={form.max_order_amount}
            onChange={(e) => setForm({ ...form, max_order_amount: e.target.value })} />
        </label>
        <label>
          하루 손실 한도(원)
          <input type="number" min="10000" step="10000" value={form.daily_loss_limit}
            onChange={(e) => setForm({ ...form, daily_loss_limit: e.target.value })} />
        </label>
        <label title="한 종목이 추정 자산에서 차지할 수 있는 최대 비중이에요. 매수한 뒤의 비중으로 계산해요">
          한 종목 최대 비중(%)
          <input type="number" min={pMin} max={pMax} step="1" value={form.max_position_pct}
            aria-invalid={problem?.startsWith('종목 비중') || undefined}
            onChange={(e) => setForm({ ...form, max_position_pct: e.target.value })} />
        </label>
        <label title="직접 주문과 자동매매 주문을 합친 횟수예요. 막히거나 거부된 주문과 정정은 세지 않아요">
          하루 최대 주문 횟수(회)
          <input type="number" min={dMin} max={dMax} step="1" value={form.max_daily_orders}
            aria-invalid={problem?.startsWith('하루 주문') || undefined}
            onChange={(e) => setForm({ ...form, max_daily_orders: e.target.value })} />
        </label>
      </div>
      <p className="muted small">
        하루 손실이 한도에 닿으면 주문을 막고 실거래를 자동으로 꺼요. 종목 비중은 {pMin}~{pMax}%, 주문 횟수는 {dMin}~{dMax}회로 정할 수 있어요
      </p>
      {settings.enabled && <p className="notice rt-warn">값을 바꾸면 실거래가 자동으로 꺼지고 다시 활성화해야 해요</p>}
      {problem && <p className="msg-err rt-form-problem">{problem}</p>}
      <button className="btn" disabled={!dirty || !!problem} onClick={save}>설정 저장</button>
      <DailyOrdersMeter settings={settings} />

      <div className="rt-activate">
        {settings.enabled ? (
          <>
            <p className="small">
              {ENV_LABEL[settings.env]}로 주문할 수 있어요 {settings.activated_at && <span className="muted">({fmtTime(settings.activated_at)} 활성화)</span>}
            </p>
            <button className="btn rt-stop" onClick={() => run(api.kwDeactivate, '실거래를 껐어요')} title="실거래 주문만 꺼요. 자동매매까지 모두 멈추려면 화면 위 긴급 정지를 쓰세요">
              <Power size={16} aria-hidden="true" />
              실거래 끄기
            </button>
          </>
        ) : (
          <>
            {settings.disabled_reason && <p className="msg-err">꺼진 이유: {settings.disabled_reason}</p>}
            {killSwitch.active && (
              <p className="msg-err">긴급 정지 중이라 실거래를 켤 수 없어요. 화면 위 띠에서 긴급 정지를 먼저 해제하세요</p>
            )}
            <p className="small">
              켜려면 아래 문구를 그대로 입력하세요: <b>{settings.confirm_text}</b>
            </p>
            <div className="rt-confirm">
              <input value={confirm} onChange={(e) => setConfirm(e.target.value)} placeholder={settings.confirm_text} />
              <button className="btn btn-primary" disabled={dirty || killSwitch.active || confirm.trim() !== settings.confirm_text}
                onClick={openNotice}>
                활성화
              </button>
            </div>
            {dirty && <p className="muted small">설정을 먼저 저장하세요</p>}
          </>
        )}
      </div>
      {msg && <p className={msg.ok ? 'msg-ok' : 'msg-err'}>{msg.text}</p>}

      <ConfirmDialog
        open={!!notice}
        title={settings.env === 'real' ? '실거래 시작 전 확인' : '모의 실거래 시작 전 확인'}
        tone={settings.env === 'real' ? 'real' : 'mock'}
        confirmLabel={liveConfirmLabel(settings.env)}
        confirmDisabled={!notice || !allConsented(notice.consent, noticeVariant) || killSwitch.active}
        busy={notice?.busy}
        error={notice?.error || (killSwitch.active ? '긴급 정지 중이라 실거래를 켤 수 없어요' : null)}
        onConfirm={activate}
        onCancel={() => setNotice(null)}
      >
        {notice && (
          <RiskNotice variant={noticeVariant} value={notice.consent}
            onChange={(consent) => setNotice((n) => ({ ...n, consent }))} />
        )}
      </ConfirmDialog>
    </section>
  )
}

// 키움 계좌 요약·예수금·오늘 손실·보유 종목
export function AccountCard({ settings }) {
  const { data, error } = usePolling(api.kwAccount, 10000, [settings?.env])
  const ratio = lossRatio(data?.today, settings?.daily_loss_limit)

  return (
    <section className="card">
      <div className="card-head">
        <h2>내 키움 계좌</h2>
        {data && <span className="muted small">{ENV_LABEL[data.env]}</span>}
      </div>
      {error && !data ? (
        <p className="empty">{errText({ message: error })}</p>
      ) : !data ? (
        <p className="empty">계좌 불러오는 중...</p>
      ) : (
        <>
          <div className="rt-stats">
            <Stat label="추정 자산" value={fmtWon(data.summary.estimated_assets)} />
            <Stat label="주문 가능 금액" value={fmtWon(data.cash.orderable)} />
            <Stat label="평가 손익" value={fmtWon(data.summary.total_profit)} cls={pctClass(data.summary.total_profit)} />
            <Stat label="수익률" value={fmtPct(data.summary.total_profit_rate)} cls={pctClass(data.summary.total_profit_rate)} />
          </div>
          <div className="rt-loss">
            <div className="rt-loss-head">
              <span>오늘 손실</span>
              <span className="num">
                {fmtWon(data.today.loss)} / {fmtWon(settings?.daily_loss_limit)}
              </span>
            </div>
            <div className="rt-bar">
              <i style={{ width: `${ratio * 100}%` }} className={ratio >= 0.8 ? 'danger' : ''} />
            </div>
          </div>
          {data.holdings.length === 0 ? (
            <p className="empty small">보유 종목이 없어요</p>
          ) : (
            <div className="scroll">
              <table className="table">
                <thead>
                  <tr>
                    <th>종목</th>
                    <th className="r">수량</th>
                    <th className="r">평균가</th>
                    <th className="r">현재가</th>
                    <th className="r">손익</th>
                  </tr>
                </thead>
                <tbody>
                  {data.holdings.map((h) => (
                    <tr key={h.symbol}>
                      <td>{h.name} <span className="muted small">{h.symbol}</span></td>
                      <td className="r num">{fmtNum(h.quantity)}</td>
                      <td className="r num">{fmtNum(h.avg_price)}</td>
                      <td className="r num">{fmtNum(h.price)}</td>
                      <td className={`r num ${pctClass(h.profit)}`}>
                        {fmtNum(h.profit)} <small>({fmtPct(h.profit_rate)})</small>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}
    </section>
  )
}

const Stat = ({ label, value, cls = '' }) => (
  <div className="ind-card">
    <span>{label}</span>
    <b className={cls}>{value}</b>
  </div>
)

const STATUS_ICON = { BLOCKED: ShieldAlert, UNKNOWN: Hourglass }

// 주문 상태 배지 + 사유 (BLOCKED 사유, MODIFIED "→ #88로 정정", UNKNOWN 확인 중 안내)
export function OrderStatusCell({ order, modifiedTo }) {
  const v = orderStatusView(order, modifiedTo)
  const Icon = STATUS_ICON[order.status]
  return (
    <div className="rt-status-cell">
      <span className={`rt-status ${v.cls}`}>
        {Icon && <Icon size={12} aria-hidden="true" />}
        {v.label}
      </span>
      {v.note && <small className={`rt-status-note ${v.cls}`}>{v.note}</small>}
    </div>
  )
}

// 키움 주문 내역 (자동매매·직접 주문, 체결 동기화 포함)
//   env: 'mock' | 'real' (정정 창의 띠), names: 종목 코드 → 이름, onChanged: 취소·정정 뒤 부모 화면도 새로고침
export function KiwoomOrders({ refreshKey, env = 'mock', names = {}, onChanged }) {
  const [tick, setTick] = useState(0) // 취소·정정 후 바로 새로고침
  const { data, error } = usePolling(() => api.kwOrders(30), 10000, [refreshKey, tick])
  const [msg, setMsg] = useState(null)
  const [editing, setEditing] = useState(null) // 정정 창에 띄운 주문
  const orders = data ?? []
  const modifiedTo = modifiedToMap(orders)
  const reload = () => (setTick((t) => t + 1), onChanged?.())

  const cancel = async (o) => {
    if (!window.confirm(`${o.symbol} ${o.quantity}주 주문을 취소할까요?`)) return
    try {
      await api.kwCancel(o.id)
      setMsg({ ok: true, text: '취소를 요청했어요' })
      reload()
    } catch (e) {
      setMsg({ ok: false, text: apiErrorText(e) })
    }
  }

  const modify = async (id, body, key) => {
    const o = await api.kwModifyOrder(id, body, key)
    setMsg({ ok: true, text: `정정 주문을 보냈어요: #${id} → #${o.id} (${fmtNum(o.price)}원 ${fmtNum(o.quantity)}주)` })
    reload()
  }

  return (
    <section className="card">
      <div className="card-head">
        <h2>키움 주문 내역</h2>
        <span className="muted small">10초마다 체결 확인</span>
      </div>
      {msg && <p className={msg.ok ? 'msg-ok' : 'msg-err'}>{msg.text}</p>}
      {error && !data ? (
        <p className="empty">{errText({ message: error })}</p>
      ) : orders.length === 0 ? (
        <p className="empty">아직 주문이 없어요</p>
      ) : (
        <div className="scroll">
          <table className="table rt-orders-table">
            <thead>
              <tr>
                <th>시간</th>
                <th>종목</th>
                <th>구분</th>
                <th className="r">수량</th>
                <th className="r">가격</th>
                <th>상태</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {orders.map((o) => (
                <tr key={o.id} title={o.message} className={orderStatusView(o, modifiedTo).rowCls}>
                  <td className="muted num">{fmtTime(o.created_at)}<br /><small>#{o.id}</small></td>
                  <td>
                    {names[o.symbol] ?? o.name ?? o.symbol} {o.strategy_name && <span className="tag">{o.strategy_name}</span>}
                  </td>
                  <td className={o.side === 'buy' ? 'up' : 'down'}>{o.side === 'buy' ? '매수' : '매도'}</td>
                  <td className="r num">
                    {o.filled_qty > 0 && o.filled_qty < o.quantity ? `${o.filled_qty}/` : ''}
                    {o.quantity}
                  </td>
                  <td className="r num">
                    {fmtNum(o.filled_price ?? o.price)}
                    {o.order_type === 'market' && !o.filled_price && <small className="muted"> 시장가</small>}
                  </td>
                  <td><OrderStatusCell order={o} modifiedTo={modifiedTo} /></td>
                  <td className="rt-row-actions">
                    {canModify(o) && (
                      <button className="btn btn-ghost" onClick={() => setEditing(o)}>
                        <Pencil size={12} aria-hidden="true" />정정
                      </button>
                    )}
                    {canCancel(o) && <button className="btn btn-ghost" onClick={() => cancel(o)}>취소</button>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {editing && (
        <ModifyOrderModal
          order={{
            id: editing.id, symbol: editing.symbol, name: names[editing.symbol] ?? editing.name, side: editing.side,
            price: editing.price, remaining: editing.quantity - (editing.filled_qty ?? 0),
          }}
          env={env}
          loadBook={api.kwOrderbook}
          onSubmit={modify}
          onStale={reload}
          onClose={() => setEditing(null)}
        />
      )}
    </section>
  )
}


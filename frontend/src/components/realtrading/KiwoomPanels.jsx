import { useState } from 'react'
import { Gauge, Hourglass, Pencil, Power, ShieldAlert } from 'lucide-react'
import { api } from '../../api.js'
import { fmtNum, fmtPct, fmtTime, fmtWon, pctClass } from '../../format.js'
import { usePolling } from '../../hooks.js'
import ModifyOrderModal from '../common/ModifyOrderModal.jsx'
import { useKillSwitch } from '../common/killSwitch.js'
import { apiErrorText } from '../common/orderErrors.js'
import { ActivationForm, EnvPicker, RiskLimitsFields, useLiveActivation, useSettingsForm } from './KiwoomSettingsParts.jsx'
import { ENV_LABEL, canCancel, canModify, dailyOrderProgress, errText, lossRatio, modifiedToMap, orderStatusView } from './logic.js'
import './RealTradingSafety.css'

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
//   입력·저장·활성화 부품은 KiwoomSettingsParts.jsx (키움 연결 가이드와 같이 씀)
export function SettingsCard({ settings, onChange }) {
  const [msg, setMsg] = useState(null)
  const killSwitch = useKillSwitch()
  const act = useLiveActivation(settings, onChange, setMsg)
  const { form, setForm, dirty, problem, save } = useSettingsForm(settings, (s) => (onChange(s), act.setConfirm('')), setMsg)

  if (!settings || !form) return <section className="card"><p className="empty">설정 불러오는 중...</p></section>

  const deactivate = async () => {
    try {
      onChange(await api.kwDeactivate())
      setMsg({ ok: true, text: '실거래를 껐어요' })
      act.setConfirm('')
    } catch (e) {
      if (e.code === 'KILL_SWITCH_ACTIVE') killSwitch.refresh()
      setMsg({ ok: false, text: apiErrorText(e) })
    }
  }

  return (
    <section className={`card rt-settings ${settings.enabled ? 'on' : ''}`}>
      <div className="card-head">
        <h2>실거래 설정</h2>
        <span className={`rt-pill ${settings.enabled ? (settings.env === 'real' ? 'real' : 'on') : ''}`}>
          {settings.enabled ? '주문 가능' : '꺼짐'}
        </span>
      </div>

      <EnvPicker form={form} setForm={setForm} />
      <RiskLimitsFields form={form} setForm={setForm} problem={problem} />
      {settings.enabled && <p className="notice rt-warn">값을 바꾸면 실거래가 자동으로 꺼지고 다시 활성화해야 해요</p>}
      <button className="btn" disabled={!dirty || !!problem} onClick={save}>설정 저장</button>
      <DailyOrdersMeter settings={settings} />

      <div className="rt-activate">
        {settings.enabled ? (
          <>
            <p className="small">
              {ENV_LABEL[settings.env]}로 주문할 수 있어요 {settings.activated_at && <span className="muted">({fmtTime(settings.activated_at)} 활성화)</span>}
            </p>
            <button className="btn rt-stop" onClick={deactivate} title="실거래 주문만 꺼요. 자동매매까지 모두 멈추려면 화면 위 긴급 정지를 쓰세요">
              <Power size={16} aria-hidden="true" />
              실거래 끄기
            </button>
          </>
        ) : (
          <>
            {settings.disabled_reason && <p className="msg-err">꺼진 이유: {settings.disabled_reason}</p>}
            <ActivationForm settings={settings} act={act} disabled={dirty}>
              {dirty && <p className="muted small">설정을 먼저 저장하세요</p>}
            </ActivationForm>
          </>
        )}
      </div>
      {msg && <p className={msg.ok ? 'msg-ok' : 'msg-err'}>{msg.text}</p>}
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


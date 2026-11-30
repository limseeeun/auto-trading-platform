// 실거래 설정 카드(SettingsCard)와 키움 연결 가이드(KiwoomGuide)가 같이 쓰는 부품
//   useSettingsForm: 서버·한도 입력값, 검사, 저장 (kwSaveSettings)
//   EnvPicker / RiskLimitsFields: 서버 선택, 위험 제한 4칸 입력
//   useLiveActivation + ActivationForm: 확인 문구 → 위험 고지 창 → 활성화 (kwActivate, 긴급 정지 처리)
import { useEffect, useState } from 'react'
import { api } from '../../api.js'
import ConfirmDialog from '../common/ConfirmDialog.jsx'
import RiskNotice from '../common/RiskNotice.jsx'
import { useKillSwitch } from '../common/killSwitch.js'
import { apiErrorText } from '../common/orderErrors.js'
import { allConsented, emptyConsent, liveConfirmLabel, liveNoticeVariant } from '../common/riskConsent.js'
import { ENV_LABEL, RISK_RANGE, riskSettingsProblem, settingsDirty, settingsToForm, toSettingsBody } from './logic.js'

// 설정 입력값. onMessage({ ok, text })로 저장 결과를 알린다
export function useSettingsForm(settings, onChange, onMessage) {
  const [form, setForm] = useState(null)
  const killSwitch = useKillSwitch()

  // 설정을 주기적으로 다시 받아도 입력 중인 값이 지워지지 않게, 저장된 값이 바뀔 때만 입력칸을 맞춘다
  const saved = settings ? JSON.stringify(settingsToForm(settings)) : null
  useEffect(() => {
    if (saved) setForm(JSON.parse(saved))
  }, [saved])

  const dirty = settingsDirty(form, settings)
  const problem = dirty ? riskSettingsProblem(form) : null
  const save = async () => {
    try {
      onChange(await api.kwSaveSettings(toSettingsBody(form)))
      onMessage?.({ ok: true, text: settings.enabled ? '저장했어요. 설정이 바뀌어 실거래가 꺼졌으니 다시 활성화하세요' : '저장했어요' })
    } catch (e) {
      if (e.code === 'KILL_SWITCH_ACTIVE') killSwitch.refresh()
      onMessage?.({ ok: false, text: apiErrorText(e) })
    }
  }
  return { form, setForm, dirty, problem, save }
}

// 모의투자 서버 / 실전 서버 선택 (+ 실전 경고, 켜진 상태에서 바꾸면 꺼진다는 안내)
export function EnvPicker({ form, setForm, enabled }) {
  return (
    <>
      <div className="seg rt-env" role="group" aria-label="키움 서버">
        {['mock', 'real'].map((env) => (
          <button key={env} type="button" className={form.env === env ? 'on' : ''} aria-pressed={form.env === env}
            onClick={() => setForm({ ...form, env })}>
            {ENV_LABEL[env]}
          </button>
        ))}
      </div>
      {form.env === 'real' && <p className="notice rt-warn">실전 서버는 실제 돈으로 거래돼요. 손실이 날 수 있어요</p>}
      {enabled && <p className="notice rt-warn">값을 바꾸면 실거래가 자동으로 꺼지고 다시 활성화해야 해요</p>}
    </>
  )
}

// 위험 제한 4칸 (1회 주문 한도, 하루 손실 한도, 한 종목 최대 비중, 하루 최대 주문 횟수)
export function RiskLimitsFields({ form, setForm, problem }) {
  const [pMin, pMax] = RISK_RANGE.max_position_pct
  const [dMin, dMax] = RISK_RANGE.max_daily_orders
  const set = (k) => (e) => setForm({ ...form, [k]: e.target.value })
  return (
    <>
      <div className="form-grid rt-limits">
        <label>
          1회 주문 한도(원)
          <input type="number" min="10000" step="10000" value={form.max_order_amount} onChange={set('max_order_amount')} />
        </label>
        <label>
          하루 손실 한도(원)
          <input type="number" min="10000" step="10000" value={form.daily_loss_limit} onChange={set('daily_loss_limit')} />
        </label>
        <label title="한 종목이 추정 자산에서 차지할 수 있는 최대 비중이에요. 매수한 뒤의 비중으로 계산해요">
          한 종목 최대 비중(%)
          <input type="number" min={pMin} max={pMax} step="1" value={form.max_position_pct}
            aria-invalid={problem?.startsWith('종목 비중') || undefined} onChange={set('max_position_pct')} />
        </label>
        <label title="직접 주문과 자동매매 주문을 합친 횟수예요. 막히거나 거부된 주문과 정정은 세지 않아요">
          하루 최대 주문 횟수(회)
          <input type="number" min={dMin} max={dMax} step="1" value={form.max_daily_orders}
            aria-invalid={problem?.startsWith('하루 주문') || undefined} onChange={set('max_daily_orders')} />
        </label>
      </div>
      <p className="muted small">
        하루 손실이 한도에 닿으면 주문을 막고 실거래를 자동으로 꺼요. 종목 비중은 {pMin}~{pMax}%, 주문 횟수는 {dMin}~{dMax}회로 정할 수 있어요
      </p>
      {problem && <p className="msg-err rt-form-problem">{problem}</p>}
    </>
  )
}

// 활성화 흐름 상태: 확인 문구 → 위험 고지 창 → kwActivate
export function useLiveActivation(settings, onChange, onMessage) {
  const [confirm, setConfirm] = useState('')
  // 활성화 직전 위험 고지 창: null(닫힘) | { consent, busy, error }
  const [notice, setNotice] = useState(null)
  const killSwitch = useKillSwitch()
  const variant = liveNoticeVariant(settings?.env)

  const openNotice = () => setNotice({ consent: emptyConsent(variant), busy: false, error: null })
  const activate = async () => {
    setNotice((n) => ({ ...n, busy: true, error: null }))
    try {
      onChange(await api.kwActivate(confirm))
      setNotice(null)
      setConfirm('')
      onMessage?.({ ok: true, text: '실거래를 켰어요' })
    } catch (e) {
      if (e.code === 'KILL_SWITCH_ACTIVE') killSwitch.refresh()
      // 에러는 창 안에 보여 주고 창은 닫지 않는다 (ConfirmDialog 규칙)
      setNotice((n) => n && { ...n, busy: false, error: apiErrorText(e) })
    }
  }
  return {
    confirm, setConfirm, notice, setNotice, variant, openNotice, activate, killSwitch,
    confirmOk: !!settings && confirm.trim() === settings.confirm_text,
  }
}

// 확인 문구 입력 + 활성화 버튼 + 위험 고지 창
//   lockReason: 활성화를 막는 이유(문장). 있으면 버튼을 잠그고 빨간 글씨로 보여 준다
//   disabled: 이유 문장 없이 버튼만 잠글 때 (설정 저장 전 등, 안내는 children으로)
//   긴급 정지 중이면 lockReason과 상관없이 잠근다 (KillSwitchContext). lockReason이 없을 때만 긴급 정지 안내를 직접 보여 준다
export function ActivationForm({ settings, act, lockReason = null, disabled = false, children }) {
  const { killSwitch, notice, setNotice, variant } = act
  const locked = !!lockReason || disabled || killSwitch.active
  return (
    <>
      {killSwitch.active && !lockReason && (
        <p className="msg-err">긴급 정지 중이라 실거래를 켤 수 없어요. 화면 위 띠에서 긴급 정지를 먼저 해제하세요</p>
      )}
      {lockReason && <p className="msg-err">{lockReason}</p>}
      <p className="small">
        켜려면 아래 문구를 그대로 입력하세요: <b>{settings.confirm_text}</b>
      </p>
      <div className="rt-confirm">
        <input value={act.confirm} onChange={(e) => act.setConfirm(e.target.value)} placeholder={settings.confirm_text}
          aria-label="확인 문구" />
        <button type="button" className="btn btn-primary" disabled={locked || !act.confirmOk} onClick={act.openNotice}>
          활성화
        </button>
      </div>
      {children}

      <ConfirmDialog
        open={!!notice}
        title={settings.env === 'real' ? '실거래 시작 전 확인' : '모의 실거래 시작 전 확인'}
        tone={settings.env === 'real' ? 'real' : 'mock'}
        confirmLabel={liveConfirmLabel(settings.env)}
        confirmDisabled={!notice || !allConsented(notice.consent, variant) || killSwitch.active}
        busy={notice?.busy}
        error={notice?.error || (killSwitch.active ? '긴급 정지 중이라 실거래를 켤 수 없어요' : null)}
        onConfirm={act.activate}
        onCancel={() => setNotice(null)}
      >
        {notice && (
          <RiskNotice variant={variant} value={notice.consent} onChange={(consent) => setNotice((n) => ({ ...n, consent }))} />
        )}
      </ConfirmDialog>
    </>
  )
}

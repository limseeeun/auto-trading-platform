// 실거래 설정 카드(SettingsCard)와 키움 연결 가이드(KiwoomGuide)가 같이 쓰는 부품
//   useSettingsForm: 서버·한도 입력값, 검사, 저장 (kwSaveSettings)
//   EnvPicker / RiskLimitsFields: 서버 선택, 위험 제한 4칸 입력
//   useLiveActivation + ActivationForm: 확인 문구 → 위험 고지 창 → 활성화 (kwActivate, 긴급 정지 처리)
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { api } from '../../api.js'
import ConfirmDialog from '../common/ConfirmDialog.jsx'
import RiskNotice from '../common/RiskNotice.jsx'
import { useKillSwitch } from '../common/killSwitch.js'
import { apiErrorText } from '../common/orderErrors.js'
import { allConsented, emptyConsent, liveConfirmLabel, liveNoticeVariant } from '../common/riskConsent.js'
import { ENV_LABEL, RISK_RANGE, riskSettingsProblem, settingsDirty, settingsToForm, toSettingsBody } from './logic.js'
import { digitsOnly, koreanWon, reformatWithCaret, withCommas } from './numberInput.js'
import './RiskLimitsFields.css'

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

// 금액 입력칸: 화면에는 '1,000,000', 폼 값은 쉼표 없는 숫자 문자열. 쉼표가 생기거나 사라져도 커서는 같은 숫자 뒤에 둔다
function AmountInput({ value, onChange, ...rest }) {
  const ref = useRef(null)
  const caret = useRef(null) // 다음 렌더 뒤에 놓을 커서 위치
  useLayoutEffect(() => {
    if (caret.current == null || document.activeElement !== ref.current) return
    ref.current.setSelectionRange(caret.current, caret.current)
    caret.current = null
  })
  const change = (e) => {
    const next = reformatWithCaret(e.target.value, e.target.selectionStart)
    caret.current = next.caret
    onChange(next.digits)
  }
  // 쉼표 바로 뒤에서 지우기 → 쉼표가 아니라 앞 숫자를 지운다 (Delete 키는 반대 방향)
  const keyDown = (e) => {
    const el = e.currentTarget
    if (el.selectionStart !== el.selectionEnd) return
    const at = el.selectionStart
    if (e.key === 'Backspace' && el.value[at - 1] === ',') el.setSelectionRange(at - 1, at - 1)
    if (e.key === 'Delete' && el.value[at] === ',') el.setSelectionRange(at + 1, at + 1)
  }
  return (
    <input {...rest} ref={ref} type="text" inputMode="numeric" autoComplete="off"
      value={withCommas(value)} onChange={change} onKeyDown={keyDown} />
  )
}

// 위험 제한 한 칸: 한 줄 라벨 + 입력칸(안쪽 오른쪽에 단위) + 아래 보조 문구
function LimitField({ label, title, unit, hint, children }) {
  return (
    <label className="rt-limit" title={title}>
      <span className="rt-limit-label">{label}</span>
      <span className="rt-limit-input">
        {children}
        <span className="rt-limit-unit" aria-hidden>{unit}</span>
      </span>
      <span className="rt-limit-hint">{hint}</span>
    </label>
  )
}

// 위험 제한 4칸 (1회 주문 한도, 하루 손실 한도, 한 종목 최대 비중, 하루 최대 주문 횟수)
//   폼 값은 숫자(서버 값) 또는 쉼표 없는 숫자 문자열 → 기존 검사·dirty 판정·저장은 그대로
export function RiskLimitsFields({ form, setForm, problem }) {
  const [pMin, pMax] = RISK_RANGE.max_position_pct
  const [dMin, dMax] = RISK_RANGE.max_daily_orders
  const setValue = (k) => (v) => setForm({ ...form, [k]: v })
  const setInt = (k) => (e) => setForm({ ...form, [k]: digitsOnly(e.target.value) }) // 정수만
  return (
    <>
      <div className="rt-limits">
        <div className="rt-limits-grid">
          <LimitField label="1회 주문 한도" title="주문 한 번에 쓸 수 있는 최대 금액이에요" unit="원" hint={koreanWon(form.max_order_amount)}>
            <AmountInput value={form.max_order_amount} onChange={setValue('max_order_amount')} aria-label="1회 주문 한도(원)" />
          </LimitField>
          <LimitField label="하루 손실 한도" title="오늘 손실이 이 금액에 닿으면 주문을 막고 실거래를 꺼요" unit="원" hint={koreanWon(form.daily_loss_limit)}>
            <AmountInput value={form.daily_loss_limit} onChange={setValue('daily_loss_limit')} aria-label="하루 손실 한도(원)" />
          </LimitField>
          <LimitField label="종목당 최대 비중" title="한 종목이 추정 자산에서 차지할 수 있는 최대 비중이에요. 매수한 뒤의 비중으로 계산해요" unit="%" hint={`${pMin}~${pMax}%`}>
            <input type="text" inputMode="numeric" autoComplete="off" value={form.max_position_pct ?? ''}
              aria-label="한 종목 최대 비중(%)" aria-invalid={problem?.startsWith('종목 비중') || undefined} onChange={setInt('max_position_pct')} />
          </LimitField>
          <LimitField label="하루 주문 횟수" title="직접 주문과 자동매매 주문을 합친 횟수예요. 막히거나 거부된 주문과 정정은 세지 않아요" unit="회" hint={`${dMin}~${dMax}회`}>
            <input type="text" inputMode="numeric" autoComplete="off" value={form.max_daily_orders ?? ''}
              aria-label="하루 최대 주문 횟수(회)" aria-invalid={problem?.startsWith('하루 주문') || undefined} onChange={setInt('max_daily_orders')} />
          </LimitField>
        </div>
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

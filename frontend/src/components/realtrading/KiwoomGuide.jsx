// 키움 연결 8단계 가이드 (실거래 화면 위쪽)
//   제목 줄 전체가 접기·펼치기 토글. 사용자가 고른 선택은 저장(kiwoomGuide.v1), 고른 적 없으면 실거래 꺼짐 → 펼침, 켜짐 → 접힘
//   접힌 상태엔 요약 한 줄 ("n / 8 완료 · 다음: N단계 …" 또는 "키움 연결 완료 · 서버 · 키")
//   단계 문구는 kiwoomGuideSteps.js, 완료 판정은 kiwoomGuide.js(순수 함수)
//   서버·한도 저장과 활성화는 실거래 설정 카드와 같은 부품(KiwoomSettingsParts.jsx)을 쓴다
import { useEffect, useId, useState } from 'react'
import {
  Check, ChevronDown, ChevronLeft, ChevronRight, ChevronUp, CircleCheck, Compass, ExternalLink, KeyRound, LoaderCircle, Lock,
  TriangleAlert, Wallet,
} from 'lucide-react'
import { api } from '../../api.js'
import { fmtNum, fmtWon } from '../../format.js'
import { useKillSwitch } from '../common/killSwitch.js'
import ConfirmDialog from '../common/ConfirmDialog.jsx'
import { KEY_NOTICE } from '../common/privacyNotice.js'
import { apiErrorText } from '../common/orderErrors.js'
import { ActivationForm, EnvPicker, RiskLimitsFields, useLiveActivation, useSettingsForm } from './KiwoomSettingsParts.jsx'
import {
  activationLock, balanceOk, clampStep, collapsedSummary, connectHints, doneCount, firstOpenStep, guideCollapsed, limitsSnapshot,
  limitsValid, loadGuideStore, saveGuideStore, serverKey, stepDone, stepLock, stepStatus,
} from './kiwoomGuide.js'
import { GUIDE_STEPS } from './kiwoomGuideSteps.js'
import { ENV_LABEL, KEY_LABEL } from './logic.js'
import './KiwoomGuide.css'

const STATUS_SUFFIX = { done: ' (완료)', locked: ' (앞 단계를 먼저 끝내야 완료)', todo: '' }
const LOCK_NOTE_STEPS = ['server', 'connect', 'limits']

// 사생활 보호 모드 등에서 localStorage 접근 자체가 예외를 던질 수 있다
const guideStorage = () => {
  try {
    return window.localStorage
  } catch {
    return null
  }
}

//   settings: GET /trading/kiwoom/settings 응답, account: 화면이 받아 둔 계좌 응답(없으면 null)
//   onChange(settings): 저장·활성화 뒤 새 설정
export default function KiwoomGuide({ settings, account, onChange }) {
  // 1~3단계 체크, 5단계에서 확인한 서버, 7단계에서 확인한 한도, 접기 선택 (localStorage 'kiwoomGuide.v1')
  const [store, setStore] = useState(() => loadGuideStore(guideStorage()))
  const checks = store.checks
  const [check, setCheck] = useState(null) // 6단계 잔고 조회 { busy } | { ok, env, data } | { ok: false, env, error }
  const [step, setStep] = useState(null)
  const [msg, setMsg] = useState(null)
  const bodyId = useId()
  const killSwitch = useKillSwitch()
  const formApi = useSettingsForm(settings, onChange, setMsg)
  const act = useLiveActivation(settings, onChange, setMsg)

  const balance = balanceOk({ check: check?.busy ? null : check, account, env: settings?.env })
  // met: 단계별 조건만 본 값, status: 순차 완료 상태(done·locked·todo) — 화면 표시는 status로
  const met = stepDone({ checks, settings, balance, confirmedServer: store.server, confirmedLimits: store.limits })
  const status = stepStatus(met)

  // 설정을 처음 받으면 아직 안 끝난 첫 단계를 펼친다
  const ready = !!settings
  useEffect(() => {
    if (ready) setStep((s) => (s === null ? firstOpenStep(met) : s))
    // met은 처음 한 번만 본다 (이후엔 사용자가 고른 단계를 유지)
  }, [ready])

  if (!settings) return null

  const go = (i) => {
    setStep(clampStep(i))
    setMsg(null)
  }
  // 저장 값 { checks, server, limits, collapsed } 일부를 바꾸고 localStorage에도 쓴다
  const updateStore = (patch) => {
    const next = { ...store, ...patch }
    setStore(next)
    saveGuideStore(guideStorage(), next)
  }
  const toggleCheck = (id, value) => {
    const next = { ...checks, [id]: value }
    if (!value) delete next[id]
    updateStore({ checks: next })
  }

  // 접기·펼치기: 사용자가 고른 적 있으면 그 선택(저장 값 collapsed), 없으면 실거래 켜짐 → 접힘, 꺼짐 → 펼침
  const collapsed = guideCollapsed(store.collapsed, settings)
  const toggleCollapsed = () => updateStore({ collapsed: !collapsed })
  const summary = collapsedSummary(settings, met)

  const current = clampStep(step ?? 0)
  const def = GUIDE_STEPS[current]
  const total = GUIDE_STEPS.length
  const currentDone = status[def.id] === 'done'
  // 앞 단계가 안 끝났으면 내용은 보여 주되 동작 버튼은 잠근다
  const lock = stepLock(current, met)
  const Chevron = collapsed ? ChevronDown : ChevronUp

  return (
    <section className={`card kg-card ${collapsed ? 'collapsed' : ''}`} aria-labelledby={`${bodyId}-title`}>
      {/* 제목 줄 전체가 토글 버튼 (Enter·Space로도 동작) */}
      <h2 className="kg-head" id={`${bodyId}-title`}>
        <button type="button" className="kg-toggle" aria-expanded={!collapsed} aria-controls={bodyId} onClick={toggleCollapsed}>
          <Compass size={16} className="kg-head-icon" aria-hidden="true" />
          <span className="kg-head-title">키움 연결 가이드</span>
          {collapsed ? (
            <span className={`kg-head-summary ${summary.connected ? 'connected' : ''}`}>
              {summary.connected && <CircleCheck size={14} aria-hidden="true" />}
              {summary.text}
            </span>
          ) : (
            <span className="kg-head-summary num">{doneCount(met)} / {total} 완료</span>
          )}
          <span className="kg-toggle-btn">
            {collapsed ? '펼치기' : '접기'}
            <Chevron size={16} aria-hidden="true" />
          </span>
        </button>
      </h2>

      <div id={bodyId} className="kg-content" hidden={collapsed}>
      {!collapsed && (<>
      <ol className="kg-progress">
        {GUIDE_STEPS.map((s, i) => {
          const st = status[s.id]
          return (
            <li key={s.id}>
              <button
                type="button"
                className={`kg-step-btn ${i === current ? 'current' : ''} ${st}`}
                aria-current={i === current ? 'step' : undefined}
                aria-label={`${i + 1}단계 ${s.short}${STATUS_SUFFIX[st]}`}
                onClick={() => go(i)}
              >
                <span className="kg-dot" aria-hidden="true">
                  {st === 'done' ? <Check size={13} strokeWidth={3} /> : st === 'locked' ? <Lock size={12} strokeWidth={2.5} /> : i + 1}
                </span>
                <span className="kg-step-name">{s.short}</span>
              </button>
            </li>
          )
        })}
      </ol>

      <div className="kg-body">
        <p className="kg-kicker">
          {current + 1}단계 · {def.short}
          {currentDone && <span className="kg-done-tag"><Check size={12} aria-hidden="true" />완료</span>}
          {lock && <span className="kg-lock-tag"><Lock size={12} aria-hidden="true" />미리 보기</span>}
        </p>
        <h3 className="kg-title">{def.title}</h3>
        {def.body?.map((t) => <p key={t} className="kg-text">{t}</p>)}
        {def.tips && (
          <ul className="kg-tips">
            {def.tips.map((t) => <li key={t}>{t}</li>)}
          </ul>
        )}
        {def.warning && (
          <p className="kg-warning" role="note">
            <TriangleAlert size={16} aria-hidden="true" />
            {def.warning}
          </p>
        )}
        {def.link && (
          <a className="btn kg-link" href={def.link.href} target="_blank" rel="noopener noreferrer">
            {def.link.label}
            <ExternalLink size={14} aria-hidden="true" />
          </a>
        )}
        {def.manual && (
          <label className={`kg-check ${checks[def.id] ? 'on' : ''}`}>
            <input type="checkbox" checked={!!checks[def.id]} onChange={(e) => toggleCheck(def.id, e.target.checked)} />
            {def.checkLabel}
          </label>
        )}

        {/* 동작 버튼이 있는 단계(5~7)의 잠금 안내. 8단계는 활성화 칸 안에서 같은 문장을 보여 준다 */}
        {lock && LOCK_NOTE_STEPS.includes(def.id) && (
          <p className="kg-lock-note" role="note">
            <Lock size={14} aria-hidden="true" />
            {lock}
          </p>
        )}

        {def.id === 'key' && <KeyStep key={settings.env} settings={settings} onChange={onChange} />}
        {def.id === 'server' && (
          <ServerStep settings={settings} formApi={formApi} confirmed={met.server} locked={!!lock}
            onConfirm={() => updateStore({ server: settings.env })} />
        )}
        {def.id === 'connect' && (
          <ConnectStep settings={settings} check={check} setCheck={setCheck} account={account} balance={balance} locked={!!lock} />
        )}
        {def.id === 'limits' && (
          <LimitsStep settings={settings} formApi={formApi} confirmed={met.limits} locked={!!lock}
            onConfirm={() => updateStore({ limits: limitsSnapshot(settings) })} />
        )}
        {def.id === 'activate' && (
          <ActivateStep settings={settings} act={act} dirty={formApi.dirty}
            lockReason={activationLock({ done: met, killSwitchActive: killSwitch.active })} />
        )}
        {msg && <p className={msg.ok ? 'msg-ok' : 'msg-err'}>{msg.text}</p>}
      </div>

      <div className="kg-nav">
        <button type="button" className="btn" disabled={current === 0} onClick={() => go(current - 1)}>
          <ChevronLeft size={16} aria-hidden="true" />
          이전
        </button>
        <span className="muted small num">{current + 1} / {total}</span>
        {/* 지금 단계가 안 끝났으면 넘어가는 건 '미리 보기'라서 보조 버튼으로 */}
        <button type="button" className={currentDone ? 'btn btn-primary' : 'btn'} disabled={current === total - 1}
          onClick={() => go(current + 1)}>
          {currentDone ? '다음' : '건너뛰고 미리 보기'}
          <ChevronRight size={16} aria-hidden="true" />
        </button>
      </div>
      </>)}
      </div>
    </section>
  )
}

// 4단계: 키 등록 상태 + (미등록이면) 입력칸
//   저장하면 입력값을 바로 비운다. 에러 문장은 서버가 준 문장만 보여 준다 (입력값을 섞지 않는다)
function KeyStep({ settings, onChange }) {
  // 입력값은 이 컴포넌트 상태에만 둔다. localStorage·콘솔·에러 메시지에 절대 넣지 않는다 (단계를 벗어나면 사라짐)
  const [appKey, setAppKey] = useState('')
  const [appSecret, setAppSecret] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(null)
  const [askDelete, setAskDelete] = useState(false)
  const key = serverKey(settings)
  const env = settings.env

  const save = async () => {
    const [k, sec] = [appKey.trim(), appSecret.trim()]
    setAppKey('')
    setAppSecret('')
    setBusy(true)
    setError(null)
    try {
      onChange(await api.kwSaveKey(env, k, sec))
    } catch (e) {
      setError(apiErrorText(e))
    } finally {
      setBusy(false)
    }
  }

  const remove = async () => {
    setBusy(true)
    setError(null)
    try {
      onChange(await api.kwDeleteKey(env))
      setAskDelete(false)
    } catch (e) {
      setError(apiErrorText(e)) // 창 안에 보여 주고 창은 닫지 않는다
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="kg-panel">
      <ul className="kg-keys">
        {['mock', 'real'].map((e) => {
          const k = settings.keys?.[e]
          return (
            <li key={e} className={e === env ? 'selected' : ''}>
              <KeyRound size={14} aria-hidden="true" />
              <span>{KEY_LABEL[e]}{e === env && <small className="muted"> (지금 서버)</small>}</span>
              {k?.registered ? (
                <span className="kg-key-ok">
                  <span className="num">{String(k.key_id ?? '').slice(0, 6)}</span>
                  <Check size={14} aria-hidden="true" />
                  등록됨
                </span>
              ) : (
                <span className="muted">미등록</span>
              )}
            </li>
          )
        })}
      </ul>

      {key.registered ? (
        <div className="kg-actions">
          <p className="msg-ok kg-inline">
            <CircleCheck size={14} aria-hidden="true" />
            {ENV_LABEL[env]}에 쓸 키가 등록돼 있어요
          </p>
          <button type="button" className="btn" disabled={busy} onClick={() => (setError(null), setAskDelete(true))}>키 삭제</button>
          <ConfirmDialog open={askDelete} title={`${KEY_LABEL[env]} 키 삭제`} tone="danger" confirmLabel="삭제"
            busy={busy} error={error} onConfirm={remove} onCancel={() => setAskDelete(false)}>
            <p>등록한 키를 지울까요? 실거래가 켜져 있으면 꺼지고, 다시 쓰려면 키를 새로 등록해야 해요</p>
          </ConfirmDialog>
        </div>
      ) : (
        <form onSubmit={(e) => (e.preventDefault(), save())}>
          <div className="form-grid kg-key-form">
            <label>
              App Key
              <input type="password" autoComplete="off" spellCheck={false} value={appKey}
                onChange={(e) => setAppKey(e.target.value)} />
            </label>
            <label>
              App Secret
              <input type="password" autoComplete="off" spellCheck={false} value={appSecret}
                onChange={(e) => setAppSecret(e.target.value)} />
            </label>
          </div>
          <button type="submit" className="btn" disabled={busy || !appKey.trim() || !appSecret.trim()}>
            {busy && <LoaderCircle size={14} className="kg-spin" aria-hidden="true" />}
            키 저장
          </button>
          {error && <p className="msg-err">{error}</p>}
          <ul className="muted small kg-key-notice">
            {KEY_NOTICE.map((t, i) => (
              <li key={t}>{i === 1 && <Lock size={12} aria-hidden="true" />}{t}</li>
            ))}
          </ul>
        </form>
      )}
    </div>
  )
}

// 5단계: 서버 선택 (기존 설정 저장 kwSaveSettings) + '이 서버로 할게요'로 확인
//   서버 기본값이 항상 있으므로, 사용자가 저장된 서버를 직접 확인해야 완료 (서버를 바꾸면 다시 미완료)
//   locked: 앞 단계가 안 끝나 버튼을 잠근다 (안내 문장은 부모가 보여 줌)
function ServerStep({ settings, formApi, confirmed, locked, onConfirm }) {
  const { form, setForm, dirty, problem, save } = formApi
  if (!form) return <p className="empty">설정 불러오는 중...</p>
  const envChanged = form.env !== settings.env
  return (
    <div className="kg-panel">
      <p className="small">지금 저장된 서버: <b>{ENV_LABEL[settings.env]}</b></p>
      <EnvPicker form={form} setForm={setForm} enabled={settings.enabled} />
      {problem && <p className="msg-err">{problem} (7단계 한도 값)</p>}
      <div className="kg-actions">
        <button type="button" className="btn" disabled={locked || !dirty || !!problem} onClick={save}>서버 저장</button>
        <button type="button" className="btn btn-primary" disabled={locked || confirmed || envChanged} onClick={onConfirm}>
          <Check size={16} aria-hidden="true" />
          이 서버로 할게요
        </button>
      </div>
      {envChanged ? (
        <p className="muted small">바꾼 서버를 먼저 저장한 뒤 '이 서버로 할게요'를 눌러 주세요</p>
      ) : confirmed ? (
        <p className="msg-ok kg-inline">
          <CircleCheck size={14} aria-hidden="true" />
          {ENV_LABEL[settings.env]}로 진행해요
        </p>
      ) : null}
    </div>
  )
}

// 6단계: 잔고 불러오기로 연결 확인
function ConnectStep({ settings, check, setCheck, account, balance, locked }) {
  const env = settings.env
  const run = async () => {
    setCheck({ busy: true, env })
    try {
      setCheck({ ok: true, env, data: await api.kwAccount() })
    } catch (e) {
      setCheck({ ok: false, env, error: apiErrorText(e) })
    }
  }
  // 버튼 결과가 지금 서버 것이면 그걸, 아니면 화면이 받아 둔 계좌를 보여 준다
  const failed = check && !check.busy && check.env === env && !check.ok
  const data = check?.ok && check.env === env ? check.data : !failed && account?.env === env ? account : null

  return (
    <div className="kg-panel">
      <button type="button" className="btn btn-primary kg-save" onClick={run} disabled={locked || !!check?.busy}>
        {check?.busy ? <LoaderCircle size={16} className="kg-spin" aria-hidden="true" /> : <Wallet size={16} aria-hidden="true" />}
        {check?.busy ? '불러오는 중...' : '잔고 불러오기'}
      </button>
      {balance && data && (
        <div className="kg-result ok" role="status">
          <p className="kg-inline"><CircleCheck size={16} aria-hidden="true" /><b>연결 성공</b> · {ENV_LABEL[data.env] ?? ENV_LABEL[env]}</p>
          <dl className="kg-stats">
            <div><dt>예수금</dt><dd className="num">{fmtWon(data.cash?.deposit)}</dd></div>
            <div><dt>주문 가능 금액</dt><dd className="num">{fmtWon(data.cash?.orderable)}</dd></div>
            <div><dt>추정 자산</dt><dd className="num">{fmtWon(data.summary?.estimated_assets)}</dd></div>
            <div><dt>보유 종목</dt><dd className="num">{fmtNum(data.holdings?.length ?? 0)}종목</dd></div>
          </dl>
        </div>
      )}
      {failed && (
        <div className="kg-result bad" role="alert">
          <p className="kg-inline"><TriangleAlert size={16} aria-hidden="true" /><b>연결하지 못했어요</b></p>
          <p className="small">{check.error}</p>
          <ul className="kg-tips">
            {connectHints(check.error, settings).map((h) => <li key={h}>{h}</li>)}
          </ul>
        </div>
      )}
    </div>
  )
}

// 7단계: 위험 제한 4칸 (실거래 설정 카드와 같은 입력·검증·저장) + '이 한도로 할게요'로 확인
//   백엔드 기본값이 항상 있으므로, 사용자가 저장된 한도를 직접 확인해야 완료 (한도를 바꿔 저장하면 다시 미완료)
function LimitsStep({ settings, formApi, confirmed, locked, onConfirm }) {
  const { form, setForm, dirty, problem, save } = formApi
  if (!form) return <p className="empty">설정 불러오는 중...</p>
  const valid = limitsValid(settings)
  return (
    <div className="kg-panel">
      <RiskLimitsFields form={form} setForm={setForm} problem={problem} />
      <div className="kg-actions">
        <button type="button" className="btn" disabled={locked || !dirty || !!problem} onClick={save}>한도 저장</button>
        <button type="button" className="btn btn-primary" disabled={locked || confirmed || dirty || !valid} onClick={onConfirm}>
          <Check size={16} aria-hidden="true" />
          이 한도로 할게요
        </button>
      </div>
      {dirty ? (
        <p className="muted small">바꾼 한도를 먼저 저장한 뒤 '이 한도로 할게요'를 눌러 주세요</p>
      ) : !valid ? (
        <p className="msg-err">저장된 한도 값이 올바르지 않아요. 고쳐서 저장해 주세요</p>
      ) : confirmed ? (
        <p className="msg-ok kg-inline">
          <CircleCheck size={14} aria-hidden="true" />
          이 한도로 진행해요
        </p>
      ) : null}
    </div>
  )
}

// 8단계: 위험 고지 + 확인 문구 + 활성화 (실거래 설정 카드와 같은 흐름)
function ActivateStep({ settings, act, dirty, lockReason }) {
  if (settings.enabled) {
    return (
      <p className="msg-ok kg-inline">
        <CircleCheck size={14} aria-hidden="true" />
        {ENV_LABEL[settings.env]}로 실거래가 켜져 있어요
      </p>
    )
  }
  return (
    <div className="kg-panel">
      {settings.disabled_reason && <p className="msg-err">꺼진 이유: {settings.disabled_reason}</p>}
      <ActivationForm settings={settings} act={act} lockReason={lockReason} disabled={dirty}>
        {dirty && <p className="muted small">5·7단계에서 바꾼 값을 먼저 저장하세요</p>}
      </ActivationForm>
    </div>
  )
}

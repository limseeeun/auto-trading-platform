import { useEffect, useRef, useState } from 'react'
import { ChartSpline, Check, RotateCcw, Settings2 } from 'lucide-react'
import {
  DEFAULT_INDICATORS, DEFAULT_PARAMS, INDICATORS, PARAM_FIELDS, indicatorName, paramError, sameParams,
} from './indicators.js'

const GROUPS = [...new Set(INDICATORS.map((x) => x.group))]

// 지표 하나의 설정 칸 (트레이딩뷰의 '설정'처럼 기간·배수·기준선). 바르게 넣은 값은 바로 차트에 반영
function ParamEditor({ id, params, onChange, onReset }) {
  const [draft, setDraft] = useState(params[id])
  const [errors, setErrors] = useState({})
  // 입력 중인 값(예: '2.')을 덮어쓰지 않도록, 다른 지표를 열거나 기본값으로 되돌릴 때만 다시 채운다
  useEffect(() => setDraft(params[id]), [id]) // eslint-disable-line react-hooks/exhaustive-deps

  const edit = (key, raw) => {
    setDraft((d) => ({ ...d, [key]: raw }))
    const err = paramError(id, key, raw, params)
    setErrors((e) => ({ ...e, [key]: err }))
    if (!err) onChange(id, { [key]: Number(raw) })
  }
  const isDefault = sameParams(params[id], DEFAULT_PARAMS[id])
  const firstError = Object.values(errors).find(Boolean)

  return (
    <div className="ci-params" onClick={(e) => e.stopPropagation()}>
      <div className="ci-params-grid">
        {PARAM_FIELDS[id].map((f) => (
          <label key={f.key} className={errors[f.key] ? 'has-error' : ''}>
            <span>{f.label}</span>
            <input
              type="number"
              min={f.min}
              max={f.max}
              step={f.step}
              value={draft[f.key]}
              onChange={(e) => edit(f.key, e.target.value)}
              aria-invalid={Boolean(errors[f.key])}
            />
          </label>
        ))}
      </div>
      {firstError && <p className="ci-params-err">{firstError}</p>}
      <button type="button" className="btn btn-ghost" onClick={() => (setErrors({}), setDraft(DEFAULT_PARAMS[id]), onReset(id))} disabled={isDefault}>
        <RotateCcw size={12} aria-hidden="true" /> 기본값({indicatorName(id, DEFAULT_PARAMS)})
      </button>
    </div>
  )
}

// 보조지표 고르기: 버튼을 누르면 묶음별 목록이 펼쳐진다 (바깥을 누르거나 Esc로 닫힘)
//   항목의 톱니바퀴 → 그 지표의 설정값(기간·배수·기준선)을 바꾼다
export default function IndicatorPicker({ ids, onToggle, onReset, params, onParams, onResetParams }) {
  const [open, setOpen] = useState(false)
  const [editing, setEditing] = useState(null)
  const box = useRef(null)

  useEffect(() => {
    if (!open) return undefined
    const onDown = (e) => box.current && !box.current.contains(e.target) && setOpen(false)
    const onKey = (e) => e.key === 'Escape' && setOpen(false)
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [open])

  return (
    <div className="ci-picker" ref={box} onClick={(e) => e.stopPropagation()}>
      <button type="button" className={`ci-tool${open ? ' is-on' : ''}`} onClick={() => setOpen((o) => !o)} aria-expanded={open} title="보조지표">
        <ChartSpline size={14} aria-hidden="true" /> 지표 <b className="num">{ids.length}</b>
      </button>
      {open && (
        <div className="ci-menu" role="dialog" aria-label="보조지표 고르기">
          {GROUPS.map((g) => (
            <div key={g} className="ci-group">
              <span className="ci-group-title">{g}</span>
              {INDICATORS.filter((x) => x.group === g).map((x) => {
                const on = ids.includes(x.id)
                const hasParams = Boolean(PARAM_FIELDS[x.id])
                const changed = hasParams && !sameParams(params[x.id], DEFAULT_PARAMS[x.id])
                return (
                  <div key={x.id} className={`ci-row${editing === x.id ? ' is-editing' : ''}`}>
                    <div className="ci-row-main">
                      <button type="button" className={`ci-item${on ? ' is-on' : ''}`} onClick={() => onToggle(x.id)} aria-pressed={on}>
                        <span className="ci-check">{on && <Check size={12} aria-hidden="true" />}</span>
                        <i className="ci-swatch" style={{ background: x.color }} />
                        <span className="ci-item-text">
                          <b>{hasParams ? indicatorName(x.id, params) : x.label}{changed && <em className="ci-changed">변경</em>}</b>
                          <small>{x.help}</small>
                        </span>
                      </button>
                      {hasParams && (
                        <button
                          type="button"
                          className={`ci-gear${editing === x.id ? ' is-on' : ''}`}
                          onClick={() => setEditing((cur) => (cur === x.id ? null : x.id))}
                          aria-expanded={editing === x.id}
                          aria-label={`${x.label} 설정`}
                          title="설정"
                        >
                          <Settings2 size={14} />
                        </button>
                      )}
                    </div>
                    {editing === x.id && (
                      <ParamEditor id={x.id} params={params} onChange={onParams} onReset={onResetParams} />
                    )}
                  </div>
                )
              })}
            </div>
          ))}
          <div className="ci-menu-foot">
            <span className="muted">켠 지표와 설정값은 이 브라우저에 기억돼요</span>
            <button type="button" className="btn btn-ghost" onClick={() => onReset(DEFAULT_INDICATORS)}>지표 기본값</button>
          </div>
        </div>
      )}
    </div>
  )
}

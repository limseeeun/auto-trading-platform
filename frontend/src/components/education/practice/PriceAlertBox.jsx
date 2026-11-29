import { useCallback, useEffect, useState } from 'react'
import { api } from '../../../api.js'
import { fmtNum } from '../../../format.js'

export default function PriceAlertBox({ symbol, name, price }) {
  const [direction, setDirection] = useState('below')
  const [target, setTarget] = useState('')
  const [items, setItems] = useState([])
  const [message, setMessage] = useState('')

  const load = useCallback(() => api.priceAlerts(symbol).then(setItems).catch(() => setItems([])), [symbol])
  useEffect(() => {
    setTarget('')
    setMessage('')
    load()
  }, [symbol, load])

  const create = async () => {
    const value = Number(target)
    if (!value) return setMessage('목표 가격을 입력해 주세요')
    try {
      await api.createPriceAlert({ symbol, name, direction, target_price: value })
      setMessage('가격 알림을 설정했어요')
      load()
    } catch (e) {
      setMessage(e.message.replace(/^"|"$/g, ''))
    }
  }

  const remove = async (id) => {
    await api.deletePriceAlert(id)
    load()
  }

  return (
    <div className="price-alert-box">
      <div className="fundamentals-head">
        <b>🔔 가격 알림</b>
        <small className="muted">전략과 별개로 목표가만 알려드려요</small>
      </div>
      <div className="price-alert-form">
        <select value={direction} onChange={(e) => setDirection(e.target.value)} aria-label="가격 조건">
          <option value="below">이하로 내려가면</option>
          <option value="above">이상으로 올라가면</option>
        </select>
        <input type="number" min="1" step="100" value={target} placeholder={price ? String(Math.round(price)) : ''} onChange={(e) => setTarget(e.target.value)} aria-label="목표 가격" />
        <span>원</span>
        <button className="btn" onClick={create}>알림 설정</button>
      </div>
      {message && <p className="muted price-alert-message">{message}</p>}
      {items.length > 0 && (
        <div className="price-alert-list">
          {items.map((item) => (
            <span key={item.id}>
              {fmtNum(item.target_price)}원 {item.direction === 'above' ? '이상' : '이하'}
              <button onClick={() => remove(item.id)} aria-label={`${fmtNum(item.target_price)}원 알림 삭제`}>×</button>
            </span>
          ))}
        </div>
      )}
    </div>
  )
}

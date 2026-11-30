import { WifiOff } from 'lucide-react'
import { api } from '../../api.js'
import { usePolling } from '../../hooks.js'
import { PRICE_FEED_POLL_MS, priceFeedDelayed } from './priceFeed.js'
import './KillSwitch.css'

// 시세 장애 띠: GET /health/deps를 30초마다 보고 Kafka·Redis 장애나 오래된 시세면 상단에 표시
export default function PriceFeedBanner() {
  const { data } = usePolling(api.health, PRICE_FEED_POLL_MS)
  if (!priceFeedDelayed(data)) return null
  const age = data?.price_feed?.last_tick_age_sec
  return (
    <div className="feed-band" role="status">
      <WifiOff size={16} aria-hidden="true" />
      <b>실시간 시세가 지연되고 있어요</b>
      <span>
        화면 가격과 자동매매가 늦게 반영될 수 있어요
        {Number.isFinite(age) && age >= 60 ? ` · 마지막 시세 ${Math.floor(age / 60)}분 전` : ''}
      </span>
    </div>
  )
}

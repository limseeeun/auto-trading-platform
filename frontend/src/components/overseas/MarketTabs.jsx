import { Earth, MapPin } from 'lucide-react'

export default function MarketTabs({ market, onChange }) {
  return (
    <div className="market-tabs" aria-label="투자 시장 선택">
      <button className={market === 'domestic' ? 'on' : ''} onClick={() => onChange('domestic')}>
        <MapPin size={15} /> 국내주식
      </button>
      <button className={market === 'overseas' ? 'on' : ''} onClick={() => onChange('overseas')}>
        <Earth size={15} /> 해외주식
      </button>
    </div>
  )
}

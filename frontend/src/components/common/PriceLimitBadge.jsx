import { ArrowDownToLine, ArrowUpToLine } from 'lucide-react'
import './badges.css'

// 현재가가 상한가·하한가에 닿았을 때 종목명 옆에 붙는 배지. hit: 'upper' | 'lower' | null
export default function PriceLimitBadge({ hit }) {
  if (hit !== 'upper' && hit !== 'lower') return null
  const Icon = hit === 'upper' ? ArrowUpToLine : ArrowDownToLine
  return (
    <span className={`limit-badge ${hit}`} title={hit === 'upper' ? '오늘 오를 수 있는 최고 가격에 닿았어요' : '오늘 내릴 수 있는 최저 가격에 닿았어요'}>
      <Icon size={12} aria-hidden="true" />
      {hit === 'upper' ? '상한가' : '하한가'}
    </span>
  )
}

import { Banknote, FlaskConical, Wallet } from 'lucide-react'
import './badges.css'

const ENVS = {
  paper: { icon: Wallet, label: '가상계좌', title: '연습용 가상 돈으로 주문해요' },
  mock: { icon: FlaskConical, label: '키움 모의투자', title: '키움 모의투자 서버로 주문해요 (실제 돈 아님)' },
  real: { icon: Banknote, label: '키움 실전', title: '키움 실전 서버로 주문해요 (실제 돈)' },
}

// 주문이 어디로 나가는지 표시하는 작은 배지
//   mode: 'paper'(가상계좌) | 'mock'(키움 모의서버) | 'real'(키움 실전)
export default function EnvBadge({ mode = 'paper', className = '' }) {
  const env = ENVS[mode] ?? ENVS.paper
  const Icon = env.icon
  return (
    <span className={`env-badge env-${mode in ENVS ? mode : 'paper'} ${className}`} title={env.title}>
      <Icon size={12} aria-hidden="true" />
      {env.label}
    </span>
  )
}

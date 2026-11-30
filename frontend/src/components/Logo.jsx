// 서비스 로고: 캔들 3개 (상승 빨강 · 하락 파랑 · 상승 빨강). 색은 테마 변수를 따른다.
export default function Logo({ size = 28 }) {
  return (
    <svg width={size} height={size * 0.75} viewBox="0 0 96 72" aria-hidden className="logo-mark">
      <g strokeWidth="5" strokeLinecap="round">
        <line x1="16" y1="18" x2="16" y2="66" stroke="var(--up)" />
        <line x1="48" y1="8" x2="48" y2="54" stroke="var(--down)" />
        <line x1="80" y1="2" x2="80" y2="46" stroke="var(--up)" />
      </g>
      <rect x="6" y="28" width="20" height="28" rx="3" fill="var(--up)" />
      <rect x="38" y="16" width="20" height="26" rx="3" fill="var(--down)" />
      <rect x="70" y="8" width="20" height="30" rx="3" fill="var(--up)" />
    </svg>
  )
}

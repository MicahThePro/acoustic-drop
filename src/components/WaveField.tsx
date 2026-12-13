export function WaveField() {
  return (
    <div className="wave-field" aria-hidden="true">
      <svg className="wave-svg" viewBox="0 0 1440 400" preserveAspectRatio="none">
        <path
          className="wave-path wave-a"
          d="M0,220 C180,140 360,300 540,220 C720,140 900,300 1080,220 C1260,140 1380,200 1440,180 L1440,400 L0,400 Z"
        />
        <path
          className="wave-path wave-b"
          d="M0,260 C200,200 400,320 600,250 C800,180 1000,310 1200,240 C1320,200 1400,230 1440,220 L1440,400 L0,400 Z"
        />
        <path
          className="wave-path wave-c"
          d="M0,300 C160,260 320,340 480,300 C640,260 800,340 960,290 C1120,240 1280,320 1440,280 L1440,400 L0,400 Z"
        />
      </svg>
      <div className="sonar-ring ring-1" />
      <div className="sonar-ring ring-2" />
      <div className="sonar-ring ring-3" />
    </div>
  )
}

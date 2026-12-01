import type { ShortRowPlan, ShortRowRuntime, ShortRowSegment, ShortRowStep } from '../../domain/shortrow'
import { directionLabel } from '../../domain/shortrow'

interface ShortRowChartProps {
  segment: ShortRowSegment
  plan: ShortRowPlan
  /** Live bed snapshot; when provided the cursor / wraps / untouched region are overlaid. */
  runtime?: ShortRowRuntime | null
  /** Steps already confirmed, used to tint cells during following. */
  confirmedThrough?: number
  onSelectStep?: (index: number) => void
  maxCells?: number
}

const COLOR_K = '#3f647d'
const COLOR_P = '#b58a3c'
const COLOR_LIFT = '#5f7a5a'
const COLOR_WRAP = '#b0553f'
const COLOR_EDGE = '#7a6f99'
const COLOR_DONE = '#4f7a4a'
const COLOR_CURSOR = '#b0553f'

/**
 * Short-row chart: every partial row (pass) is drawn at its own height across
 * only the needles it actually visits, so the two turn-back heights and the
 * unworked needles at both ends are visible instead of being forced into a
 * full-width row.
 */
export function ShortRowChart({
  segment,
  plan,
  runtime,
  confirmedThrough,
  onSelectStep,
  maxCells = 60,
}: ShortRowChartProps) {
  const n = segment.needleCount
  const passes = plan.passes
  const cellW = n > 40 ? 26 : n > 20 ? 34 : n > 10 ? 42 : 52
  const rowH = 54
  const padX = 40
  const padTop = 46
  const axisH = 44
  const innerW = n * cellW
  const width = innerW + padX * 2
  const height = padTop + Math.max(1, passes.length) * rowH + axisH + 26

  const xCenter = (needle: number) => padX + (needle - 0.5) * cellW
  const yTop = (pass: number) => padTop + pass * rowH
  const truncated = plan.steps.length > maxCells

  const stepsByNeedlePass = new Map<string, ShortRowStep>()
  for (const step of plan.steps) {
    if (step.kind !== 'turn' && step.kind !== 'edge') {
      stepsByNeedlePass.set(`${step.pass}:${step.needle}`, step)
    }
  }
  const pivotAt = new Map<string, ShortRowStep>()
  for (const step of plan.steps) {
    if (step.kind === 'turn' || step.kind === 'edge') {
      pivotAt.set(`${step.pass}:${step.needle}`, step)
    }
  }

  const wrappedSet = new Set(runtime?.wrapped ?? [])
  const untouchedSet = new Set(runtime?.untouched ?? [])
  const cursor = runtime?.cursor ?? null

  return (
    <svg
      width={width}
      height={height}
      viewBox={`0 0 ${width} ${height}`}
      role="img"
      aria-label={`局部行图解：${segment.needleCount} 针，${passes.length} 段折返`}
      style={{ display: 'block', maxWidth: '100%' }}
      data-testid="shortrow-chart"
    >
      {/* cursor highlight column */}
      {cursor !== null && cursor >= 1 && cursor <= n ? (
        <rect
          x={padX + (cursor - 1) * cellW + 2}
          y={padTop - 14}
          width={cellW - 4}
          height={passes.length * rowH + 14}
          rx={6}
          fill="rgba(176,85,63,0.10)"
          stroke={COLOR_CURSOR}
          strokeWidth={1.6}
          strokeDasharray="5 4"
        >
          <title>游标：下一待织针 #{cursor}</title>
        </rect>
      ) : null}

      {/* pass bands */}
      {passes.map((pass) => {
        const y = yTop(pass.index)
        const lo = Math.min(pass.from, pass.to)
        const hi = Math.max(pass.from, pass.to)
        const bandX = padX + (lo - 1) * cellW
        const bandW = (hi - lo + 1) * cellW
        return (
          <g key={`pass-${pass.index}`} data-testid={`sr-pass-${pass.index}`}>
            <rect
              x={bandX}
              y={y}
              width={bandW}
              height={rowH - 12}
              rx={8}
              fill="rgba(181,138,60,0.07)"
              stroke="rgba(181,138,60,0.4)"
            />
            <text x={bandX + 6} y={y + 14} fontSize={11} fill="#6f6459" fontFamily="var(--mono)">
              第 {pass.index + 1} 段 · {pass.stitch} · {directionLabel(pass.direction)}
            </text>
            {/* direction arrow */}
            <path
              d={
                pass.direction === 1
                  ? `M${bandX + 10} ${y + rowH - 20} L${bandX + bandW - 10} ${y + rowH - 20}`
                  : `M${bandX + bandW - 10} ${y + rowH - 20} L${bandX + 10} ${y + rowH - 20}`
              }
              stroke="#8a7d70"
              strokeWidth={1.2}
              markerEnd="url(#srArrow)"
            />
            {Array.from({ length: hi - lo + 1 }, (_, k) => lo + k).map((needle) => {
              const step = stepsByNeedlePass.get(`${pass.index}:${needle}`)
              if (!step) return null
              const done = confirmedThrough !== undefined && step.index < confirmedThrough
              const isLift = step.kind === 'lift'
              const fill = done ? 'rgba(79,122,74,0.16)' : '#fffefb'
              const stroke = done ? COLOR_DONE : isLift ? COLOR_LIFT : step.kind === 'P' ? COLOR_P : COLOR_K
              return (
                <g
                  key={`cell-${pass.index}-${needle}`}
                  onClick={onSelectStep ? () => onSelectStep(step.index) : undefined}
                  style={onSelectStep ? { cursor: 'pointer' } : undefined}
                >
                  <rect
                    x={xCenter(needle) - cellW / 2 + 3}
                    y={y + 18}
                    width={cellW - 6}
                    height={rowH - 34}
                    rx={6}
                    fill={fill}
                    stroke={stroke}
                    strokeWidth={1.4}
                  />
                  <text
                    x={xCenter(needle)}
                    y={y + 18 + (rowH - 34) / 2 + 5}
                    textAnchor="middle"
                    fontSize={15}
                    fontWeight={700}
                    fontFamily="var(--mono)"
                    fill={stroke}
                  >
                    {isLift ? '拾' : step.kind}
                  </text>
                  {isLift ? (
                    <circle cx={xCenter(needle) + cellW / 2 - 8} cy={y + 24} r={3.4} fill={COLOR_WRAP}>
                      <title>拾包针：包线与针 #{needle} 同织，清除标记</title>
                    </circle>
                  ) : null}
                  {done ? (
                    <text x={xCenter(needle) + cellW / 2 - 9} y={y + 30} fontSize={10} fill={COLOR_DONE} fontWeight={700}>
                      ✓
                    </text>
                  ) : null}
                </g>
              )
            })}
          </g>
        )
      })}

      {/* wrap / edge markers between passes */}
      {plan.steps
        .filter((step) => step.kind === 'turn' || step.kind === 'edge')
        .map((step) => {
          const x = xCenter(step.needle)
          const y = yTop(step.pass) + rowH - 12
          const isEdge = step.kind === 'edge'
          return (
            <g key={`pivot-${step.index}`} data-testid={`sr-pivot-${step.needle}`}>
              <path
                d={`M${x - 11} ${y} Q${x} ${y + 11} ${x + 11} ${y}`}
                fill="none"
                stroke={isEdge ? COLOR_EDGE : COLOR_WRAP}
                strokeWidth={2}
              />
              <text
                x={x}
                y={y + 22}
                textAnchor="middle"
                fontSize={10}
                fontWeight={700}
                fontFamily="var(--mono)"
                fill={isEdge ? COLOR_EDGE : COLOR_WRAP}
              >
                {isEdge ? `端反#${step.needle}` : `包#${step.needle}`}
              </text>
            </g>
          )
        })}

      {/* needle axis */}
      <g>
        {Array.from({ length: n }, (_, i) => i + 1).map((needle) => {
          const isWrapped = wrappedSet.has(needle)
          const isUntouched = untouchedSet.has(needle)
          const y = padTop + passes.length * rowH + 8
          return (
            <g key={`axis-${needle}`}>
              <rect
                x={xCenter(needle) - cellW / 2 + 3}
                y={y}
                width={cellW - 6}
                height={28}
                rx={5}
                fill={isWrapped ? 'rgba(176,85,63,0.16)' : isUntouched ? '#f3ede2' : '#fffefb'}
                stroke={isWrapped ? COLOR_WRAP : '#cdbfa8'}
                strokeWidth={isWrapped ? 1.8 : 1}
              />
              <text
                x={xCenter(needle)}
                y={y + 18}
                textAnchor="middle"
                fontSize={12}
                fontFamily="var(--mono)"
                fill={isWrapped ? COLOR_WRAP : '#5a4f45'}
                fontWeight={isWrapped ? 700 : 400}
              >
                #{needle}
                {isWrapped ? ' 包' : ''}
              </text>
            </g>
          )
        })}
        <text x={padX} y={height - 6} fontSize={11} fill="#8a7d70" fontFamily="var(--mono)">
          针床 1–{n}（活针总数固定）；虚线列为游标下一待织针，红框＝未拾包针，灰格＝未织区域
        </text>
      </g>

      <defs>
        <marker id="srArrow" markerWidth="5" markerHeight="5" refX="3" refY="2.5" orient="auto">
          <path d="M0,0 L5,2.5 L0,5 Z" fill="#8a7d70" />
        </marker>
      </defs>

      {truncated ? (
        <text x={padX} y={16} fontSize={11} fill="#a83327" fontFamily="var(--mono)">
          步骤过多，仅标注前 {maxCells} 个，共 {plan.steps.length} 个
        </text>
      ) : null}
    </svg>
  )
}

// 차트 모음(외부 라이브러리 없이 SVG로 그린다).
// 원칙: 가는 마크(선 2px, 막대 ≤ 24px·끝만 4px 둥글게), 1px 실선 격자, 축은 하나만,
// 시리즈가 2개 이상이면 범례, 값 라벨은 끝점처럼 꼭 필요한 곳에만, 마우스·키보드로 값을 읽을 수 있고,
// 모든 차트는 '표로 보기'로 같은 숫자를 볼 수 있다. 글자에는 시리즈 색을 쓰지 않는다.

import { useCallback, useEffect, useId, useRef, useState } from 'react'
import type { KeyboardEvent, PointerEvent, ReactNode } from 'react'
import { ArrowDownRight, ArrowUpRight, Minus, Table2, ChartLine } from 'lucide-react'
import { changeRate, compact, dayLabel, num, pct, shortDay } from './lib.ts'

// ───────────── 공통 ─────────────

/**
 * 요소 너비를 잰다. 콜백 ref라서 요소가 나중에 붙거나 바뀌어도(처음엔 '데이터 없음'이었다가 차트가 그려지는 경우) 다시 잰다.
 */
function useWidth<T extends HTMLElement>(): [(node: T | null) => void, number] {
  const [width, setWidth] = useState(0)
  const observer = useRef<ResizeObserver | null>(null)
  const ref = useCallback((node: T | null) => {
    observer.current?.disconnect()
    observer.current = null
    if (!node) return
    setWidth(node.clientWidth)
    const next = new ResizeObserver(([entry]) => setWidth(Math.floor(entry.contentRect.width)))
    next.observe(node)
    observer.current = next
  }, [])
  useEffect(() => () => observer.current?.disconnect(), [])
  return [ref, width]
}

/** 보기 좋은 눈금(0, 2,500, 5,000 …)을 만든다. integer면 소수 눈금을 피한다. */
export function niceScale(min: number, max: number, count = 4, integer = true): { min: number; max: number; ticks: number[] } {
  if (!Number.isFinite(min) || !Number.isFinite(max)) return { min: 0, max: 1, ticks: [0, 1] }
  if (min === max) {
    if (max === 0) max = integer ? 4 : 1
    else if (min > 0) min = 0
    else max = 0
  }
  const raw = (max - min) / count
  const magnitude = 10 ** Math.floor(Math.log10(raw))
  const normalized = raw / magnitude
  let step = (normalized <= 1 ? 1 : normalized <= 2 ? 2 : normalized <= 2.5 ? 2.5 : normalized <= 5 ? 5 : 10) * magnitude
  if (integer && step < 1) step = 1
  const lo = Math.floor(min / step) * step
  const hi = Math.ceil(max / step) * step
  const ticks: number[] = []
  for (let value = lo; value <= hi + step / 2; value += step) ticks.push(Number(value.toFixed(6)))
  return { min: lo, max: hi, ticks }
}

function spread(count: number, maxLabels: number): number[] {
  if (count <= 0) return []
  if (count <= maxLabels) return [...Array(count).keys()]
  const result: number[] = []
  for (let i = 0; i < maxLabels; i++) result.push(Math.round((i * (count - 1)) / (maxLabels - 1)))
  return [...new Set(result)]
}

const compactFine = new Intl.NumberFormat('ko-KR', { notation: 'compact', maximumFractionDigits: 2 })

/** 눈금 이름이 겹치면(예: 1.25만과 1.3만이 모두 '1.3만') 더 자세한 표기로 바꾼다. 한 축에는 한 가지 표기만 쓴다. */
function tickLabels(ticks: number[], format: (value: number) => string): string[] {
  const candidates = [format, (n: number) => (Math.abs(n) < 10_000 ? num(n) : compactFine.format(n)), num]
  for (const candidate of candidates) {
    const labels = ticks.map(candidate)
    if (new Set(labels).size === labels.length) return labels
  }
  return ticks.map(num)
}

const TIP_WIDTH = 180

function tipLeft(x: number, width: number): number {
  return x + 14 + TIP_WIDTH > width ? Math.max(0, x - 14 - TIP_WIDTH) : x + 14
}

export function Legend({ items }: { items: { label: ReactNode; color: string; kind?: 'line' | 'rect' }[] }) {
  return (
    <div className="legend">
      {items.map((item, index) => (
        <span className="legend-item" key={index}>
          <span className={item.kind === 'rect' ? 'key-rect' : 'key-line'} style={{ background: item.color }} />
          {item.label}
        </span>
      ))}
    </div>
  )
}

// ───────────── 선 차트 ─────────────

export interface LineSeries {
  id: string
  label: string
  /** 'var(--series-1)' 같은 차트 색 */
  color: string
  points: { date: string; value: number | null }[]
}

export function LineChart({
  series, height = 240, format = num, axisFormat = compact, zero = false, area = false, ariaLabel, integer = true,
}: {
  series: LineSeries[]
  height?: number
  format?: (value: number) => string
  axisFormat?: (value: number) => string
  /** 세로축을 0부터 시작할지 */
  zero?: boolean
  /** 시리즈가 하나일 때 선 아래를 옅게 칠한다 */
  area?: boolean
  ariaLabel: string
  integer?: boolean
}) {
  const [ref, width] = useWidth<HTMLDivElement>()
  const [hover, setHover] = useState<number | null>(null)
  const gradientId = useId()
  const dates = series[0]?.points.map((point) => point.date) ?? []
  const count = dates.length
  const values = series.flatMap((s) => s.points.map((p) => p.value)).filter((v): v is number => v !== null)

  if (count < 2 || values.length === 0) {
    return <div className="chart-empty" style={{ height }}>표시할 데이터가 없습니다</div>
  }

  const singleEndLabel = series.length === 1
  const padLeft = 48
  const padRight = singleEndLabel ? 56 : 12
  const padTop = 10
  const padBottom = 24
  const plotWidth = Math.max(10, width - padLeft - padRight)
  const plotHeight = height - padTop - padBottom
  const dataMin = Math.min(...values)
  const dataMax = Math.max(...values)
  const scale = niceScale(zero ? Math.min(0, dataMin) : dataMin, dataMax, 4, integer)
  const labels = tickLabels(scale.ticks, axisFormat)
  const x = (index: number) => padLeft + (count === 1 ? plotWidth / 2 : (index / (count - 1)) * plotWidth)
  const y = (value: number) => padTop + plotHeight - ((value - scale.min) / (scale.max - scale.min || 1)) * plotHeight

  const pathOf = (points: LineSeries['points']) => {
    let d = ''
    let pen = false
    points.forEach((point, index) => {
      if (point.value === null) {
        pen = false
        return
      }
      d += `${pen ? 'L' : 'M'}${x(index).toFixed(1)},${y(point.value).toFixed(1)}`
      pen = true
    })
    return d
  }

  const lastIndexOf = (points: LineSeries['points']) => {
    for (let i = points.length - 1; i >= 0; i--) if (points[i].value !== null) return i
    return -1
  }

  const xLabels = spread(count, Math.max(2, Math.floor(plotWidth / 72)))

  const onMove = (event: PointerEvent<HTMLDivElement>) => {
    const rect = event.currentTarget.getBoundingClientRect()
    const index = Math.round(((event.clientX - rect.left - padLeft) / plotWidth) * (count - 1))
    setHover(Math.min(count - 1, Math.max(0, index)))
  }
  const onKey = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'ArrowLeft') setHover((h) => Math.max(0, (h ?? count) - 1))
    else if (event.key === 'ArrowRight') setHover((h) => Math.min(count - 1, (h ?? -1) + 1))
    else if (event.key === 'Escape') setHover(null)
    else return
    event.preventDefault()
  }

  return (
    <div>
      {series.length > 1 && <Legend items={series.map((s) => ({ label: s.label, color: s.color, kind: 'line' }))} />}
      <div
        ref={ref}
        className="chart"
        style={{ height }}
        tabIndex={0}
        role="img"
        aria-label={`${ariaLabel}. 왼쪽·오른쪽 화살표로 날짜별 값을 읽을 수 있습니다.`}
        onPointerMove={onMove}
        onPointerLeave={() => setHover(null)}
        onKeyDown={onKey}
        onBlur={() => setHover(null)}
      >
        {width > 0 && (
          <svg width={width} height={height}>
            <defs>
              <linearGradient id={gradientId} x1="0" x2="0" y1="0" y2="1">
                <stop offset="0%" stopColor={series[0].color} stopOpacity={0.14} />
                <stop offset="100%" stopColor={series[0].color} stopOpacity={0.02} />
              </linearGradient>
            </defs>
            {scale.ticks.map((tick, i) => (
              <g key={tick}>
                <line x1={padLeft} x2={padLeft + plotWidth} y1={y(tick)} y2={y(tick)} style={{ stroke: i === 0 ? 'var(--axis)' : 'var(--grid)' }} strokeWidth={1} shapeRendering="crispEdges" />
                <text x={padLeft - 8} y={y(tick)} dy="0.32em" textAnchor="end">{labels[i]}</text>
              </g>
            ))}
            {xLabels.map((index) => (
              <text key={index} x={x(index)} y={height - 6} textAnchor={index === 0 ? 'start' : index === count - 1 ? 'end' : 'middle'}>
                {shortDay(dates[index])}
              </text>
            ))}
            {area && series.length === 1 && (() => {
              const line = pathOf(series[0].points)
              const last = lastIndexOf(series[0].points)
              const first = series[0].points.findIndex((p) => p.value !== null)
              if (!line || last < 0) return null
              const base = y(Math.max(scale.min, 0))
              return <path d={`${line}L${x(last)},${base}L${x(first)},${base}Z`} fill={`url(#${gradientId})`} />
            })()}
            {series.map((s) => (
              <path key={s.id} d={pathOf(s.points)} fill="none" style={{ stroke: s.color }} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
            ))}
            {series.map((s) => {
              const last = lastIndexOf(s.points)
              if (last < 0) return null
              const value = s.points[last].value as number
              return (
                <g key={s.id}>
                  <circle cx={x(last)} cy={y(value)} r={4} style={{ fill: s.color, stroke: 'var(--surface)' }} strokeWidth={2} />
                  {singleEndLabel && (
                    <text className="label-strong" x={x(last) + 8} y={y(value)} dy="0.32em">{format(value)}</text>
                  )}
                </g>
              )
            })}
            {hover !== null && (
              <g pointerEvents="none">
                <line x1={x(hover)} x2={x(hover)} y1={padTop} y2={padTop + plotHeight} style={{ stroke: 'var(--axis)' }} strokeWidth={1} />
                {series.map((s) => {
                  const value = s.points[hover]?.value
                  return value === null || value === undefined ? null : (
                    <circle key={s.id} cx={x(hover)} cy={y(value)} r={4} style={{ fill: s.color, stroke: 'var(--surface)' }} strokeWidth={2} />
                  )
                })}
              </g>
            )}
          </svg>
        )}
        {hover !== null && (
          <div className="chart-tip" style={{ left: tipLeft(x(hover), width), top: 4, width: TIP_WIDTH }}>
            <div className="tip-title">{dayLabel(dates[hover])}</div>
            {series.map((s) => {
              const value = s.points[hover]?.value
              return (
                <div className="tip-row" key={s.id}>
                  <span className="key-line" style={{ background: s.color }} />
                  <span className="tip-value">{value === null || value === undefined ? '—' : format(value)}</span>
                  <span className="tip-name ellipsis">{s.label}</span>
                </div>
              )
            })}
          </div>
        )}
      </div>
    </div>
  )
}

// ───────────── 세로 막대 ─────────────

export interface BarDatum {
  key: string
  /** 축에 쓰는 짧은 이름 */
  label: string
  value: number
  /** 툴팁 제목(없으면 label) */
  title?: string
}

/** 4px 둥근 끝(데이터 쪽)과 직각(기준선 쪽)을 가진 막대 경로 */
function barPath(x: number, width: number, top: number, bottom: number, roundTop: boolean): string {
  const h = Math.abs(bottom - top)
  const r = Math.min(4, width / 2, h)
  if (h < 0.5) return ''
  if (roundTop) {
    return `M${x},${bottom}V${top + r}Q${x},${top} ${x + r},${top}H${x + width - r}Q${x + width},${top} ${x + width},${top + r}V${bottom}Z`
  }
  return `M${x},${top}V${bottom - r}Q${x},${bottom} ${x + r},${bottom}H${x + width - r}Q${x + width},${bottom} ${x + width},${bottom - r}V${top}Z`
}

export function BarChart({
  data, height = 220, format = num, axisFormat = compact, color = 'var(--series-1)', ariaLabel, integer = true, dateAxis = false,
}: {
  data: BarDatum[]
  height?: number
  format?: (value: number) => string
  axisFormat?: (value: number) => string
  color?: string
  ariaLabel: string
  integer?: boolean
  /** key가 날짜(YYYY-MM-DD)면 축과 툴팁을 날짜로 쓴다 */
  dateAxis?: boolean
}) {
  const [ref, width] = useWidth<HTMLDivElement>()
  const [hover, setHover] = useState<number | null>(null)
  const count = data.length
  if (count === 0) return <div className="chart-empty" style={{ height }}>표시할 데이터가 없습니다</div>

  const padLeft = 48
  const padRight = 8
  const padTop = 18
  const padBottom = 24
  const plotWidth = Math.max(10, width - padLeft - padRight)
  const plotHeight = height - padTop - padBottom
  const values = data.map((d) => d.value)
  const scale = niceScale(Math.min(0, ...values), Math.max(0, ...values), 4, integer)
  const labels = tickLabels(scale.ticks, axisFormat)
  const slot = plotWidth / count
  const barWidth = Math.max(2, Math.min(24, slot * 0.68, slot - 2))
  const y = (value: number) => padTop + plotHeight - ((value - scale.min) / (scale.max - scale.min || 1)) * plotHeight
  const zeroY = y(0)
  const showValues = count <= 12 && slot >= 34
  const xLabels = spread(count, Math.max(2, Math.floor(plotWidth / 64)))
  const labelOf = (d: BarDatum) => (dateAxis ? shortDay(d.key) : d.label)
  const titleOf = (d: BarDatum) => d.title ?? (dateAxis ? dayLabel(d.key) : d.label)

  const onKey = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'ArrowLeft') setHover((h) => Math.max(0, (h ?? count) - 1))
    else if (event.key === 'ArrowRight') setHover((h) => Math.min(count - 1, (h ?? -1) + 1))
    else if (event.key === 'Escape') setHover(null)
    else return
    event.preventDefault()
  }

  return (
    <div
      ref={ref}
      className="chart"
      style={{ height }}
      tabIndex={0}
      role="img"
      aria-label={`${ariaLabel}. 왼쪽·오른쪽 화살표로 막대별 값을 읽을 수 있습니다.`}
      onPointerLeave={() => setHover(null)}
      onKeyDown={onKey}
      onBlur={() => setHover(null)}
    >
      {width > 0 && (
        <svg width={width} height={height}>
          {scale.ticks.map((tick, i) => (
            <g key={tick}>
              <line x1={padLeft} x2={padLeft + plotWidth} y1={y(tick)} y2={y(tick)} style={{ stroke: tick === 0 ? 'var(--axis)' : 'var(--grid)' }} strokeWidth={1} shapeRendering="crispEdges" />
              <text x={padLeft - 8} y={y(tick)} dy="0.32em" textAnchor="end">{labels[i]}</text>
            </g>
          ))}
          {data.map((d, index) => {
            const left = padLeft + index * slot + (slot - barWidth) / 2
            const top = d.value >= 0 ? y(d.value) : zeroY
            const bottom = d.value >= 0 ? zeroY : y(d.value)
            return (
              <g key={d.key} onPointerEnter={() => setHover(index)}>
                <rect x={padLeft + index * slot} y={padTop} width={slot} height={plotHeight} fill="transparent" />
                <path d={barPath(left, barWidth, top, bottom, d.value >= 0)} style={{ fill: color, opacity: hover === null || hover === index ? 1 : 0.45 }} />
                {showValues && d.value !== 0 && (
                  <text x={left + barWidth / 2} y={d.value >= 0 ? top - 5 : bottom + 12} textAnchor="middle" className="label-strong">
                    {axisFormat(d.value)}
                  </text>
                )}
              </g>
            )
          })}
          {xLabels.map((index) => (
            <text
              key={index}
              x={padLeft + index * slot + slot / 2}
              y={height - 6}
              textAnchor={count > 12 && index === 0 ? 'start' : count > 12 && index === count - 1 ? 'end' : 'middle'}
            >
              {labelOf(data[index])}
            </text>
          ))}
        </svg>
      )}
      {hover !== null && data[hover] && (
        <div className="chart-tip" style={{ left: tipLeft(padLeft + hover * slot + slot / 2, width), top: 4, width: TIP_WIDTH }}>
          <div className="tip-title">{titleOf(data[hover])}</div>
          <div className="tip-row">
            <span className="key-rect" style={{ background: color }} />
            <span className="tip-value">{format(data[hover].value)}</span>
          </div>
        </div>
      )}
    </div>
  )
}

// ───────────── 가로 막대(순위) ─────────────

export function RankBars({ data, format = num, color = 'var(--series-1)' }: {
  data: { key: string; label: ReactNode; value: number; color?: string; hint?: string }[]
  format?: (value: number) => string
  color?: string
}) {
  const max = Math.max(0, ...data.map((d) => d.value))
  if (data.length === 0) return <div className="chart-empty" style={{ height: 80 }}>표시할 데이터가 없습니다</div>
  return (
    <div className="stack" style={{ gap: 10 }}>
      {data.map((d) => (
        <div key={d.key} title={d.hint}>
          <div className="row between small" style={{ marginBottom: 4 }}>
            <span className="ellipsis">{d.label}</span>
            <span className="num strong">{format(d.value)}</span>
          </div>
          <div style={{ height: 12, borderRadius: 4, background: 'var(--surface-2)' }}>
            <div
              style={{
                width: `${max > 0 ? Math.max(1, (d.value / max) * 100) : 0}%`,
                height: '100%',
                borderRadius: '0 4px 4px 0',
                background: d.color ?? color,
              }}
            />
          </div>
        </div>
      ))}
    </div>
  )
}

// ───────────── 히트맵(요일 × 시간) ─────────────

const SEQ_STEPS = 13

export function Heatmap({ grid, counts, rowLabels, format, ariaLabel, emptyWhenNoData = false }: {
  /** [행][열] 0~1 */
  grid: number[][]
  counts?: number[][]
  rowLabels: string[]
  /** 근거가 0개인 칸을 '기록 없음' 회색으로 칠할지. 점수가 다른 근거(일반 경향 등)에서 왔다면 끈다. */
  emptyWhenNoData?: boolean
  /** 툴팁 문구 */
  format: (row: number, col: number, value: number, count: number) => { title: string; value: string; note?: string }
  ariaLabel: string
}) {
  const [ref, width] = useWidth<HTMLDivElement>()
  const [hover, setHover] = useState<[number, number] | null>(null)
  const rows = grid.length
  const cols = grid[0]?.length ?? 0
  const labelWidth = 26
  const gap = 2
  const cell = cols ? Math.max(6, (width - labelWidth - gap * (cols - 1)) / cols) : 0
  const cellHeight = Math.min(26, Math.max(14, cell))
  const height = rows * (cellHeight + gap) + 20

  const colorOf = (value: number, count: number) => {
    if (emptyWhenNoData && count === 0) return 'var(--seq-empty)'
    const step = Math.min(SEQ_STEPS, Math.max(1, Math.round(value * (SEQ_STEPS - 1)) + 1))
    return `var(--seq-${step})`
  }

  const onKey = (event: KeyboardEvent<HTMLDivElement>) => {
    const [r, c] = hover ?? [0, 0]
    const moves: Record<string, [number, number]> = {
      ArrowLeft: [r, Math.max(0, c - 1)],
      ArrowRight: [r, Math.min(cols - 1, c + 1)],
      ArrowUp: [Math.max(0, r - 1), c],
      ArrowDown: [Math.min(rows - 1, r + 1), c],
    }
    if (event.key === 'Escape') setHover(null)
    else if (moves[event.key]) setHover(hover ? moves[event.key] : [0, 0])
    else return
    event.preventDefault()
  }

  const tip = hover ? format(hover[0], hover[1], grid[hover[0]][hover[1]], counts?.[hover[0]][hover[1]] ?? 0) : null

  return (
    <div>
      <div
        ref={ref}
        className="chart"
        style={{ height }}
        tabIndex={0}
        role="img"
        aria-label={`${ariaLabel}. 화살표 키로 칸별 값을 읽을 수 있습니다.`}
        onPointerLeave={() => setHover(null)}
        onKeyDown={onKey}
        onBlur={() => setHover(null)}
      >
        {width > 0 && (
          <svg width={width} height={height}>
            {grid.map((row, r) => (
              <g key={r}>
                <text x={0} y={r * (cellHeight + gap) + cellHeight / 2} dy="0.32em">{rowLabels[r]}</text>
                {row.map((value, c) => {
                  const on = hover?.[0] === r && hover?.[1] === c
                  return (
                    <rect
                      key={c}
                      x={labelWidth + c * (cell + gap)}
                      y={r * (cellHeight + gap)}
                      width={cell}
                      height={cellHeight}
                      rx={3}
                      style={{ fill: colorOf(value, counts?.[r][c] ?? 1), stroke: on ? 'var(--text)' : 'none' }}
                      strokeWidth={on ? 2 : 0}
                      onPointerEnter={() => setHover([r, c])}
                    />
                  )
                })}
              </g>
            ))}
            {[0, 3, 6, 9, 12, 15, 18, 21].filter((c) => c < cols).map((c) => (
              <text key={c} x={labelWidth + c * (cell + gap)} y={height - 4}>{c}시</text>
            ))}
          </svg>
        )}
        {hover && tip && (
          <div
            className="chart-tip"
            style={{ left: tipLeft(labelWidth + hover[1] * (cell + gap) + cell / 2, width), top: Math.max(0, hover[0] * (cellHeight + gap) - 8), width: TIP_WIDTH }}
          >
            <div className="tip-title">{tip.title}</div>
            <div className="tip-row">
              <span className="key-rect" style={{ background: colorOf(grid[hover[0]][hover[1]], counts?.[hover[0]][hover[1]] ?? 1) }} />
              <span className="tip-value">{tip.value}</span>
            </div>
            {tip.note && <div className="tip-name" style={{ marginTop: 2 }}>{tip.note}</div>}
          </div>
        )}
      </div>
      <div className="heat-scale">
        <span>낮음</span>
        <span className="ramp">
          {Array.from({ length: SEQ_STEPS }, (_, i) => <span key={i} style={{ background: `var(--seq-${i + 1})` }} />)}
        </span>
        <span>높음</span>
        {emptyWhenNoData && (
          <span className="row" style={{ marginLeft: 12, gap: 6 }}>
            <span className="key-rect" style={{ background: 'var(--seq-empty)' }} /> 기록 없음
          </span>
        )}
      </div>
    </div>
  )
}

// ───────────── 스파크라인·통계 타일 ─────────────

export function Sparkline({ points, height = 32, color = 'var(--series-1)' }: { points: number[]; height?: number; color?: string }) {
  const [ref, width] = useWidth<HTMLDivElement>()
  if (points.length < 2) return <div style={{ height }} />
  const min = Math.min(...points)
  const max = Math.max(...points)
  const span = max - min || 1
  const pad = 4
  const x = (i: number) => pad + (i / (points.length - 1)) * Math.max(1, width - pad * 2)
  const y = (v: number) => pad + (height - pad * 2) * (1 - (v - min) / span)
  const d = points.map((v, i) => `${i === 0 ? 'M' : 'L'}${x(i).toFixed(1)},${y(v).toFixed(1)}`).join('')
  return (
    <div ref={ref} style={{ height }} aria-hidden="true">
      {width > 0 && (
        <svg width={width} height={height} style={{ display: 'block', overflow: 'visible' }}>
          <path d={d} fill="none" style={{ stroke: color }} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
          <circle cx={x(points.length - 1)} cy={y(points[points.length - 1])} r={3} style={{ fill: color, stroke: 'var(--surface)' }} strokeWidth={2} />
        </svg>
      )}
    </div>
  )
}

/** 이전 기간 대비 변화. 색은 '방향 × 오르는 게 좋은지'로 정한다. */
export function Delta({ current, previous, mode = 'pct', goodWhenUp = true, format = num }: {
  current: number
  previous: number
  /** pct = 변화율, abs = 차이, pp = 퍼센트포인트 */
  mode?: 'pct' | 'abs' | 'pp'
  goodWhenUp?: boolean
  format?: (value: number) => string
}) {
  const diff = current - previous
  const rate = changeRate(current, previous)
  if (mode === 'pct' && rate === null) return <span className="delta flat">새로 집계</span>
  const value = mode === 'pct' ? (rate as number) : diff
  if (Math.abs(value) < (mode === 'abs' ? 0.5 : 0.05)) {
    return (
      <span className="delta flat">
        <Minus size={12} /> 변화 없음
      </span>
    )
  }
  const up = value > 0
  const good = up === goodWhenUp
  const text = mode === 'pct' ? pct(Math.abs(value)) : mode === 'pp' ? `${Math.abs(value).toFixed(1)}%p` : format(Math.abs(value))
  return (
    <span className={`delta ${good ? 'up' : 'down'}`}>
      {up ? <ArrowUpRight size={13} /> : <ArrowDownRight size={13} />}
      {up ? '+' : '−'}
      {text}
    </span>
  )
}

export function StatTile({ label, value, current, previous, deltaMode = 'pct', goodWhenUp = true, deltaFormat, hint, spark, hero }: {
  label: string
  /** 표시할 값. null이면 '제공 안 함' */
  value: string | null
  current?: number | null
  previous?: number | null
  deltaMode?: 'pct' | 'abs' | 'pp'
  goodWhenUp?: boolean
  deltaFormat?: (value: number) => string
  hint?: string
  spark?: number[]
  hero?: boolean
}) {
  return (
    <div className="stat">
      <span className="stat-label">{label}</span>
      {value === null ? (
        <span className="stat-value na" title="이 네트워크는 이 지표를 제공하지 않습니다">제공 안 함</span>
      ) : (
        <span className={`stat-value${hero ? ' hero' : ''}`}>{value}</span>
      )}
      <span className="stat-foot">
        {value !== null && current !== undefined && current !== null && previous !== undefined && previous !== null && (
          <Delta current={current} previous={previous} mode={deltaMode} goodWhenUp={goodWhenUp} format={deltaFormat} />
        )}
        {hint && <span>{hint}</span>}
      </span>
      {spark && spark.length > 1 && <Sparkline points={spark} />}
    </div>
  )
}

// ───────────── 구성비 막대 ─────────────

export function SegmentBar({ parts, format = num }: {
  parts: { key: string; label: string; value: number; color: string; darkText?: boolean }[]
  format?: (value: number) => string
}) {
  const [ref, width] = useWidth<HTMLDivElement>()
  const total = parts.reduce((sum, part) => sum + part.value, 0)
  if (total <= 0) return <div className="chart-empty" style={{ height: 28 }}>표시할 데이터가 없습니다</div>
  const visible = parts.filter((part) => part.value > 0)
  return (
    <div>
      <div ref={ref} className="segbar" role="img" aria-label={visible.map((p) => `${p.label} ${pct((p.value / total) * 100, 0)}`).join(', ')}>
        {visible.map((part) => {
          const share = (part.value / total) * 100
          const label = pct(share, 0)
          const fits = (width * share) / 100 >= label.length * 7.5 + 16
          return (
            <div
              key={part.key}
              style={{ flexGrow: part.value, flexBasis: 0, background: part.color, color: part.darkText ? '#0b0b0b' : '#ffffff' }}
              title={`${part.label}: ${format(part.value)} (${label})`}
              tabIndex={0}
              aria-label={`${part.label} ${format(part.value)}, ${label}`}
            >
              {fits ? label : ''}
            </div>
          )
        })}
      </div>
      <div style={{ marginTop: 10 }}>
        <Legend items={visible.map((part) => ({ label: part.label, color: part.color, kind: 'rect' }))} />
      </div>
    </div>
  )
}

// ───────────── 차트 카드(표 보기 포함) ─────────────

export interface TableView {
  columns: string[]
  rows: (string | number)[][]
  /** 오른쪽 정렬할 열 번호(숫자 열) */
  numeric?: number[]
}

/** 제목·설명과 함께 차트를 담는 카드. '표로 보기'를 누르면 같은 숫자를 표로 보여 준다. */
export function ChartCard({ title, sub, actions, table, fetching, children, className }: {
  title: ReactNode
  sub?: ReactNode
  actions?: ReactNode
  table?: TableView
  fetching?: boolean
  children: ReactNode
  className?: string
}) {
  const [asTable, setAsTable] = useState(false)
  useEffect(() => {
    if (!table) setAsTable(false)
  }, [table])
  return (
    <section className={`card ${className ?? ''}`}>
      <div className="card-head">
        <div>
          <h3 className="card-title">{title}</h3>
          {sub && <p className="card-sub">{sub}</p>}
        </div>
        <div className="row no-print">
          {actions}
          {table && (
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={() => setAsTable(!asTable)}
              aria-pressed={asTable}
              title={asTable ? '차트로 보기' : '표로 보기'}
            >
              {asTable ? <ChartLine size={15} /> : <Table2 size={15} />}
              <span className="sr-only">{asTable ? '차트로 보기' : '표로 보기'}</span>
            </button>
          )}
        </div>
      </div>
      <div className={fetching ? 'is-fetching' : undefined}>
        {asTable && table ? (
          <div className="table-wrap" style={{ maxHeight: 360, overflowY: 'auto' }}>
            <table className="table">
              <thead>
                <tr>
                  {table.columns.map((column, i) => (
                    <th key={i} className={table.numeric?.includes(i) ? 'num' : undefined}>{column}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {table.rows.map((row, r) => (
                  <tr key={r}>
                    {row.map((cell, c) => (
                      <td key={c} className={table.numeric?.includes(c) ? 'num' : undefined}>{cell}</td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          children
        )}
      </div>
    </section>
  )
}

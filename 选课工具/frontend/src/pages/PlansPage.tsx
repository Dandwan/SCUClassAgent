/**
 * 模拟课表与分析页（任务 010 s5 按 Demo 重做）
 *
 * 结构：计划页头（方案选择 / 复制 / 一键选课）、汇总条、课表网格、
 * 双轴统计图、默认折叠的每节课详情；侧栏为计划管理、添加课程、
 * 一键选课、只读作息与版本历史。
 *
 * 保留既有能力：计划 CRUD / 复制 / 重命名 / 删除、添加课程与强选、
 * 锁定 / 必选 / 预制、版本回滚、一键选课确认 / 验证码 / 进度 / 取消。
 * 分析设置表单已迁移到设置页，本页只读展示当前作息与换校区用时。
 * 统计图数据来自只读 `/api/plans/{id}/series`；未登录（401）时优雅降级。
 */

import { useEffect, useMemo, useRef, useState } from 'react'
import type { MouseEvent as ReactMouseEvent } from 'react'
import { Link } from 'react-router-dom'
import {
  useAddPlanItem,
  useBootstrapConstantPlan,
  useCleanupTemporaryPlans,
  useConstantPlanStatus,
  useConstantPlanSummary,
  useCreatePlan,
  useDeletePlan,
  useDismissConstantBootstrap,
  useDismissConstantUpdate,
  useDuplicatePlan,
  usePatchPlanItem,
  usePlan,
  usePlanAnalysis,
  usePlanSeries,
  usePlanSettings,
  usePlanVersions,
  usePlans,
  useRemovePlanItem,
  useRenamePlan,
  useRestorePlanVersion,
  useSyncConstantPlan,
  useUpdatePlanKind,
} from '../hooks/usePlans'
import { useCourses } from '../hooks/useCourses'
import { useOneClickSelect, type OneClickSelectResult } from '../hooks/useOneClickSelect'
import ScheduleGrid, { type GridCourse } from '../components/ScheduleGrid'
import CourseDetailDrawer from '../components/CourseDetailDrawer'
import { ApiError } from '../api/client'
import type {
  ConstantMissingCourse,
  CourseInfo,
  EditablePlanKind,
  PlanItem,
  PlanKind,
  PlanSeries,
  PlanSeriesDay,
  PlanSeriesMetric,
  PlanSeriesPeriod,
  PlanSeriesResponse,
  PlanSummary,
  PlanVersionSummary,
  SelectPreflightItem,
} from '../api/client'

const WEEKDAY_NAMES: Record<number, string> = {
  1: '周一', 2: '周二', 3: '周三', 4: '周四',
  5: '周五', 6: '周六', 7: '周日',
}

const SOURCE_LABELS: Record<PlanItem['source'], string> = {
  catalog: '可选课程',
  schedule: '真实课表',
  manual: '手动',
}

const SOURCE_TONE: Record<PlanItem['source'], string> = {
  catalog: 'blue',
  schedule: 'success',
  manual: 'warning',
}

const KIND_LABEL: Record<PlanKind, string> = {
  temporary: '临时',
  candidate: '候选',
  constant: '恒定',
}

const KIND_TAG_CLASS: Record<PlanKind, string> = {
  temporary: 'tag warning',
  candidate: 'tag',
  constant: 'tag blue',
}

/** 旧计划数据没有 kind 时按候选课表处理。 */
function normalizeKind(value: { kind?: PlanKind } | null | undefined): PlanKind {
  return value?.kind ?? 'candidate'
}

function planOptionLabel(summary: PlanSummary): string {
  const prefix = normalizeKind(summary) === 'temporary' ? '临时 · ' : ''
  return `${prefix}${summary.name}（${summary.item_count} 门 / ${summary.total_credit} 分）`
}

function missingCourseLabel(course: ConstantMissingCourse): string {
  const code = course.seq_code ? `${course.course_code}/${course.seq_code}` : course.course_code
  return course.name ? `${course.name}（${code}）` : code
}

const SERIES_COLORS = ['#0b57d0', '#188038', '#b06000', '#7627bb']

const METRIC_META: Record<
  PlanSeriesMetric,
  { label: string; digits: number; unit: string }
> = {
  stress: { label: '压力指数', digits: 0, unit: '' },
  periods: { label: '期望课时', digits: 1, unit: ' 节' },
  full_probability: { label: '满课概率', digits: 0, unit: '%' },
}

const DAY_LABEL: Record<PlanSeriesDay, string> = {
  all: '整周', '1': '周一', '2': '周二', '3': '周三',
  '4': '周四', '5': '周五', '6': '周六', '7': '周日',
}

const PERIOD_LABEL: Record<PlanSeriesPeriod, string> = {
  all: '整天', morning: '上午 1–4 节', afternoon: '下午 5–8 节', evening: '晚上 9–12 节',
}

const PERIOD_SHORT_LABEL: Record<PlanSeriesPeriod, string> = {
  all: '整天', morning: '上午', afternoon: '下午', evening: '晚上',
}

const DAY_OPTIONS: PlanSeriesDay[] = ['all', '1', '2', '3', '4', '5', '6', '7']
const PERIOD_OPTIONS: PlanSeriesPeriod[] = ['all', 'morning', 'afternoon', 'evening']
const METRIC_OPTIONS: PlanSeriesMetric[] = ['stress', 'periods', 'full_probability']

// ── 工具函数 ─────────────────────────────────────────────

function formatSlots(item: PlanItem): string {
  if (item.time_slots.length === 0) return '无上课时间'
  return item.time_slots
    .slice()
    .sort((a, b) => a.weekday - b.weekday || a.start_period - b.start_period)
    .map((slot) => {
      const day = WEEKDAY_NAMES[slot.weekday] ?? `周${slot.weekday}`
      const end = slot.start_period + slot.duration - 1
      return `${day} ${slot.start_period}-${end}节`
    })
    .join('、')
}

function remainingText(item: PlanItem): string {
  if (item.capacity <= 0) return '—（课表来源）'
  return `${item.remaining} / ${item.capacity}`
}

function courseLabel(item: { course_code: string; seq_code: string; name?: string }): string {
  const code = item.seq_code ? `${item.course_code}/${item.seq_code}` : item.course_code
  return item.name ? `${item.name}（${code}）` : code
}

interface OneClickListEntry {
  key: string
  label: string
  detail?: string
}

function preflightEntries(items: SelectPreflightItem[], prefix: string): OneClickListEntry[] {
  return items.map((item) => ({
    key: `${prefix}-${item.course_code}/${item.seq_code}`,
    label: courseLabel(item),
    detail: item.reasons.join('；') || undefined,
  }))
}

function resultEntries(
  results: OneClickSelectResult[],
  status: OneClickSelectResult['status'],
): OneClickListEntry[] {
  return results
    .filter((item) => item.status === status)
    .map((item) => ({
      key: `${status}-${item.course_code}/${item.seq_code}`,
      label: courseLabel(item),
      detail: item.message,
    }))
}

function OneClickList({
  title,
  tone,
  entries,
  empty,
}: {
  title: string
  tone: 'success' | 'danger' | 'muted'
  entries: OneClickListEntry[]
  empty: string
}) {
  return (
    <div className={`oneclick-list ${tone}`}>
      <div className="oneclick-list-title">{title}（{entries.length}）</div>
      {entries.length === 0 ? (
        <div className="muted">{empty}</div>
      ) : (
        <div className="oneclick-list-body">
          {entries.map((entry) => (
            <div key={entry.key} className="oneclick-list-row">
              <div>{entry.label}</div>
              {entry.detail && <div className="oneclick-list-detail">{entry.detail}</div>}
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

// ── 双轴统计图 ───────────────────────────────────────────

interface SeriesSelection {
  day: PlanSeriesDay
  period: PlanSeriesPeriod
  metric: PlanSeriesMetric
}

const DEFAULT_SELECTION: SeriesSelection = { day: 'all', period: 'all', metric: 'stress' }

function selectionKey(selection: SeriesSelection): string {
  return `${selection.day}|${selection.period}|${selection.metric}`
}

function selectionLabel(selection: SeriesSelection): string {
  return `${DAY_LABEL[selection.day]} · ${PERIOD_SHORT_LABEL[selection.period]} · ${
    METRIC_META[selection.metric].label
  }`
}

function scaledValue(metric: PlanSeriesMetric, raw: number): number {
  return metric === 'full_probability' ? raw * 100 : raw
}

function formatMetricValue(metric: PlanSeriesMetric, raw: number): string {
  const meta = METRIC_META[metric]
  return `${scaledValue(metric, raw).toFixed(meta.digits)}${meta.unit}`
}

const CHART_WIDTH = 760
const CHART_HEIGHT = 280
const CHART_PAD_LEFT = 52
const CHART_PAD_TOP = 28
const CHART_PAD_BOTTOM = 34

const AXIS_FLOOR = 0
const PROBABILITY_CEILING = 100

// 数据退化（空、单点、全等、全 0）时至少保留的可读跨度。
const MIN_SPAN: Record<PlanSeriesMetric, number> = {
  stress: 10,
  periods: 2,
  full_probability: 10,
}

interface AxisDomain {
  min: number
  max: number
  step: number
  ticks: number[]
}

// 把任意正数取整到 1/2/5×10^n 的“好看”量级。
function niceStep(rough: number): number {
  if (!Number.isFinite(rough) || rough <= 0) return 1
  const exponent = Math.floor(Math.log10(rough))
  const magnitude = Math.pow(10, exponent)
  const fraction = rough / magnitude
  if (fraction <= 1) return magnitude
  if (fraction <= 2) return 2 * magnitude
  if (fraction <= 5) return 5 * magnitude
  return 10 * magnitude
}

function nextNiceStep(step: number): number {
  const exponent = Math.floor(Math.log10(step))
  const magnitude = Math.pow(10, exponent)
  const fraction = step / magnitude
  if (fraction < 1.5) return 2 * magnitude
  if (fraction < 3.5) return 5 * magnitude
  return 10 * magnitude
}

function previousNiceStep(step: number): number {
  const exponent = Math.floor(Math.log10(step))
  const magnitude = Math.pow(10, exponent)
  const fraction = step / magnitude
  if (fraction > 3.5) return 2 * magnitude
  if (fraction > 1.5) return magnitude
  return 5 * Math.pow(10, exponent - 1)
}

function roundToStep(value: number, step: number): number {
  const rounded = Math.round(value / step) * step
  // 消除 -0 与浮点尾差，保证刻度值有限且稳定。
  return Math.abs(rounded) < step * 1e-6 ? 0 : rounded
}

function buildAxisTicks(
  lo: number,
  hi: number,
  step: number,
  ceiling: number | null,
): number[] {
  if (!Number.isFinite(step) || step <= 0) return [AXIS_FLOOR, AXIS_FLOOR + 1]
  let start = Math.floor(lo / step + 1e-9) * step
  let end = Math.ceil(hi / step - 1e-9) * step
  if (start < AXIS_FLOOR) start = AXIS_FLOOR
  if (ceiling !== null && end > ceiling) end = ceiling
  if (!(end > start)) {
    end = start + step
    if (ceiling !== null && end > ceiling) end = ceiling
  }
  const intervals = Math.max(1, Math.round((end - start) / step))
  const ticks: number[] = []
  for (let index = 0; index <= intervals; index += 1) {
    ticks.push(roundToStep(start + index * step, step))
  }
  return ticks
}

// 在 1/2/5 步长序列中挑选能产生 4–5 个刻度（否则最接近 5 个）的方案。
function chooseAxisTicks(
  lo: number,
  hi: number,
  ceiling: number | null,
): { step: number; ticks: number[] } {
  const rough = (hi - lo) / 4
  let step = previousNiceStep(previousNiceStep(niceStep(rough)))
  let bestStep = step
  let bestTicks = buildAxisTicks(lo, hi, step, ceiling)
  let bestDiff = Math.abs(bestTicks.length - 5) + (bestTicks.length < 3 ? 10 : 0)
  for (let attempt = 0; attempt < 8; attempt += 1) {
    step = nextNiceStep(step)
    const ticks = buildAxisTicks(lo, hi, step, ceiling)
    if (ticks.length >= 4 && ticks.length <= 5) {
      return { step, ticks }
    }
    const diff = Math.abs(ticks.length - 5) + (ticks.length < 3 ? 10 : 0)
    if (diff < bestDiff) {
      bestStep = step
      bestTicks = ticks
      bestDiff = diff
    }
  }
  return { step: bestStep, ticks: bestTicks }
}

// 按轴所属统计量的可见值计算自适应域：边界留白 + 好看的步长。
// 概率轴限制在 0–100%，压力/课时下限不低于 0。
function computeAxisDomain(values: number[], metric: PlanSeriesMetric): AxisDomain {
  const ceiling = metric === 'full_probability' ? PROBABILITY_CEILING : null
  const minSpan = MIN_SPAN[metric]
  let dataMin = Infinity
  let dataMax = -Infinity
  values.forEach((value) => {
    if (!Number.isFinite(value)) return
    if (value < dataMin) dataMin = value
    if (value > dataMax) dataMax = value
  })
  const hasData = Number.isFinite(dataMin) && Number.isFinite(dataMax)

  let lo = hasData ? dataMin : AXIS_FLOOR
  let hi = hasData ? dataMax : minSpan
  if (hi - lo < minSpan) {
    const middle = (lo + hi) / 2
    lo = middle - minSpan / 2
    hi = middle + minSpan / 2
  }

  const padding = (hi - lo) * 0.1
  lo = Math.max(AXIS_FLOOR, lo - padding)
  hi += padding
  if (ceiling !== null) hi = Math.min(ceiling, hi)

  if (hi - lo < minSpan) {
    if (lo <= AXIS_FLOOR) {
      hi = ceiling === null ? AXIS_FLOOR + minSpan : Math.min(ceiling, AXIS_FLOOR + minSpan)
    } else if (ceiling !== null && hi >= ceiling) {
      lo = Math.max(AXIS_FLOOR, ceiling - minSpan)
    }
  }
  if (!(hi > lo)) {
    lo = AXIS_FLOOR
    hi = ceiling === null ? AXIS_FLOOR + minSpan : ceiling
  }

  const { step, ticks } = chooseAxisTicks(lo, hi, ceiling)
  const finiteTicks = ticks.filter((tick) => Number.isFinite(tick))
  const safeTicks = finiteTicks.length >= 2 ? finiteTicks : [lo, hi]
  return {
    min: safeTicks[0],
    max: safeTicks[safeTicks.length - 1],
    step,
    ticks: safeTicks,
  }
}

function formatAxisTick(value: number): string {
  const rounded = Math.abs(value) < 1e-9 ? 0 : Math.round(value * 10) / 10
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1)
}

function PlanStatsChart({
  planId,
  emptyPlan,
  data,
  loading,
  error,
}: {
  planId: string | null
  emptyPlan: boolean
  data?: PlanSeriesResponse
  loading: boolean
  error: unknown
}) {
  const [chartType, setChartType] = useState<'line' | 'bar'>('line')
  const [selections, setSelections] = useState<SeriesSelection[]>([DEFAULT_SELECTION])
  const [draftDay, setDraftDay] = useState<PlanSeriesDay>('all')
  const [draftPeriod, setDraftPeriod] = useState<PlanSeriesPeriod>('all')
  const [draftMetric, setDraftMetric] = useState<PlanSeriesMetric>('stress')
  const [note, setNote] = useState<string | null>(null)
  const [hoverIndex, setHoverIndex] = useState<number | null>(null)
  const svgRef = useRef<SVGSVGElement | null>(null)

  // 切换计划时重置曲线选择，避免沿用上一份计划的维度状态。
  useEffect(() => {
    setSelections([DEFAULT_SELECTION])
    setChartType('line')
    setNote(null)
    setHoverIndex(null)
  }, [planId])

  const seriesMap = useMemo(() => {
    const map = new Map<string, PlanSeries>()
    data?.series.forEach((series) => map.set(selectionKey(series), series))
    return map
  }, [data])

  const weeks = data?.weeks ?? []
  const count = weeks.length
  const metrics = Array.from(new Set(selections.map((item) => item.metric)))
  const leftMetric = metrics[0]
  const rightMetric = metrics[1]
  const dual = Boolean(rightMetric)

  const padRight = dual ? 60 : 18
  const plotWidth = CHART_WIDTH - CHART_PAD_LEFT - padRight
  const plotHeight = CHART_HEIGHT - CHART_PAD_TOP - CHART_PAD_BOTTOM
  const plotRight = CHART_WIDTH - padRight
  const groupWidth = count > 0 ? plotWidth / count : plotWidth

  // 汇总某一统计量在全部可见序列上的取值（概率转为百分比显示值）。
  const metricValues = (metric: PlanSeriesMetric | undefined): number[] => {
    if (!metric) return []
    const result: number[] = []
    selections.forEach((selection) => {
      if (selection.metric !== metric) return
      const series = seriesMap.get(selectionKey(selection))
      if (!series) return
      series.values.slice(0, count).forEach((raw) => {
        const value = scaledValue(metric, raw)
        if (Number.isFinite(value)) result.push(value)
      })
    })
    return result
  }

  // 左右两轴各自按所属统计量独立计算量程。
  const leftDomain = leftMetric ? computeAxisDomain(metricValues(leftMetric), leftMetric) : null
  const rightDomain =
    dual && rightMetric ? computeAxisDomain(metricValues(rightMetric), rightMetric) : null

  const xCenter = (index: number) => CHART_PAD_LEFT + groupWidth * (index + 0.5)
  const yForDomain = (domain: AxisDomain | null, value: number): number => {
    if (!domain) return CHART_PAD_TOP + plotHeight / 2
    const span = domain.max - domain.min
    const ratio = span > 0 ? (value - domain.min) / span : 0.5
    const clamped = Math.min(1, Math.max(0, Number.isFinite(ratio) ? ratio : 0.5))
    return CHART_PAD_TOP + plotHeight * (1 - clamped)
  }
  const yFor = (raw: number, metric: PlanSeriesMetric) =>
    yForDomain(metric === rightMetric ? rightDomain ?? leftDomain : leftDomain, scaledValue(metric, raw))

  const xTickIndices = useMemo(() => {
    if (count === 0) return [] as number[]
    const indexes = new Set<number>()
    const step = Math.max(1, Math.ceil(count / 6))
    for (let index = 0; index < count; index += step) indexes.add(index)
    indexes.add(count - 1)
    return Array.from(indexes).sort((a, b) => a - b)
  }, [count])

  const handleMove = (event: ReactMouseEvent<HTMLDivElement>) => {
    const svg = svgRef.current
    if (!svg || count === 0) return
    const rect = svg.getBoundingClientRect()
    if (!rect.width) return
    const xView = ((event.clientX - rect.left) / rect.width) * CHART_WIDTH
    if (xView < CHART_PAD_LEFT || xView > CHART_WIDTH - padRight) {
      setHoverIndex(null)
      return
    }
    const index = Math.max(
      0,
      Math.min(count - 1, Math.floor((xView - CHART_PAD_LEFT) / groupWidth)),
    )
    setHoverIndex(index)
  }

  const addSeries = () => {
    const next: SeriesSelection = { day: draftDay, period: draftPeriod, metric: draftMetric }
    if (selections.length >= 4) {
      setNote('最多同时对比 4 条曲线。')
      return
    }
    const metricTypes = new Set(selections.map((item) => item.metric))
    if (!metricTypes.has(next.metric) && metricTypes.size >= 2) {
      setNote('最多同时展示两类统计量，请先删除一条不同指标的曲线。')
      return
    }
    if (selections.some((item) => selectionKey(item) === selectionKey(next))) {
      setNote('这条组合已经在图里了。')
      return
    }
    setSelections([...selections, next])
    setNote(null)
  }

  const removeSeries = (index: number) => {
    if (selections.length <= 1) {
      setNote('至少保留一条曲线。')
      return
    }
    setSelections(selections.filter((_, itemIndex) => itemIndex !== index))
    setNote(null)
  }

  const errorMessage = error instanceof Error ? error.message : error ? String(error) : null
  const unauthorized = error instanceof ApiError && error.status === 401

  let chartContent
  if (!planId) {
    chartContent = <div className="chart-empty">选择计划后查看每周统计。</div>
  } else if (loading) {
    chartContent = <div className="chart-empty">统计序列计算中…</div>
  } else if (errorMessage) {
    chartContent = (
      <div className="chart-empty">
        {unauthorized
          ? '统计图需要登录教务后才能使用；计划页其他功能不受影响。登录后可重新查看。'
          : `统计图加载失败：${errorMessage}`}
      </div>
    )
  } else if (count === 0) {
    chartContent = <div className="chart-empty">该计划暂无可用的周次数据。</div>
  } else if (selections.length === 0) {
    chartContent = <div className="chart-empty">添加一条曲线开始对比。</div>
  } else {
    chartContent = (
      <div className="chart-wrap">
        <div className="chart-inner" onMouseMove={handleMove} onMouseLeave={() => setHoverIndex(null)}>
          <svg
            ref={svgRef}
            className="stats-chart"
            viewBox={`0 0 ${CHART_WIDTH} ${CHART_HEIGHT}`}
            role="img"
            aria-label="每周统计变化图"
          >
            {leftDomain?.ticks.map((tick) => {
              const y = yForDomain(leftDomain, tick)
              return (
                <g key={`left-tick-${tick}`}>
                  <line className="grid-line" x1={CHART_PAD_LEFT} y1={y} x2={plotRight} y2={y} />
                  <text className="axis-text" x={CHART_PAD_LEFT - 7} y={y + 3} textAnchor="end">
                    {formatAxisTick(tick)}
                  </text>
                </g>
              )
            })}
            {dual &&
              rightDomain?.ticks.map((tick) => (
                <text
                  key={`right-tick-${tick}`}
                  className="axis-text"
                  x={plotRight + 7}
                  y={yForDomain(rightDomain, tick) + 3}
                  textAnchor="start"
                >
                  {formatAxisTick(tick)}
                </text>
              ))}

            {xTickIndices.map((index) => (
              <text
                key={`week-${index}`}
                className="axis-text"
                x={xCenter(index)}
                y={CHART_HEIGHT - 10}
                textAnchor="middle"
              >
                {weeks[index]}
              </text>
            ))}
            <text className="axis-text" x={plotRight} y={CHART_HEIGHT - 10} textAnchor="end">
              周
            </text>

            <line
              className="axis-line"
              x1={CHART_PAD_LEFT}
              y1={CHART_PAD_TOP}
              x2={CHART_PAD_LEFT}
              y2={CHART_PAD_TOP + plotHeight}
            />
            <line
              className="axis-line"
              x1={CHART_PAD_LEFT}
              y1={CHART_PAD_TOP + plotHeight}
              x2={plotRight}
              y2={CHART_PAD_TOP + plotHeight}
            />
            {dual && (
              <line
                className="axis-line"
                x1={plotRight}
                y1={CHART_PAD_TOP}
                x2={plotRight}
                y2={CHART_PAD_TOP + plotHeight}
              />
            )}

            {leftMetric && (
              <text className="axis-title" x={CHART_PAD_LEFT} y={CHART_PAD_TOP - 10} textAnchor="start">
                {METRIC_META[leftMetric].label}
              </text>
            )}
            {dual && rightMetric && (
              <text className="axis-title" x={plotRight} y={CHART_PAD_TOP - 10} textAnchor="end">
                {METRIC_META[rightMetric].label}
              </text>
            )}

            {chartType === 'line'
              ? selections.map((selection, index) => {
                const series = seriesMap.get(selectionKey(selection))
                if (!series) return null
                const color = SERIES_COLORS[index % SERIES_COLORS.length]
                const values = series.values.slice(0, count)
                const points = values
                  .map(
                    (value, valueIndex) =>
                      `${xCenter(valueIndex).toFixed(1)},${yFor(value, selection.metric).toFixed(1)}`,
                  )
                  .join(' ')
                return (
                  <g key={`line-${selectionKey(selection)}`}>
                    <polyline className="series-line" stroke={color} points={points} />
                    {values.map((value, valueIndex) => (
                      <circle
                        key={`dot-${selectionKey(selection)}-${valueIndex}`}
                        className="series-dot"
                        stroke={color}
                        cx={xCenter(valueIndex).toFixed(1)}
                        cy={yFor(value, selection.metric).toFixed(1)}
                        r={2}
                      />
                    ))}
                  </g>
                )
              })
              : (() => {
                const barWidth = Math.max(2, (groupWidth * 0.74) / Math.max(1, selections.length))
                return selections.map((selection, index) => {
                  const series = seriesMap.get(selectionKey(selection))
                  if (!series) return null
                  const color = SERIES_COLORS[index % SERIES_COLORS.length]
                  return series.values.slice(0, count).map((value, valueIndex) => {
                    const x =
                      CHART_PAD_LEFT +
                      groupWidth * valueIndex +
                      groupWidth * 0.13 +
                      index * barWidth
                    const y = yFor(value, selection.metric)
                    return (
                      <rect
                        key={`bar-${selectionKey(selection)}-${valueIndex}`}
                        className="bar"
                        fill={color}
                        x={x.toFixed(1)}
                        y={y.toFixed(1)}
                        width={Math.max(2, barWidth - 1.5).toFixed(1)}
                        height={(CHART_PAD_TOP + plotHeight - y).toFixed(1)}
                        rx={2}
                      />
                    )
                  })
                })
              })()}

            {hoverIndex !== null && (
              <line
                className="guide"
                x1={xCenter(hoverIndex)}
                y1={CHART_PAD_TOP}
                x2={xCenter(hoverIndex)}
                y2={CHART_PAD_TOP + plotHeight}
                style={{ opacity: 1 }}
              />
            )}
          </svg>

          {hoverIndex !== null && (
            <div
              className="chart-tooltip"
              style={{ left: `${(xCenter(hoverIndex) / CHART_WIDTH) * 100}%` }}
            >
              <strong>第 {weeks[hoverIndex]} 周</strong>
              {selections.map((selection, index) => {
                const series = seriesMap.get(selectionKey(selection))
                if (!series) return null
                return (
                  <div className="tt-row" key={`tt-${selectionKey(selection)}`}>
                    <i style={{ background: SERIES_COLORS[index % SERIES_COLORS.length] }} />
                    {selectionLabel(selection)}
                    <b>{formatMetricValue(selection.metric, series.values[hoverIndex] ?? 0)}</b>
                  </div>
                )
              })}
            </div>
          )}
        </div>
      </div>
    )
  }

  return (
    <>
      <div className="card-head">
        <div>
          <h2>数据统计</h2>
          <p className="card-sub">选择日、时段与统计量，对比每周变化；可叠加多条曲线</p>
        </div>
        <div className="segmented small" role="group" aria-label="图表类型">
          <button
            type="button"
            className={chartType === 'line' ? 'active' : ''}
            onClick={() => setChartType('line')}
          >
            折线
          </button>
          <button
            type="button"
            className={chartType === 'bar' ? 'active' : ''}
            onClick={() => setChartType('bar')}
          >
            柱状
          </button>
        </div>
      </div>

      <div className="chart-controls">
        <label className="select-field">
          <span>日</span>
          <select value={draftDay} onChange={(event) => setDraftDay(event.target.value as PlanSeriesDay)}>
            {DAY_OPTIONS.map((day) => (
              <option key={day} value={day}>{DAY_LABEL[day]}</option>
            ))}
          </select>
        </label>
        <label className="select-field">
          <span>时段</span>
          <select
            value={draftPeriod}
            onChange={(event) => setDraftPeriod(event.target.value as PlanSeriesPeriod)}
          >
            {PERIOD_OPTIONS.map((period) => (
              <option key={period} value={period}>{PERIOD_LABEL[period]}</option>
            ))}
          </select>
        </label>
        <label className="select-field">
          <span>统计量</span>
          <select
            value={draftMetric}
            onChange={(event) => setDraftMetric(event.target.value as PlanSeriesMetric)}
          >
            {METRIC_OPTIONS.map((metric) => (
              <option key={metric} value={metric}>{METRIC_META[metric].label}</option>
            ))}
          </select>
        </label>
        <button type="button" className="btn tonal sm" onClick={addSeries}>
          ＋ 添加曲线
        </button>
      </div>

      {note && <p className="chart-note">{note}</p>}

      {emptyPlan && (
        <p className="note">当前计划还没有课程，统计值均为 0；从侧栏添加课程后曲线会更新。</p>
      )}

      <div className="chart-legend">
        {selections.map((selection, index) => (
          <span className="legend-item" key={`legend-${selectionKey(selection)}`}>
            <i style={{ background: SERIES_COLORS[index % SERIES_COLORS.length] }} />
            {selectionLabel(selection)}
            {dual && (
              <span className="legend-axis">
                {selection.metric === leftMetric ? '左' : '右'}
              </span>
            )}
            <button
              type="button"
              onClick={() => removeSeries(index)}
              aria-label="移除这条曲线"
            >
              ×
            </button>
          </span>
        ))}
      </div>

      {chartContent}

      <p className="note">
        左、右纵轴分别对应最多两类统计量；悬停可查看每周原始数值，窄屏可左右滑动图表。
        压力与课时来自计划项确定性计算，满课概率为各时段覆盖概率的乘积近似。
      </p>
    </>
  )
}

// ── 页面 ─────────────────────────────────────────────────

export default function PlansPage() {
  const [selectedPlanId, setSelectedPlanId] = useState<string | null>(null)
  const [keyword, setKeyword] = useState('')
  const [searchTerm, setSearchTerm] = useState('')
  const [message, setMessage] = useState<{ kind: 'error' | 'info'; text: string } | null>(null)
  const [newPlanName, setNewPlanName] = useState('')
  const [renaming, setRenaming] = useState(false)
  const [renameValue, setRenameValue] = useState('')
  const [oneClickConfirmOpen, setOneClickConfirmOpen] = useState(false)
  const [captchaCode, setCaptchaCode] = useState('')
  const [detailCourse, setDetailCourse] = useState<PlanItem | null>(null)
  const [constantPrompt, setConstantPrompt] = useState<'bootstrap' | 'update' | null>(null)
  const [constantPromptError, setConstantPromptError] = useState<string | null>(null)
  const [cleanupOpen, setCleanupOpen] = useState(false)
  const bootstrapIgnoredRef = useRef(false)
  const updateIgnoredRef = useRef(false)
  const oneClick = useOneClickSelect()

  const plansQuery = usePlans()
  const plans = useMemo(
    () => (plansQuery.data ?? []).filter((item) => normalizeKind(item) !== 'constant'),
    [plansQuery.data],
  )
  const planQuery = usePlan(selectedPlanId)
  const plan = planQuery.data
  const analysisQuery = usePlanAnalysis(selectedPlanId)
  const analysis = analysisQuery.data
  const seriesQuery = usePlanSeries(selectedPlanId)
  const versionsQuery = usePlanVersions(selectedPlanId)
  const versions = useMemo(() => versionsQuery.data ?? [], [versionsQuery.data])
  const settingsQuery = usePlanSettings()
  const settings = settingsQuery.data

  const constantSummaryQuery = useConstantPlanSummary()
  const constantSummary = constantSummaryQuery.data ?? null
  const constantStatusQuery = useConstantPlanStatus()
  const constantStatus = constantStatusQuery.data
  const constantMissing = constantStatus?.missing_from_schedule ?? []

  const createPlanMutation = useCreatePlan()
  const renamePlanMutation = useRenamePlan()
  const deletePlanMutation = useDeletePlan()
  const duplicatePlanMutation = useDuplicatePlan()
  const addItemMutation = useAddPlanItem()
  const removeItemMutation = useRemovePlanItem()
  const patchItemMutation = usePatchPlanItem()
  const restoreVersionMutation = useRestorePlanVersion()
  const bootstrapConstantMutation = useBootstrapConstantPlan()
  const dismissConstantBootstrapMutation = useDismissConstantBootstrap()
  const dismissConstantUpdateMutation = useDismissConstantUpdate()
  const syncConstantMutation = useSyncConstantPlan()
  const cleanupTemporaryMutation = useCleanupTemporaryPlans()
  const updatePlanKindMutation = useUpdatePlanKind()

  const showError = (error: unknown, fallback: string) => {
    setMessage({ kind: 'error', text: error instanceof Error ? error.message : fallback })
  }

  // 计划列表 / 恒定摘要变化时保持有效选中：优先普通方案，其次恒定课表。
  // 新建、建立恒定等操作后列表尚未刷新时先等待，避免覆盖刚选中的 id。
  const selectionPending = plansQuery.isFetching || constantSummaryQuery.isFetching
  useEffect(() => {
    const selectedIsEditable = plans.some((item) => item.id === selectedPlanId)
    const selectedIsConstant = Boolean(constantSummary && constantSummary.id === selectedPlanId)
    if (selectedIsEditable || selectedIsConstant) return
    if (selectedPlanId && selectionPending) return
    if (plans.length > 0) {
      setSelectedPlanId(plans[0].id)
    } else if (constantSummary) {
      setSelectedPlanId(constantSummary.id)
    } else {
      setSelectedPlanId(null)
    }
  }, [plans, constantSummary, selectedPlanId, selectionPending])

  // 关键词防抖
  useEffect(() => {
    const timer = setTimeout(() => setSearchTerm(keyword.trim()), 350)
    return () => clearTimeout(timer)
  }, [keyword])

  // 切换计划后清空上一份一键选课预检与结果；运行中不打断队列。
  const resetOneClick = oneClick.reset
  useEffect(() => {
    setOneClickConfirmOpen(false)
    resetOneClick()
  }, [selectedPlanId, resetOneClick])

  // 每次出现新验证码（含重试刷新）时清空输入框。
  const oneClickCaptcha = oneClick.captcha
  useEffect(() => {
    setCaptchaCode('')
  }, [oneClickCaptcha])

  const searchQuery = useCourses(
    { mode: 'free', keyword: searchTerm, page_size: 20, skip_enrollments: true },
    { enabled: searchTerm.length >= 2 },
  )
  const searchResults = searchQuery.data?.data?.items ?? []

  const temporaryPlans = useMemo(
    () => plans.filter((item) => normalizeKind(item) === 'temporary'),
    [plans],
  )
  const candidatePlans = useMemo(
    () => plans.filter((item) => normalizeKind(item) === 'candidate'),
    [plans],
  )
  const selectedConstant = Boolean(
    constantSummary && selectedPlanId === constantSummary.id,
  )
  const selectedPlanSummary = plans.find((item) => item.id === selectedPlanId)
  const selectedKind: PlanKind = selectedConstant
    ? 'constant'
    : normalizeKind(selectedPlanSummary ?? plan)
  const constantEmpty = !constantSummary || constantSummary.item_count === 0
  const constantQueriesLoading = constantSummaryQuery.isLoading || constantStatusQuery.isLoading

  // 只对「未被本进程忽略」的两种情况自动询问；教务不可用时不弹 bootstrap。
  const shouldOfferBootstrap = Boolean(
    constantStatus &&
      constantStatus.needs_bootstrap &&
      constantStatus.schedule_available &&
      constantEmpty &&
      !constantQueriesLoading &&
      !bootstrapIgnoredRef.current,
  )
  const shouldOfferUpdate = Boolean(
    constantStatus &&
      constantStatus.schedule_available &&
      constantMissing.length > 0 &&
      !constantStatus.dismissed &&
      !constantQueriesLoading &&
      !updateIgnoredRef.current,
  )

  // 打开恒定课表询问前，让位于一键选课 / 清理确认等已有弹窗。
  useEffect(() => {
    if (constantPrompt) return
    if (cleanupOpen || oneClickConfirmOpen || oneClick.captcha) return
    if (shouldOfferBootstrap) {
      setConstantPromptError(null)
      setConstantPrompt('bootstrap')
      return
    }
    if (shouldOfferUpdate) {
      setConstantPromptError(null)
      setConstantPrompt('update')
    }
  }, [
    constantPrompt,
    cleanupOpen,
    oneClickConfirmOpen,
    oneClick.captcha,
    shouldOfferBootstrap,
    shouldOfferUpdate,
  ])

  const itemByKey = useMemo(() => {
    const map = new Map<string, PlanItem>()
    plan?.items.forEach((item) => map.set(`${item.course_code}/${item.seq_code}`, item))
    return map
  }, [plan])

  const conflictKeys = useMemo(() => {
    const keys = new Set<string>()
    analysis?.conflicts.forEach((conflict) => {
      keys.add(conflict.course_a)
      keys.add(conflict.course_b)
    })
    return keys
  }, [analysis])

  const courseMeta = (course: GridCourse) => {
    const item = itemByKey.get(`${course.course_code}/${course.seq_code ?? ''}`)
    if (!item) return undefined
    const tags: string[] = []
    if (item.constant) tags.push('恒定')
    tags.push(SOURCE_LABELS[item.source])
    if (item.locked) tags.push('锁定')
    if (item.required) tags.push('必选')
    return { tags }
  }

  const handleGridClick = (course: GridCourse) => {
    const item = itemByKey.get(`${course.course_code}/${course.seq_code ?? ''}`)
    setDetailCourse(item ?? null)
  }

  // ── 计划操作 ──

  const handleCreatePlan = () => {
    const name = newPlanName.trim()
    if (!name) {
      setMessage({ kind: 'error', text: '请输入计划名称' })
      return
    }
    createPlanMutation.mutate(
      { name },
      {
        onSuccess: (created) => {
          setNewPlanName('')
          setSelectedPlanId(created.id)
          const constantCount = created.items.filter((item) => item.constant).length
          setMessage({
            kind: 'info',
            text: constantCount > 0
              ? `已创建计划「${created.name}」，自动带入 ${constantCount} 门恒定课程`
              : `已创建计划「${created.name}」`,
          })
        },
        onError: (error) => showError(error, '新建模拟课表失败'),
      },
    )
  }

  const startRename = () => {
    if (!plan) return
    setRenameValue(plan.name)
    setRenaming(true)
  }

  const handleRename = () => {
    if (!plan) return
    const name = renameValue.trim()
    if (!name) {
      setMessage({ kind: 'error', text: '名称不能为空' })
      return
    }
    renamePlanMutation.mutate(
      { planId: plan.id, name },
      {
        onSuccess: () => {
          setRenaming(false)
          setMessage({ kind: 'info', text: '已重命名计划' })
        },
        onError: (error) => showError(error, '重命名失败'),
      },
    )
  }

  const handleDelete = () => {
    if (!plan) return
    if (!window.confirm(`确定删除计划「${plan.name}」？此操作不可撤销。`)) return
    deletePlanMutation.mutate(plan.id, {
      onSuccess: () => {
        setSelectedPlanId(null)
        setMessage({ kind: 'info', text: '已删除计划' })
      },
      onError: (error) => showError(error, '删除失败'),
    })
  }

  const handleDuplicate = () => {
    if (!plan) return
    duplicatePlanMutation.mutate(plan.id, {
      onSuccess: (copy) => {
        setSelectedPlanId(copy.id)
        setMessage({ kind: 'info', text: `已复制为「${copy.name}」` })
      },
      onError: (error) => showError(error, '复制失败'),
    })
  }

  // ── 课程项操作 ──

  const handleAddCourse = (course: CourseInfo, force = false) => {
    if (!selectedPlanId) {
      setMessage({ kind: 'error', text: '请先选择或新建计划' })
      return
    }
    addItemMutation.mutate(
      {
        planId: selectedPlanId,
        courseCode: course.course_code,
        seqCode: course.seq_code,
        force,
      },
      {
        onSuccess: () =>
          setMessage({
            kind: 'info',
            text: force ? `已强制加入「${course.name}」` : `已加入「${course.name}」`,
          }),
        onError: (error) => {
          const text = error instanceof Error ? error.message : '加入课程失败'
          const canForce =
            !force &&
            error instanceof ApiError &&
            error.status === 422 &&
            text.includes('不可选')
          if (canForce && window.confirm(`${text}\n\n是否强制加入？`)) {
            handleAddCourse(course, true)
            return
          }
          showError(error, '加入课程失败')
        },
      },
    )
  }

  const handleRemoveItem = (item: PlanItem) => {
    if (!selectedPlanId) return
    removeItemMutation.mutate(
      { planId: selectedPlanId, courseCode: item.course_code, seqCode: item.seq_code },
      {
        onSuccess: () => setMessage({ kind: 'info', text: `已移除「${item.name}」` }),
        onError: (error) => showError(error, '移除课程失败'),
      },
    )
  }

  const handleToggleItem = (item: PlanItem, field: 'locked' | 'required' | 'forced') => {
    if (!selectedPlanId) return
    patchItemMutation.mutate(
      {
        planId: selectedPlanId,
        courseCode: item.course_code,
        seqCode: item.seq_code,
        patch: { [field]: !item[field] },
      },
      {
        onError: (error) => showError(error, '更新课程状态失败'),
      },
    )
  }

  // ── 版本历史 ──

  const handleRestoreVersion = (version: PlanVersionSummary) => {
    if (!selectedPlanId) return
    const when = new Date(version.created_at).toLocaleString()
    if (!window.confirm(`回滚到 ${when} 的版本？当前计划会被替换，回滚本身也会生成一条新版本。`)) {
      return
    }
    restoreVersionMutation.mutate(
      { planId: selectedPlanId, versionId: version.version_id },
      {
        onSuccess: () => setMessage({ kind: 'info', text: `已回滚到 ${when} 的版本` }),
        onError: (error) => showError(error, '回滚版本失败'),
      },
    )
  }

  // ── 恒定课表 / 临时课表 ──

  const closeConstantPrompt = () => {
    setConstantPrompt(null)
    setConstantPromptError(null)
  }

  const errorText = (error: unknown, fallback: string) =>
    error instanceof Error ? error.message : fallback

  const runBootstrapConstant = (inPrompt: boolean) => {
    setConstantPromptError(null)
    bootstrapConstantMutation.mutate(undefined, {
      onSuccess: (result) => {
        if (result.plan) {
          setSelectedPlanId(result.plan.id)
          setMessage({
            kind: 'info',
            text: `已建立恒定课表（${result.plan.items.length} 门课程）`,
          })
        } else {
          setMessage({
            kind: 'info',
            text: '教务已选课程为空，暂时无法建立恒定课表；可稍后重试。',
          })
        }
        if (inPrompt) closeConstantPrompt()
      },
      onError: (error) => {
        const text = error instanceof ApiError && error.status === 401
          ? '请先登录教务后再建立恒定课表。'
          : errorText(error, '建立恒定课表失败')
        if (inPrompt) {
          setConstantPromptError(text)
        } else {
          setMessage({ kind: 'error', text })
        }
      },
    })
  }

  const handleDismissBootstrap = () => {
    bootstrapIgnoredRef.current = true
    dismissConstantBootstrapMutation.mutate(undefined, {
      onSuccess: () => closeConstantPrompt(),
      onError: (error) => {
        bootstrapIgnoredRef.current = false
        setConstantPromptError(errorText(error, '忽略建立引导失败'))
      },
    })
  }

  const handleSyncConstant = () => {
    setConstantPromptError(null)
    syncConstantMutation.mutate(undefined, {
      onSuccess: (result) => {
        setMessage({
          kind: 'info',
          text: result.removed.length > 0
            ? `已按教务课表更新恒定课表，移除 ${result.removed.length} 门课程`
            : '恒定课表已是最新，无需更新',
        })
        closeConstantPrompt()
      },
      onError: (error) => setConstantPromptError(errorText(error, '同步恒定课表失败')),
    })
  }

  const handleDismissUpdate = () => {
    updateIgnoredRef.current = true
    dismissConstantUpdateMutation.mutate(undefined, {
      onSuccess: () => closeConstantPrompt(),
      onError: (error) => {
        updateIgnoredRef.current = false
        setConstantPromptError(errorText(error, '忽略更新失败'))
      },
    })
  }

  const handleCleanupTemporary = () => {
    cleanupTemporaryMutation.mutate(undefined, {
      onSuccess: (result) => {
        setCleanupOpen(false)
        if (selectedPlanId && result.plan_ids.includes(selectedPlanId)) {
          const fallback =
            constantSummary?.id ??
            candidatePlans.find((item) => !result.plan_ids.includes(item.id))?.id ??
            null
          setSelectedPlanId(fallback)
        }
        setMessage({
          kind: 'info',
          text: result.deleted > 0
            ? `已清理 ${result.deleted} 张临时课表`
            : '没有可清理的临时课表',
        })
      },
    })
  }

  const handleSetPlanKind = (kind: EditablePlanKind) => {
    if (!plan || selectedConstant || normalizeKind(plan) === kind) return
    updatePlanKindMutation.mutate(
      { planId: plan.id, kind },
      {
        onSuccess: () =>
          setMessage({
            kind: 'info',
            text: `已将「${plan.name}」设为${KIND_LABEL[kind]}课表`,
          }),
        onError: (error) => showError(error, '修改方案类型失败'),
      },
    )
  }

  // ── 一键选课 ──

  const oneClickCandidates = oneClick.preflight?.candidates ?? []
  const oneClickSkipped = oneClick.preflight?.skipped ?? []
  const oneClickFailed = oneClick.preflight?.failed ?? []
  const candidateEntries = preflightEntries(oneClickCandidates, 'candidate')
  const skippedEntries = preflightEntries(oneClickSkipped, 'skipped')
  const preflightFailedEntries = preflightEntries(oneClickFailed, 'preflight-failed')
  const submitFailedEntries = resultEntries(oneClick.results, 'failed')
  const successEntries = resultEntries(oneClick.results, 'success')
  const failedEntries = [...submitFailedEntries, ...preflightFailedEntries]

  const oneClickButtonLabel = oneClick.isRunning
    ? '运行中…'
    : oneClick.preflightLoading
      ? '预检中…'
      : '查看预检并开始'
  const oneClickDisabledReason = !selectedPlanId
    ? '请先选择计划；一键选课需要基于当前计划做只读预检。'
    : oneClick.isRunning
      ? '一键选课运行中，请等待结束或点击取消。'
      : oneClick.preflightLoading
        ? '正在执行只读预检…'
        : null

  const oneClickProgress = oneClickCandidates.length > 0
    ? Math.round((oneClick.results.length / oneClickCandidates.length) * 100)
    : 0

  const handleOpenOneClick = async () => {
    if (!selectedPlanId || oneClick.isRunning) return
    const result = await oneClick.runPreflight(selectedPlanId)
    if (!result) {
      setMessage({ kind: 'error', text: '一键选课预检失败，请确认已登录教务后重试。' })
      return
    }
    setOneClickConfirmOpen(true)
    if (result.candidates.length === 0) {
      setMessage({ kind: 'info', text: '预检完成：没有可提交的候选课程，请查看跳过与失败清单。' })
    }
  }

  const handleConfirmOneClick = () => {
    const candidates = oneClick.preflight?.candidates ?? []
    if (candidates.length === 0) return
    setOneClickConfirmOpen(false)
    setCaptchaCode('')
    void oneClick.start(candidates)
  }

  // ── 派生展示数据 ──

  const totalCredits = plan
    ? Math.round(plan.items.reduce((sum, item) => sum + item.credit, 0) * 10) / 10
    : null
  const conflictCount = analysis?.conflicts.length ?? null
  const freeDays = analysis
    ? analysis.days.filter((day) => day.expected_periods < 0.05).length
    : null
  const stressIndex = analysis && analysis.days.length > 0
    ? Math.round(analysis.days.reduce((sum, day) => sum + day.expected_stress, 0) / analysis.days.length)
    : null

  const detailConflict = detailCourse
    ? conflictKeys.has(`${detailCourse.course_code}/${detailCourse.seq_code}`)
    : false

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <p className="overline">模拟课表 · 仅本地分析，不提交教务</p>
          <h1>{plan ? plan.name : '模拟课表'}</h1>
          <p className="lede">
            基于当前课表与基本要求维护方案。可以增删课程、查看冲突与选中概率，统计图使用确定性周序列。
          </p>
        </div>
        <div className="head-actions">
          <button
            type="button"
            className="btn outline"
            onClick={handleDuplicate}
            disabled={!plan || duplicatePlanMutation.isPending}
          >
            复制
          </button>
          <button
            type="button"
            className="btn primary"
            onClick={handleOpenOneClick}
            disabled={!selectedPlanId || oneClick.isRunning || oneClick.preflightLoading}
          >
            {oneClick.isRunning ? '运行中…' : oneClick.preflightLoading ? '预检中…' : '一键选课'}
          </button>
        </div>
      </div>

      {/* 恒定课表置顶区：位于方案选择器上方，与普通方案共用编辑能力。 */}
      <section
        className={`card constant-panel${selectedConstant ? ' selected' : ''}`}
        role={constantSummary ? 'button' : undefined}
        tabIndex={constantSummary ? 0 : undefined}
        onClick={constantSummary ? () => setSelectedPlanId(constantSummary.id) : undefined}
        onKeyDown={constantSummary
          ? (event) => {
            if (event.key === 'Enter' || event.key === ' ') {
              event.preventDefault()
              setSelectedPlanId(constantSummary.id)
            }
          }
          : undefined}
        aria-label={constantSummary ? '选择恒定课表' : '恒定课表'}
      >
        <div className="constant-panel-main">
          <span className="constant-icon" aria-hidden="true">
            <svg viewBox="0 0 24 24" className="icon">
              <path d="M4 7l8-4 8 4-8 4-8-4Z" />
              <path d="M4 12l8 4 8-4" />
              <path d="M4 17l8 4 8-4" />
            </svg>
          </span>
          <div className="constant-copy">
            <div className="constant-title">
              恒定课表
              <em className="tag blue">恒定</em>
              {selectedConstant && <em className="tag success">当前编辑</em>}
            </div>
            <p className="card-sub">
              以教务已选课程建立的基线；新方案会自动带入，Agent 只读。
            </p>
          </div>
        </div>
        <div className="constant-panel-meta">
          {constantSummaryQuery.isLoading ? (
            <span className="muted">加载恒定课表…</span>
          ) : constantSummary ? (
            <>
              <span className="constant-count">
                <strong>{constantSummary.item_count}</strong> 门 ·{' '}
                {constantSummary.total_credit} 学分
              </span>
              {!selectedConstant && <span className="muted">点击编辑</span>}
            </>
          ) : (
            <button
              type="button"
              className="btn outline sm"
              onClick={(event) => {
                event.stopPropagation()
                runBootstrapConstant(false)
              }}
              disabled={bootstrapConstantMutation.isPending}
            >
              {bootstrapConstantMutation.isPending ? '建立中…' : '以教务已选课程建立'}
            </button>
          )}
          {!constantSummaryQuery.isLoading && constantSummary && constantEmpty && (
            <button
              type="button"
              className="btn outline sm"
              onClick={(event) => {
                event.stopPropagation()
                runBootstrapConstant(false)
              }}
              disabled={bootstrapConstantMutation.isPending}
            >
              {bootstrapConstantMutation.isPending ? '建立中…' : '用教务课程填充'}
            </button>
          )}
        </div>
      </section>
      {constantStatus &&
        !constantQueriesLoading &&
        !constantStatus.schedule_available && (
        <p className="constant-panel-hint">
          {constantSummary
            ? '当前未登录教务或课表暂不可用，暂时无法检查恒定课程是否缺失。'
            : '当前未登录教务或课表暂不可用；登录后可建立恒定课表。'}
        </p>
      )}

      <div className="plans-toolbar">
        <div className="plans-toolbar-main">
          <label className="select-field plan-picker">
            <span>方案</span>
            <select
              value={selectedPlanId ?? ''}
              onChange={(event) => setSelectedPlanId(event.target.value || null)}
              disabled={plansQuery.isLoading || oneClick.isRunning}
            >
              {selectedConstant && constantSummary && (
                <option value={constantSummary.id} disabled>
                  恒定课表（编辑中）
                </option>
              )}
              {selectedPlanId &&
                !selectedConstant &&
                !plans.some((item) => item.id === selectedPlanId) && (
                  <option value={selectedPlanId}>方案加载中…</option>
                )}
              {plans.length === 0 && !selectedConstant && <option value="">暂无方案</option>}
              {plans.map((summary) => (
                <option key={summary.id} value={summary.id}>
                  {planOptionLabel(summary)}
                </option>
              ))}
            </select>
          </label>
          {selectedPlanId && (
            <em className={KIND_TAG_CLASS[selectedKind]}>{KIND_LABEL[selectedKind]}</em>
          )}
          {!selectedConstant && plan && normalizeKind(plan) !== 'constant' && (
            <div className="plan-kind-switch">
              <span className="plan-kind-label">类型</span>
              <div className="segmented small" role="group" aria-label="方案类型">
                <button
                  type="button"
                  className={normalizeKind(plan) === 'temporary' ? 'active' : ''}
                  onClick={() => handleSetPlanKind('temporary')}
                  aria-label="设为临时课表"
                  title="设为临时课表"
                  disabled={
                    updatePlanKindMutation.isPending || normalizeKind(plan) === 'temporary'
                  }
                >
                  临时
                </button>
                <button
                  type="button"
                  className={normalizeKind(plan) === 'candidate' ? 'active' : ''}
                  onClick={() => handleSetPlanKind('candidate')}
                  aria-label="设为候选课表"
                  title="设为候选课表"
                  disabled={
                    updatePlanKindMutation.isPending || normalizeKind(plan) === 'candidate'
                  }
                >
                  候选
                </button>
              </div>
            </div>
          )}
        </div>
        {temporaryPlans.length > 0 && (
          <button
            type="button"
            className="btn ghost danger sm"
            onClick={() => {
              cleanupTemporaryMutation.reset()
              setCleanupOpen(true)
            }}
          >
            清理临时课表（{temporaryPlans.length}）
          </button>
        )}
      </div>

      {message && <div className={`plan-message ${message.kind}`}>{message.text}</div>}

      <div className="summary-strip">
        <div><span>课程</span><strong>{plan ? plan.items.length : '—'}</strong></div>
        <div><span>学分</span><strong>{totalCredits ?? '—'}</strong></div>
        <div>
          <span>冲突</span>
          <strong className={conflictCount ? 'danger-text' : undefined}>
            {conflictCount === null ? '—' : `${conflictCount} 处`}
          </strong>
        </div>
        <div><span>自由日</span><strong>{freeDays === null ? '—' : `${freeDays} 天`}</strong></div>
        <div>
          <span>压力指数</span>
          <strong>{stressIndex === null ? '—' : <>{stressIndex} <em>/100</em></>}</strong>
        </div>
      </div>

      <div className="plan-layout">
        <div className="plan-main">
          <section className="card">
            <div className="card-head">
              <div>
                <h2>课表预览</h2>
                <p className="card-sub">
                  {conflictCount
                    ? `存在 ${conflictCount} 处时间冲突`
                    : '当前方案没有时间冲突'}
                </p>
              </div>
              <div className="legend">
                <span><i className="dot blue" />可选课程</span>
                <span><i className="dot green" />真实课表</span>
                <span><i className="dot amber" />手动</span>
                <span><i className="dot red" />冲突</span>
              </div>
            </div>
            {planQuery.isLoading && <div className="empty-state">加载计划中…</div>}
            {planQuery.error && (
              <div className="plan-message error">
                {planQuery.error instanceof Error ? planQuery.error.message : '计划加载失败'}
              </div>
            )}
            {plan && plan.items.length === 0 && (
              <div className="empty-state">当前计划为空，从右侧搜索课程加入，或新建一张计划。</div>
            )}
            {plan && plan.items.length > 0 && (
              <ScheduleGrid
                courses={plan.items}
                conflictKeys={conflictKeys}
                courseMeta={courseMeta}
                onCourseClick={handleGridClick}
              />
            )}
            {!plan && !planQuery.isLoading && plans.length === 0 && (
              <div className="empty-state">还没有任何模拟课表，请在右侧新建计划。</div>
            )}
          </section>

          <section className="card stats-card">
            <PlanStatsChart
              planId={selectedPlanId}
              emptyPlan={Boolean(plan && plan.items.length === 0)}
              data={seriesQuery.data}
              loading={seriesQuery.isLoading || (seriesQuery.isFetching && !seriesQuery.data)}
              error={seriesQuery.error}
            />
          </section>

          <details className="card course-details">
            <summary>
              <div>
                <h2>每节课详情</h2>
                <p className="card-sub">
                  {plan ? `${plan.items.length} 门课程` : '暂无课程'}
                  {conflictCount !== null ? ` · ${conflictCount} 处冲突` : ''}
                  · 余量与时间冲突是硬性条件
                </p>
              </div>
              <span className="summary-hint">展开查看</span>
            </summary>
            {plan && plan.items.length === 0 && <div className="empty-state">暂无课程。</div>}
            {plan && plan.items.length > 0 && (
              <ul className="course-detail-list">
                {plan.items.map((item) => {
                  const itemConflict = conflictKeys.has(`${item.course_code}/${item.seq_code}`)
                  const status = itemConflict
                    ? { label: '冲突', className: 'danger' }
                    : item.forced
                      ? { label: '强制', className: '' }
                      : !item.selectable
                        ? { label: '不可选', className: 'danger' }
                        : item.locked
                          ? { label: '锁定', className: 'warning' }
                          : item.required
                            ? { label: '必选', className: 'success' }
                            : { label: SOURCE_LABELS[item.source], className: SOURCE_TONE[item.source] }
                  return (
                    <li
                      className="course-detail-item"
                      key={`${item.course_code}/${item.seq_code}`}
                      onClick={() => setDetailCourse(item)}
                    >
                      <div className="cd-name">
                        {item.name || item.course_code}
                        <span>
                          {item.teachers.length > 0 ? item.teachers.join('、') : '教师未知'}
                          {' · '}
                          {item.credit} 学分 · 余量 {remainingText(item)}
                        </span>
                        <span className="cd-tags">
                          <em className={`tag ${status.className}`}>{status.label}</em>
                          {item.constant && <em className="tag blue">恒定</em>}
                          {item.weeks.length === 0 && <em className="tag danger">周次未解析</em>}
                        </span>
                      </div>
                      <div className="cd-times">{formatSlots(item)}</div>
                      <div className="cd-place">
                        {[item.campus, item.classroom].filter(Boolean).join(' ') || '地点待定'}
                      </div>
                      <span className={`cd-tag tag ${status.className}`}>{status.label}</span>
                      <div className="cd-actions" onClick={(event) => event.stopPropagation()}>
                        <label className="switch">
                          <input
                            type="checkbox"
                            checked={item.locked}
                            onChange={() => handleToggleItem(item, 'locked')}
                            disabled={patchItemMutation.isPending}
                          />
                          锁定
                        </label>
                        <label className="switch">
                          <input
                            type="checkbox"
                            checked={item.required}
                            onChange={() => handleToggleItem(item, 'required')}
                            disabled={patchItemMutation.isPending}
                          />
                          必选
                        </label>
                        {item.forced && (
                          <button
                            type="button"
                            className="text-btn"
                            onClick={() => handleToggleItem(item, 'forced')}
                            disabled={patchItemMutation.isPending}
                          >
                            取消强制
                          </button>
                        )}
                        <button
                          type="button"
                          className="btn ghost danger sm"
                          onClick={() => handleRemoveItem(item)}
                          disabled={removeItemMutation.isPending}
                        >
                          移除
                        </button>
                      </div>
                    </li>
                  )
                })}
              </ul>
            )}
          </details>
        </div>

        <aside className="plan-side">
          <section className="card">
            <div className="card-head">
              <div>
                <h2>计划管理</h2>
                <p className="card-sub">新建、重命名或删除模拟方案</p>
              </div>
            </div>
            <div className="form-row">
              <input
                className="input"
                value={newPlanName}
                onChange={(event) => setNewPlanName(event.target.value)}
                placeholder="新计划名称"
              />
              <button
                type="button"
                className="btn primary sm"
                onClick={handleCreatePlan}
                disabled={createPlanMutation.isPending}
              >
                新建计划
              </button>
            </div>
            <p className="form-hint plan-create-hint">
              {constantSummary && constantSummary.item_count > 0
                ? '新方案会自动带入当前恒定课程（标为「恒定」），之后可自由调整；不再使用教务课表预置。'
                : '新方案会以空课表开始；建立恒定课表后，新建方案会自动带入恒定课程。'}
            </p>
            {renaming && plan ? (
              <div className="form-row plan-rename-row">
                <input
                  className="input"
                  value={renameValue}
                  onChange={(event) => setRenameValue(event.target.value)}
                  placeholder="新的计划名称"
                />
                <button
                  type="button"
                  className="btn primary sm"
                  onClick={handleRename}
                  disabled={renamePlanMutation.isPending}
                >
                  保存名称
                </button>
                <button type="button" className="btn ghost sm" onClick={() => setRenaming(false)}>
                  取消
                </button>
              </div>
            ) : (
              <div className="form-actions plan-manage-actions">
                <button
                  type="button"
                  className="btn outline sm"
                  onClick={startRename}
                  disabled={!plan || renaming}
                >
                  重命名
                </button>
                <button
                  type="button"
                  className="btn ghost danger sm"
                  onClick={handleDelete}
                  disabled={!plan || deletePlanMutation.isPending}
                >
                  删除
                </button>
              </div>
            )}
          </section>

          <section className="card">
            <div className="card-head">
              <div>
                <h2>添加课程</h2>
                <p className="card-sub">从课程目录加入当前方案</p>
              </div>
            </div>
            <label className="searchbar small">
              <svg viewBox="0 0 24 24" className="icon" aria-hidden="true">
                <circle cx="10.5" cy="10.5" r="6.5" />
                <path d="M15.5 15.5L21 21" />
              </svg>
              <input
                type="search"
                value={keyword}
                onChange={(event) => setKeyword(event.target.value)}
                placeholder="课程名 / 课程号 / 教师，至少 2 个字"
              />
            </label>
            <div className="plan-results">
              {searchTerm.length < 2 && <div className="hint">输入至少 2 个字符开始搜索。</div>}
              {searchTerm.length >= 2 && searchQuery.isFetching && (
                <div className="hint">搜索中…</div>
              )}
              {searchTerm.length >= 2 && searchQuery.error && (
                <div className="hint plan-error-text">
                  {searchQuery.error instanceof Error ? searchQuery.error.message : '课程搜索失败'}
                </div>
              )}
              {searchTerm.length >= 2 && !searchQuery.isFetching && searchResults.length === 0 && (
                <div className="hint">没有匹配的课程（可能需要先登录教务或同步课程目录）。</div>
              )}
              {searchResults.slice(0, 10).map((course) => (
                <div className="plan-result" key={`${course.course_code}/${course.seq_code}`}>
                  <div>
                    <div className="pr-name">{course.name}</div>
                    <div className="pr-meta">
                      {course.course_code}/{course.seq_code} ·{' '}
                      {course.teachers.join('、') || '教师未知'} · 余量{' '}
                      {course.remaining}/{course.capacity}
                    </div>
                  </div>
                  <button
                    type="button"
                    className="btn tonal sm"
                    onClick={() => handleAddCourse(course)}
                    disabled={!selectedPlanId || addItemMutation.isPending}
                  >
                    加入
                  </button>
                </div>
              ))}
            </div>
          </section>

          <section className="card">
            <div className="card-head">
              <div>
                <h2>一键选课</h2>
                <p className="card-sub">预检结果 · 真实提交需二次确认</p>
              </div>
              <span className="tag warning">真实提交</span>
            </div>
            <div className="oneclick-stats">
              <div>
                <strong>{oneClick.preflight ? oneClickCandidates.length : '—'}</strong>
                <span>可提交</span>
              </div>
              <div>
                <strong>{oneClick.preflight ? oneClickSkipped.length : '—'}</strong>
                <span>已选跳过</span>
              </div>
              <div>
                <strong>{oneClick.preflight ? oneClickFailed.length : '—'}</strong>
                <span>冲突不提交</span>
              </div>
            </div>
            {(oneClick.isRunning || oneClick.finished) && (
              <div className="progress"><i style={{ width: `${oneClickProgress}%` }} /></div>
            )}
            <p className="note">
              逐门提交，间隔随机 3–8 秒；遇验证码会暂停等待输入。可随时取消后续提交，已提交结果不可回滚。
            </p>
            <button
              type="button"
              className="btn primary block"
              onClick={handleOpenOneClick}
              disabled={!selectedPlanId || oneClick.isRunning || oneClick.preflightLoading}
            >
              {oneClickButtonLabel}
            </button>
            {oneClickDisabledReason && <p className="note">{oneClickDisabledReason}</p>}
            {oneClick.preflightError && (
              <div className="callout danger">预检失败：{oneClick.preflightError}</div>
            )}

            {(oneClick.isRunning || oneClick.finished) && (
              <div className="oneclick-progress">
                <div className="oneclick-progress-meta">
                  <strong>进度 {oneClick.results.length} / {oneClickCandidates.length}</strong>
                  <span>
                    {oneClick.isRunning
                      ? oneClick.cancelRequested
                        ? '正在停止后续提交…'
                        : '逐门提交中'
                      : '已结束'}
                  </span>
                  {oneClick.isRunning && (
                    <button
                      type="button"
                      className="text-btn danger-text"
                      onClick={oneClick.cancel}
                      disabled={oneClick.cancelRequested}
                    >
                      取消后续提交
                    </button>
                  )}
                </div>
                {oneClick.isRunning && oneClick.currentItem && (
                  <p className="note">当前课程：{courseLabel(oneClick.currentItem)}</p>
                )}
                {oneClick.networkError && (
                  <div className="callout warning">
                    网络异常，已停止后续提交；已完成的提交结果已保留。
                  </div>
                )}
                {oneClick.results.length > 0 && (
                  <div className="oneclick-result-list">
                    {oneClick.results.map((result) => (
                      <div className="oneclick-result" key={`${result.course_code}/${result.seq_code}`}>
                        <span className={result.status === 'success' ? 'success-text' : 'danger-text'}>
                          {result.status === 'success' ? '成功' : '失败'}
                        </span>
                        <span>{courseLabel(result)}</span>
                        <span className="muted">{result.message}</span>
                      </div>
                    ))}
                  </div>
                )}
                {oneClick.finished && !oneClick.isRunning && (
                  <>
                    <div className="oneclick-lists">
                      <OneClickList title="成功" tone="success" entries={successEntries} empty="没有成功记录" />
                      <OneClickList title="失败" tone="danger" entries={failedEntries} empty="没有失败记录" />
                      <OneClickList title="跳过" tone="muted" entries={skippedEntries} empty="没有跳过课程" />
                    </div>
                    {failedEntries.length > 0 && (
                      <p className="note">失败或冲突的课程不会自动重试，请前往课程列表页手动处理。</p>
                    )}
                  </>
                )}
              </div>
            )}
          </section>

          <section className="card">
            <div className="card-head">
              <div>
                <h2>当前作息</h2>
                <p className="card-sub">只读展示；编辑请前往设置页</p>
              </div>
            </div>
            {settingsQuery.isLoading && <div className="empty-state">加载设置中…</div>}
            {settingsQuery.error && (
              <div className="plan-message error">
                {settingsQuery.error instanceof Error ? settingsQuery.error.message : '设置加载失败'}
              </div>
            )}
            {settings && (
              <>
                <div className="readonly-row">
                  <span>换校区用时</span>
                  <strong>{settings.campus_transfer_minutes} 分钟</strong>
                </div>
                <div className="period-readonly">
                  {settings.periods.map((period) => (
                    <div key={period.period}>
                      <span>第 {period.period} 节</span>
                      <strong>{period.start}–{period.end}</strong>
                    </div>
                  ))}
                </div>
                <p className="note">
                  学期周数：{analysis ? `${analysis.weeks.length} 周` : '—'}（由课程周次自动推导，无法解析的课程按全学期计入）
                </p>
                <Link className="btn outline sm" to="/settings">前往设置修改</Link>
              </>
            )}
          </section>

          <section className="card">
            <div className="card-head">
              <div>
                <h2>版本历史</h2>
                <p className="card-sub">每次变更自动留档，回滚也会生成新版本</p>
              </div>
            </div>
            {!selectedPlanId && <div className="empty-state">选择计划后显示版本历史。</div>}
            {selectedPlanId && versionsQuery.isLoading && <div className="empty-state">加载版本历史中…</div>}
            {versionsQuery.error && (
              <div className="plan-message error">
                {versionsQuery.error instanceof Error ? versionsQuery.error.message : '版本历史加载失败'}
              </div>
            )}
            {selectedPlanId && !versionsQuery.isLoading && !versionsQuery.error && versions.length === 0 && (
              <div className="empty-state">暂无版本记录。</div>
            )}
            {versions.length > 0 && (
              <ul className="version-list">
                {versions.map((version) => (
                  <li key={version.version_id}>
                    <div>
                      <strong>{version.label || '计划变更'}</strong>
                      <span>
                        {version.source === 'ai' ? 'AI' : '手动'} ·{' '}
                        {new Date(version.created_at).toLocaleString()} · {version.item_count} 门 /{' '}
                        {version.total_credit} 分
                      </span>
                    </div>
                    <button
                      type="button"
                      className="text-btn"
                      onClick={() => handleRestoreVersion(version)}
                      disabled={restoreVersionMutation.isPending}
                    >
                      回滚
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </aside>
      </div>

      <CourseDetailDrawer
        course={detailCourse}
        open={Boolean(detailCourse)}
        onClose={() => setDetailCourse(null)}
        isConflict={detailConflict}
        readOnly
      />

      {oneClickConfirmOpen && oneClick.preflight && (
        <>
          <div
            className="modal-scrim open"
            onClick={() => setOneClickConfirmOpen(false)}
            aria-hidden="true"
          />
          <div className="modal open" role="dialog" aria-modal="true" aria-label="确认一键选课">
            <div className="modal-head">
              <div>
                <p className="overline">真实提交教务系统</p>
                <h2>确认一键选课</h2>
              </div>
              <button
                type="button"
                className="icon-btn"
                onClick={() => setOneClickConfirmOpen(false)}
                aria-label="关闭"
              >
                <svg viewBox="0 0 24 24" className="icon" aria-hidden="true">
                  <path d="M6 6l12 12M18 6L6 18" />
                </svg>
              </button>
            </div>
            <div className="modal-body">
              <div className="callout danger">
                ⚠️ 这是真实提交教务系统的选课操作，提交后不可回滚。请确认当前处于选课阶段、课程与时间无误。
              </div>
              <p className="note">
                本次只会提交 <b>{oneClickCandidates.length}</b> 门候选课程；
                已在真实课表中的 <b>{oneClickSkipped.length}</b> 门会跳过；
                预检失败的 <b>{oneClickFailed.length}</b> 门不会提交。
              </p>
              <div className="oneclick-lists">
                <OneClickList
                  title="候选（将提交）"
                  tone="success"
                  entries={candidateEntries}
                  empty="没有可提交的候选课程"
                />
                <OneClickList
                  title="跳过（已在课表）"
                  tone="muted"
                  entries={skippedEntries}
                  empty="没有被跳过的课程"
                />
                <OneClickList
                  title="失败（不提交）"
                  tone="danger"
                  entries={preflightFailedEntries}
                  empty="没有预检失败的课程"
                />
              </div>
              <p className="note">
                提交将逐门进行，每门之间随机等待 3 至 8 秒；遇到验证码会暂停等待你输入。
                可随时取消后续提交，但已提交的结果不可回滚。
              </p>
            </div>
            <div className="modal-foot">
              <button
                type="button"
                className="btn ghost"
                onClick={() => setOneClickConfirmOpen(false)}
              >
                取消
              </button>
              <button
                type="button"
                className="btn primary"
                onClick={handleConfirmOneClick}
                disabled={oneClickCandidates.length === 0}
              >
                确认并开始提交（{oneClickCandidates.length} 门）
              </button>
            </div>
          </div>
        </>
      )}

      {oneClick.captcha && (
        <>
          <div className="modal-scrim open" aria-hidden="true" />
          <div className="modal open compact" role="dialog" aria-modal="true" aria-label="一键选课验证码">
            <div className="modal-head">
              <div>
                <p className="overline">需要验证码</p>
                <h2>一键选课暂停</h2>
              </div>
              <button
                type="button"
                className="icon-btn"
                onClick={oneClick.cancelCaptcha}
                aria-label="关闭"
              >
                <svg viewBox="0 0 24 24" className="icon" aria-hidden="true">
                  <path d="M6 6l12 12M18 6L6 18" />
                </svg>
              </button>
            </div>
            <div className="modal-body">
              <p className="note">
                「{courseLabel(oneClick.captcha.item)}」需要验证码。提交后只重试这一门，
                成功后继续剩余课程；取消则停止后续提交。
              </p>
              {oneClick.captchaLoading ? (
                <div className="note">正在加载验证码…</div>
              ) : oneClick.captcha.image ? (
                <div className="captcha-preview">
                  <img src={oneClick.captcha.image} alt="验证码" />
                  <span className="muted">验证码错误时自动刷新</span>
                </div>
              ) : (
                <div className="callout danger">验证码图片加载失败，请取消后重新开始。</div>
              )}
              <input
                className="input captcha-input"
                value={captchaCode}
                onChange={(event) => setCaptchaCode(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') oneClick.submitCaptcha(captchaCode)
                }}
                placeholder="输入验证码"
                disabled={oneClick.captchaSubmitting}
                maxLength={6}
                autoFocus
              />
              {oneClick.captchaError && <div className="callout danger">{oneClick.captchaError}</div>}
            </div>
            <div className="modal-foot">
              <button
                type="button"
                className="btn ghost"
                onClick={oneClick.cancelCaptcha}
                disabled={oneClick.captchaSubmitting}
              >
                取消并停止后续提交
              </button>
              <button
                type="button"
                className="btn primary"
                onClick={() => oneClick.submitCaptcha(captchaCode)}
                disabled={
                  oneClick.captchaSubmitting || oneClick.captchaLoading || !captchaCode.trim()
                }
              >
                {oneClick.captchaSubmitting ? '提交中…' : '提交验证码'}
              </button>
            </div>
          </div>
        </>
      )}

      {cleanupOpen && (
        <>
          <div
            className="modal-scrim open"
            onClick={() => {
              if (!cleanupTemporaryMutation.isPending) setCleanupOpen(false)
            }}
            aria-hidden="true"
          />
          <div className="modal open compact" role="dialog" aria-modal="true" aria-label="清理临时课表">
            <div className="modal-head">
              <div>
                <p className="overline">不可撤销</p>
                <h2>清理临时课表</h2>
              </div>
              <button
                type="button"
                className="icon-btn"
                onClick={() => setCleanupOpen(false)}
                disabled={cleanupTemporaryMutation.isPending}
                aria-label="关闭"
              >
                <svg viewBox="0 0 24 24" className="icon" aria-hidden="true">
                  <path d="M6 6l12 12M18 6L6 18" />
                </svg>
              </button>
            </div>
            <div className="modal-body">
              <div className="callout danger">
                将永久删除以下 {temporaryPlans.length} 张临时课表及其版本历史。
                候选课表与恒定课表不受影响，操作不可撤销。
              </div>
              <ul className="cleanup-plan-list">
                {temporaryPlans.map((summary) => (
                  <li key={summary.id}>
                    <span>{summary.name}</span>
                    <span className="muted">
                      {summary.item_count} 门 · {summary.total_credit} 学分
                    </span>
                  </li>
                ))}
              </ul>
              {cleanupTemporaryMutation.error && (
                <div className="callout danger">
                  {errorText(cleanupTemporaryMutation.error, '清理临时课表失败')}
                </div>
              )}
            </div>
            <div className="modal-foot">
              <button
                type="button"
                className="btn ghost"
                onClick={() => setCleanupOpen(false)}
                disabled={cleanupTemporaryMutation.isPending}
              >
                取消
              </button>
              <button
                type="button"
                className="btn danger"
                onClick={handleCleanupTemporary}
                disabled={cleanupTemporaryMutation.isPending || temporaryPlans.length === 0}
              >
                {cleanupTemporaryMutation.isPending
                  ? '清理中…'
                  : `确认清理（${temporaryPlans.length} 张）`}
              </button>
            </div>
          </div>
        </>
      )}

      {constantPrompt && (
        <>
          <div className="modal-scrim open" aria-hidden="true" />
          <div
            className="modal open compact"
            role="dialog"
            aria-modal="true"
            aria-label={constantPrompt === 'bootstrap' ? '建立恒定课表' : '更新恒定课表'}
          >
            <div className="modal-head">
              <div>
                <p className="overline">
                  {constantPrompt === 'bootstrap' ? '恒定课表' : '只减不增更新'}
                </p>
                <h2>
                  {constantPrompt === 'bootstrap' ? '以教务已选课程建立恒定课表？' : '恒定课表需要更新'}
                </h2>
              </div>
            </div>
            <div className="modal-body">
              {constantPrompt === 'bootstrap' ? (
                <>
                  <p className="note">
                    当前恒定课表为空。是否以你教务中已选的课程建立恒定课表？
                  </p>
                  <p className="note">
                    恒定课表会作为新方案的默认基线，自动带入新方案并标记为「恒定」；
                    Agent 只能读取，不能新增、删除或修改其中的课程。
                  </p>
                </>
              ) : (
                <>
                  <p className="note">
                    教务已选课程中缺少以下 {constantMissing.length} 门恒定课程：
                  </p>
                  <ul className="constant-missing-list">
                    {constantMissing.map((course) => (
                      <li key={`${course.course_code}/${course.seq_code}`}>
                        {missingCourseLabel(course)}
                      </li>
                    ))}
                  </ul>
                  <div className="callout warning">
                    更新只会从恒定课表中移除这些课程，不会新增课程，也不会改动其它方案。
                  </div>
                </>
              )}
              {constantPromptError && (
                <div className="callout danger">{constantPromptError}</div>
              )}
            </div>
            <div className="modal-foot">
              {constantPrompt === 'bootstrap' ? (
                <>
                  <button
                    type="button"
                    className="btn ghost"
                    onClick={handleDismissBootstrap}
                    disabled={
                      dismissConstantBootstrapMutation.isPending ||
                      bootstrapConstantMutation.isPending
                    }
                  >
                    {dismissConstantBootstrapMutation.isPending ? '处理中…' : '暂不建立'}
                  </button>
                  <button
                    type="button"
                    className="btn primary"
                    onClick={() => runBootstrapConstant(true)}
                    disabled={
                      bootstrapConstantMutation.isPending ||
                      dismissConstantBootstrapMutation.isPending
                    }
                  >
                    {bootstrapConstantMutation.isPending ? '建立中…' : '以教务课程建立'}
                  </button>
                </>
              ) : (
                <>
                  <button
                    type="button"
                    className="btn ghost"
                    onClick={handleDismissUpdate}
                    disabled={
                      dismissConstantUpdateMutation.isPending || syncConstantMutation.isPending
                    }
                  >
                    {dismissConstantUpdateMutation.isPending ? '处理中…' : '暂不更新'}
                  </button>
                  <button
                    type="button"
                    className="btn primary"
                    onClick={handleSyncConstant}
                    disabled={
                      syncConstantMutation.isPending || dismissConstantUpdateMutation.isPending
                    }
                  >
                    {syncConstantMutation.isPending ? '更新中…' : '移除这些课程'}
                  </button>
                </>
              )}
            </div>
          </div>
        </>
      )}
    </div>
  )
}

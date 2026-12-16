/**
 * 评价展示共享常量与小组件（任务 010 s9）
 *
 * 供评价库页面、评价抽屉与后续课程卡的评分徽标复用：枚举文本/颜色、
 * 均分格式化、星星、分布堆叠条、给分柱状图与考核方式标签。
 * 只做展示，不发起请求。
 */

import type { CSSProperties } from 'react'

export const CHECK_LABELS: Record<string, string> = {
  '10': '几乎不',
  '20': '偶尔',
  '80': '经常',
  '90': '总是',
}

export const CHECK_COLORS: Record<string, string> = {
  '10': '#79b98c',
  '20': '#5b8def',
  '80': '#e0a33a',
  '90': '#d96b5f',
}

export const SCORE_LABELS: Record<string, string> = {
  '10': '60 以下',
  '20': '60–70',
  '30': '70–80',
  '40': '80–90',
  '50': '90 以上',
}

export const SCORE_COLORS: Record<string, string> = {
  '10': '#d96b5f',
  '20': '#e0a33a',
  '30': '#a8b3c2',
  '40': '#7fa3d1',
  '50': '#4c86c6',
}

export const EXAM_LABELS: Record<string, string> = {
  '10': '开卷',
  '20': '闭卷',
  '30': '论文',
  '40': '其他',
}

/** 均分格式化：整数一位小数，非整数两位；无数据返回「—」。 */
export function formatScore(value: number | null | undefined): string {
  if (value === null || value === undefined || Number.isNaN(value)) return '—'
  return Number.isInteger(Math.round(value * 10) / 10)
    ? value.toFixed(1)
    : value.toFixed(2)
}

/** 分布中数量最多的键；空分布返回空字符串。 */
export function dominantKey(dist: Record<string, number> | undefined): string {
  let best = ''
  let bestValue = -1
  for (const [key, value] of Object.entries(dist ?? {})) {
    if (value > bestValue) {
      best = key
      bestValue = value
    }
  }
  return best
}

/** 把 1–5 分映射为星星填充百分比。 */
export function starPct(score: number | null | undefined): number {
  if (score === null || score === undefined || Number.isNaN(score)) return 0
  return Math.max(0, Math.min(100, (score / 5) * 100))
}

export function RatingStars({
  score,
  size,
}: {
  score: number | null | undefined
  size?: number
}) {
  if (score === null || score === undefined) return null
  const style = {
    fontSize: size ? `${size}px` : undefined,
    ['--pct' as string]: `${starPct(score)}%`,
  } as CSSProperties
  return (
    <span className="stars" style={style}>
      ★★★★★
    </span>
  )
}

interface DistProps {
  dist: Record<string, number> | undefined
  labels: Record<string, string>
  colors: Record<string, string>
}

function positiveEntries(dist: Record<string, number> | undefined) {
  return Object.entries(dist ?? {}).filter(([, value]) => value > 0)
}

/** 横向堆叠分布条 + 图例。 */
export function RatingStack({ dist, labels, colors }: DistProps) {
  const entries = positiveEntries(dist)
  if (entries.length === 0) return null
  const total = entries.reduce((sum, [, value]) => sum + value, 0)
  return (
    <>
      <div className="stack">
        {entries.map(([key, value]) => (
          <i
            key={key}
            style={{ width: `${((value / total) * 100).toFixed(2)}%`, background: colors[key] }}
          />
        ))}
      </div>
      <div className="stack-legend">
        {entries.map(([key, value]) => (
          <span key={key}>
            <i style={{ background: colors[key] }} />
            {labels[key] ?? key} {Math.round((value / total) * 100)}%
          </span>
        ))}
      </div>
    </>
  )
}

/** 给分档位柱状图。 */
export function RatingScoreBars({ dist }: { dist: Record<string, number> | undefined }) {
  const values = dist ?? {}
  const total = Object.values(values).reduce((sum, value) => sum + value, 0) || 1
  return (
    <div className="dist-bars">
      {Object.keys(SCORE_LABELS).map((key) => {
        const pct = ((values[key] ?? 0) / total) * 100
        const height = pct > 0 ? Math.max(3, pct) : 0
        return (
          <div className="bar-col" key={key}>
            <i
              style={{
                height: `${height.toFixed(1)}%`,
                background: SCORE_COLORS[key],
              }}
            />
            <span>{SCORE_LABELS[key]}</span>
          </div>
        )
      })}
    </div>
  )
}

/** 考核方式百分比标签。 */
export function RatingExamChips({ dist }: { dist: Record<string, number> | undefined }) {
  const values = dist ?? {}
  const entries = Object.keys(EXAM_LABELS).filter((key) => values[key])
  if (entries.length === 0) return null
  const total = Object.values(values).reduce((sum, value) => sum + value, 0) || 1
  return (
    <div className="exam-chips">
      {entries.map((key) => (
        <span key={key}>
          {EXAM_LABELS[key]}
          <strong>{Math.round(((values[key] ?? 0) / total) * 100)}%</strong>
        </span>
      ))}
    </div>
  )
}

/** 评价时间只展示日期；无法解析时截取前 10 个字符。 */
export function formatRatingDate(value: string | null | undefined): string {
  if (!value) return ''
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return value.slice(0, 10)
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${date.getFullYear()}-${month}-${day}`
}

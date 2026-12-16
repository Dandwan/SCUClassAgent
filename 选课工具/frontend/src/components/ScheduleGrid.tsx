/**
 * 课表时间网格组件（任务 010 s3 重做）
 *
 * 7 天 × 12 节 CSS Grid 网格，课程块显示课程名与教室。
 * 保留冲突红色描边、来源/锁定标记等既有 props，并新增：
 * - `compact`：概览页的两节一行紧凑预览；
 * - `onCourseClick`：点击课程块回调（打开共享 `CourseDetailDrawer`）。
 * 不传新增 props 时与既有调用兼容。
 */

import type { CSSProperties, ReactNode } from 'react'
import type { TimeSlot } from '../api/client'

/** 网格渲染所需的最小课程字段；ScheduleCourse、PlanItem 均可直接传入。 */
export interface GridCourse {
  course_code: string
  seq_code?: string
  name: string
  teachers: string[]
  classroom: string
  time_slots: TimeSlot[]
}

/** 单门课程的额外标记与配色（来源、锁定、必选等）。 */
export interface CourseMeta {
  tags?: string[]
  background?: string
  border?: string
}

interface ScheduleGridProps {
  courses: GridCourse[]
  /** 冲突课程键集合（`course_code/seq_code`），命中时红色描边。 */
  conflictKeys?: Set<string>
  /** 可选：按课程返回标签与配色。 */
  courseMeta?: (course: GridCourse) => CourseMeta | undefined
  /** 紧凑预览：1-2、3-4… 合并为 6 行（概览页使用）。 */
  compact?: boolean
  /** 点击课程块回调。 */
  onCourseClick?: (course: GridCourse) => void
}

const WEEKDAY_LABELS = ['周一', '周二', '周三', '周四', '周五', '周六', '周日']
const WEEKDAY_SHORT = ['一', '二', '三', '四', '五', '六', '日']

/** 四川大学 12 节作息起始时间，用于时间轴与 tooltip。 */
const PERIOD_TIMES: ReadonlyArray<readonly [string, string]> = [
  ['08:15', '09:00'], ['09:10', '09:55'], ['10:15', '11:00'], ['11:10', '11:55'],
  ['13:50', '14:35'], ['14:45', '15:30'], ['15:40', '16:25'], ['16:45', '17:30'],
  ['17:40', '18:25'], ['19:20', '20:05'], ['20:15', '21:00'], ['21:10', '21:55'],
]

const TONES = ['tone-blue', 'tone-green', 'tone-amber', 'tone-violet', 'tone-teal', 'tone-rose']

function courseKey(course: GridCourse): string {
  return `${course.course_code}/${course.seq_code ?? ''}`
}

function toneFor(course: GridCourse): string {
  let hash = 0
  const seed = `${course.course_code}${course.name}`
  for (let i = 0; i < seed.length; i += 1) {
    hash = (hash * 31 + seed.charCodeAt(i)) >>> 0
  }
  return TONES[hash % TONES.length]
}

interface Block {
  course: GridCourse
  weekday: number
  startPeriod: number
  duration: number
  order: number
}

export default function ScheduleGrid({
  courses,
  conflictKeys,
  courseMeta,
  compact = false,
  onCourseClick,
}: ScheduleGridProps) {
  const rowCount = compact ? 6 : 12

  // 收集课程块并裁剪到合法范围，避免越界撑破网格。
  const blocks: Block[] = []
  courses.forEach((course) => {
    course.time_slots.forEach((slot) => {
      const weekday = Math.min(Math.max(slot.weekday, 1), 7)
      const startPeriod = Math.min(Math.max(slot.start_period, 1), 12)
      const duration = Math.min(Math.max(slot.duration, 1), 13 - startPeriod)
      blocks.push({ course, weekday, startPeriod, duration, order: 0 })
    })
  })

  // 同一 (星期, 起始节) 的课程并排显示（split-left / split-right）。
  const startCounts = new Map<string, number>()
  blocks.forEach((block) => {
    const key = `${block.weekday}-${block.startPeriod}`
    startCounts.set(key, (startCounts.get(key) ?? 0) + 1)
  })
  const seen = new Map<string, number>()
  blocks.forEach((block) => {
    const key = `${block.weekday}-${block.startPeriod}`
    const index = seen.get(key) ?? 0
    seen.set(key, index + 1)
    block.order = index
  })

  const gridClass = compact ? 'mini-grid' : 'week-grid'

  const cells: ReactNode[] = []
  cells.push(
    <div className="ghead" key="corner" style={{ gridColumn: 1, gridRow: 1 }}>
      节次
    </div>,
  )
  for (let day = 1; day <= 7; day += 1) {
    const weekend = day >= 6 ? ' weekend' : ''
    cells.push(
      <div className={`ghead${weekend}`} key={`head-${day}`} style={{ gridColumn: day + 1, gridRow: 1 }}>
        {compact ? WEEKDAY_SHORT[day - 1] : WEEKDAY_LABELS[day - 1]}
      </div>,
    )
  }
  for (let row = 1; row <= rowCount; row += 1) {
    const period = compact ? row * 2 - 1 : row
    const clock = PERIOD_TIMES[period - 1]?.[0] ?? ''
    cells.push(
      <div className="gtime" key={`time-${row}`} style={{ gridColumn: 1, gridRow: row + 1 }}>
        <b>{compact ? `${period}–${period + 1}` : period}</b>
        <span>{clock}</span>
      </div>,
    )
    for (let day = 1; day <= 7; day += 1) {
      cells.push(
        <div className="gcell" key={`cell-${row}-${day}`} style={{ gridColumn: day + 1, gridRow: row + 1 }} />,
      )
    }
  }

  const blockNodes = blocks.map((block, index) => {
    const { course } = block
    const count = startCounts.get(`${block.weekday}-${block.startPeriod}`) ?? 1
    const meta = courseMeta?.(course)
    const conflict = conflictKeys?.has(courseKey(course)) ?? false

    let rowStart: number
    let rowSpan: number
    if (compact) {
      rowStart = Math.floor((block.startPeriod - 1) / 2) + 2
      const rowEnd = Math.floor((block.startPeriod + block.duration - 2) / 2) + 2
      rowSpan = Math.max(1, rowEnd - rowStart + 1)
    } else {
      rowStart = block.startPeriod + 1
      rowSpan = block.duration
    }

    const classes = ['gblock', toneFor(course)]
    if (conflict) classes.push('conflict')
    if (count > 1) classes.push(block.order === 0 ? 'split-left' : 'split-right')

    const style: CSSProperties = {
      gridColumn: block.weekday + 1,
      gridRow: `${rowStart} / span ${rowSpan}`,
    }
    if (meta?.background) style.background = meta.background
    if (meta?.border && !conflict) style.border = meta.border

    const title = [course.name, course.teachers.join('、'), course.classroom]
      .filter(Boolean)
      .join(' · ')
    const interactive = Boolean(onCourseClick)

    return (
      <div
        key={`block-${index}`}
        className={classes.join(' ')}
        style={style}
        title={title}
        role={interactive ? 'button' : undefined}
        tabIndex={interactive ? 0 : undefined}
        onClick={interactive ? () => onCourseClick?.(course) : undefined}
        onKeyDown={
          interactive
            ? (event) => {
              if (event.key === 'Enter' || event.key === ' ') {
                event.preventDefault()
                onCourseClick?.(course)
              }
            }
            : undefined
        }
      >
        <b>{course.name}</b>
        <span>{course.classroom}</span>
        {meta?.tags && meta.tags.length > 0 && (
          <span className="gblock-tags">
            {meta.tags.map((tag) => (
              <em key={tag}>{tag}</em>
            ))}
          </span>
        )}
      </div>
    )
  })

  return (
    <div className="grid-scroll">
      <div className={gridClass}>
        {cells}
        {blockNodes}
      </div>
    </div>
  )
}

/**
 * 课表时间网格组件
 *
 * 7 天 × 12 节网格，已有课程用色块标记。
 * 新增可选 props（冲突高亮、课程标记）供模拟课表页复用；
 * 不传这些 props 时行为与既有调用完全一致。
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
}

const WEEKDAY_LABELS = ['周一', '周二', '周三', '周四', '周五', '周六', '周日']

const COLORS = [
  '#e3f2fd', '#fce4ec', '#e8f5e9', '#fff3e0',
  '#f3e5f5', '#e0f2f1', '#fff8e1', '#fbe9e7',
]

const TAG_STYLE: CSSProperties = {
  display: 'inline-block',
  padding: '0 4px',
  marginRight: 2,
  borderRadius: 3,
  background: 'rgba(0,0,0,0.08)',
  color: '#444',
  fontSize: 10,
  lineHeight: '14px',
}

function courseKey(course: GridCourse): string {
  return `${course.course_code}/${course.seq_code ?? ''}`
}

export default function ScheduleGrid({ courses, conflictKeys, courseMeta }: ScheduleGridProps) {
  // 构建 (weekday) → course 映射（用于块级渲染）
  type Block = { course: GridCourse; startPeriod: number; duration: number }
  const weekdayBlocks = new Map<number, Block[]>()
  for (let w = 1; w <= 7; w++) weekdayBlocks.set(w, [])

  courses.forEach((course) => {
    course.time_slots.forEach((slot) => {
      weekdayBlocks.get(slot.weekday)?.push({
        course,
        startPeriod: slot.start_period,
        duration: slot.duration,
      })
    })
  })

  // 为每天构建占用表（每次渲染只建一次）
  function buildOccupancy(weekday: number): { occupied: Set<number>; blockMap: Map<number, Block> } {
    const occupied = new Set<number>()
    const blockMap = new Map<number, Block>()
    const blocks = weekdayBlocks.get(weekday) || []
    blocks.sort((a, b) => a.startPeriod - b.startPeriod)
    for (const block of blocks) {
      blockMap.set(block.startPeriod, block)
      for (let p = block.startPeriod; p < block.startPeriod + block.duration; p++) {
        occupied.add(p)
      }
    }
    return { occupied, blockMap }
  }

  const occupancyByDay = new Map<number, ReturnType<typeof buildOccupancy>>()
  for (let w = 1; w <= 7; w++) {
    occupancyByDay.set(w, buildOccupancy(w))
  }

  return (
    <div style={{
      overflowX: 'auto',
      border: '1px solid #e0e0e0',
      borderRadius: 8,
      background: '#fff',
    }}>
      <table style={{
        width: '100%',
        borderCollapse: 'collapse',
        fontSize: 12,
        tableLayout: 'fixed',
      }}>
        <thead>
          <tr>
            <th style={{ width: 50, padding: 8, border: '1px solid #e0e0e0', background: '#fafafa' }}>节次</th>
            {WEEKDAY_LABELS.map((label) => (
              <th key={label} style={{ padding: 8, border: '1px solid #e0e0e0', background: '#fafafa' }}>
                {label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {[1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12].map((period) => (
            <tr key={period}>
              <td style={{
                padding: 4,
                border: '1px solid #e0e0e0',
                textAlign: 'center',
                color: '#888',
                fontSize: 11,
                background: '#fafafa',
                width: 50,
                minWidth: 50,
              }}>
                {period}
              </td>
              {[1, 2, 3, 4, 5, 6, 7].map((weekday) => {
                const { occupied, blockMap } = occupancyByDay.get(weekday)!
                // 如果该节次被占用但非起始行，跳过
                const block = blockMap.get(period)
                if (occupied.has(period) && !block) return null

                const colorIdx = block
                  ? (block.course.course_code.length + block.course.name.length) % COLORS.length
                  : 0
                const meta = block ? courseMeta?.(block.course) : undefined
                const conflict = block ? conflictKeys?.has(courseKey(block.course)) : false
                const tags: ReactNode = meta?.tags && meta.tags.length > 0 ? (
                  <div style={{ marginTop: 2 }}>
                    {meta.tags.map((tag) => (
                      <span key={tag} style={TAG_STYLE}>{tag}</span>
                    ))}
                  </div>
                ) : null

                return (
                  <td
                    key={weekday}
                    rowSpan={block ? block.duration : 1}
                    style={{
                      padding: block ? 4 : 0,
                      border: meta?.border ?? '1px solid #e0e0e0',
                      verticalAlign: 'top',
                      height: 48,
                      background: block ? (meta?.background ?? COLORS[colorIdx]) : '#fff',
                      position: 'relative',
                      boxShadow: conflict ? 'inset 0 0 0 2px #c62828' : undefined,
                    }}
                  >
                    {block ? (
                      <div style={{ fontSize: 11, lineHeight: 1.3, padding: 2, height: '100%' }}>
                        <strong>{block.course.name}</strong>
                        <div style={{ color: '#666' }}>
                          {block.course.teachers.join(', ')}
                        </div>
                        <div style={{ color: '#888' }}>
                          {block.course.classroom}
                        </div>
                        {tags}
                      </div>
                    ) : null}
                  </td>
                )
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

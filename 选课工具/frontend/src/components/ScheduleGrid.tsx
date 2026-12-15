/**
 * 课表时间网格组件
 *
 * 7 天 × 12 节网格，已有课程用色块标记。
 * 与现有 Excel 中黄色标记逻辑一致。
 */

import type { ScheduleCourse } from '../api/client'

interface ScheduleGridProps {
  courses: ScheduleCourse[]
}

const WEEKDAY_LABELS = ['周一', '周二', '周三', '周四', '周五', '周六', '周日']

const COLORS = [
  '#e3f2fd', '#fce4ec', '#e8f5e9', '#fff3e0',
  '#f3e5f5', '#e0f2f1', '#fff8e1', '#fbe9e7',
]

export default function ScheduleGrid({ courses }: ScheduleGridProps) {
  // 构建 (weekday) → course 映射（用于块级渲染）
  type Block = { course: ScheduleCourse; startPeriod: number; duration: number }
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

  // 为每天构建占用表
  function buildOccupancy(weekday: number): { occupied: Set<number>; blockMap: Map<number, Block> } {
    const occupied = new Set<number>()
    const blockMap = new Map<number, Block>()
    const blocks = weekdayBlocks.get(weekday) || []
    // 按起始节次排序
    blocks.sort((a, b) => a.startPeriod - b.startPeriod)
    for (const block of blocks) {
      blockMap.set(block.startPeriod, block)
      for (let p = block.startPeriod; p < block.startPeriod + block.duration; p++) {
        occupied.add(p)
      }
    }
    return { occupied, blockMap }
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
                const { occupied, blockMap } = buildOccupancy(weekday)
                // 如果该节次被占用但非起始行，跳过
                const block = blockMap.get(period)
                if (occupied.has(period) && !block) return null

                const colorIdx = block
                  ? (block.course.course_code.length + block.course.name.length) % COLORS.length
                  : 0

                return (
                  <td
                    key={weekday}
                    rowSpan={block ? block.duration : 1}
                    style={{
                      padding: block ? 4 : 0,
                      border: '1px solid #e0e0e0',
                      verticalAlign: 'top',
                      height: 48,
                      background: block ? COLORS[colorIdx] : '#fff',
                      position: 'relative',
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

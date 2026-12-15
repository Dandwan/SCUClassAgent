/**
 * 课程信息卡片组件
 *
 * 展示单门课程关键信息：课程名、教师、时间、地点、课余量标签。
 * 支持选课按钮（已选课程禁用）。
 */

import type { CourseInfo, ScheduleCourse } from '../api/client'

interface CourseCardProps {
  course: CourseInfo
  isConflict?: boolean
  onSelect?: () => void
  /** 当前已选课表，用于在卡片内渲染迷你课表预览 */
  schedule?: ScheduleCourse[]
  /** 搜索关键词，用于高亮匹配字段（配合 course.matched_fields 使用） */
  keyword?: string
  /** 是否已勾选（用于批量选课） */
  checked?: boolean
  /** 勾选/取消勾选回调 */
  onToggle?: () => void
  /** 加入模拟课表回调（模拟层不受满员/冲突限制） */
  onAddToPlan?: () => void
}

/**
 * 高亮文本中第一次出现的搜索关键词（大小写不敏感）
 */
function highlightText(text: string, keyword: string, shouldHighlight: boolean): React.ReactNode {
  if (!keyword || !shouldHighlight) return text
  const idx = text.toLowerCase().indexOf(keyword.toLowerCase())
  if (idx === -1) return text
  return (
    <>
      {text.slice(0, idx)}
      <span style={{ background: '#fff176', borderRadius: 2, padding: '0 2px', fontWeight: 600 }}>
        {text.slice(idx, idx + keyword.length)}
      </span>
      {text.slice(idx + keyword.length)}
    </>
  )
}

const WEEKDAY_NAMES: Record<number, string> = {
  1: '周一', 2: '周二', 3: '周三', 4: '周四',
  5: '周五', 6: '周六', 7: '周日',
}

const DAY_LABELS = ['一', '二', '三', '四', '五', '六', '日']

function formatTimeSlots(slots: CourseInfo['time_slots']): string {
  return slots
    .map(s => `${WEEKDAY_NAMES[s.weekday] || `周${s.weekday}`} ${s.start_period}-${s.start_period + s.duration - 1}节`)
    .join(' ')
}

/**
 * 迷你课表图 — 仅用色块标记已有课程和当前课程的位置
 */
function TimetableMini({
  schedule,
  courseSlots,
  courseCode,
  isConflict = false,
}: {
  schedule: ScheduleCourse[]
  courseSlots: CourseInfo['time_slots']
  courseCode: string
  isConflict?: boolean
}) {
  if (courseSlots.length === 0) return null

  // 构建已有课程占用表（排除当前课程）
  const occupied = new Map<number, Set<number>>()
  const coursePeriods = new Map<number, Set<number>>()
  for (let w = 1; w <= 7; w++) {
    occupied.set(w, new Set())
    coursePeriods.set(w, new Set())
  }

  schedule
    .filter(c => c.course_code !== courseCode)
    .forEach(c =>
      c.time_slots.forEach(slot => {
        for (let p = slot.start_period; p < slot.start_period + slot.duration; p++)
          occupied.get(slot.weekday)?.add(p)
      }),
    )

  // 当前课程的时间段
  courseSlots.forEach(slot => {
    for (let p = slot.start_period; p < slot.start_period + slot.duration; p++)
      coursePeriods.get(slot.weekday)?.add(p)
  })

  // 检查是否有内容需要显示
  let hasContent = false
  for (let w = 1; w <= 7; w++) {
    if ((occupied.get(w)?.size ?? 0) > 0 || (coursePeriods.get(w)?.size ?? 0) > 0) {
      hasContent = true
      break
    }
  }
  if (!hasContent) return null

  const CELL = 18
  const GAP = 1
  const LABEL_W = 16
  const PERIODS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]

  // 颜色定义
  const COLOR_EXISTING_BG = '#bbdefb'
  const COLOR_EXISTING_BORDER = '#90caf9'
  const COLOR_CONFLICT_BG = '#ef9a9a'
  const COLOR_CONFLICT_BORDER = '#e53935'
  const COLOR_CURRENT_BG = '#ffcc80'
  const COLOR_CURRENT_BORDER = '#f57c00'
  const COLOR_EMPTY_BG = '#fafafa'
  const COLOR_EMPTY_BORDER = '#ececec'

  const cells: React.ReactNode[] = []

  // 表头行
  cells.push(<div key="tl" style={{ width: LABEL_W, height: CELL }} />)
  for (const d of DAY_LABELS) {
    cells.push(
      <div
        key={`h-${d}`}
        style={{
          width: CELL,
          height: CELL,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          fontSize: 9,
          color: '#999',
        }}
      >
        {d}
      </div>,
    )
  }

  // 数据行
  for (const p of PERIODS) {
    cells.push(
      <div
        key={`l-${p}`}
        style={{
          width: LABEL_W,
          height: CELL,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          fontSize: 8,
          color: '#bbb',
        }}
      >
        {p}
      </div>,
    )
    for (let di = 0; di < 7; di++) {
      const w = di + 1
      const isCurrent = coursePeriods.get(w)?.has(p) ?? false
      const isExisting = occupied.get(w)?.has(p) ?? false
      // 只有同时属于当前课程和已有课程的时间段才叫冲突
      const isConflictCell = isCurrent && isExisting

      cells.push(
        <div
          key={`${p}-${w}`}
          style={{
            width: CELL,
            height: CELL,
            borderRadius: 2,
            background: isConflictCell
              ? COLOR_CONFLICT_BG
              : isCurrent
                ? COLOR_CURRENT_BG
                : isExisting
                  ? COLOR_EXISTING_BG
                  : COLOR_EMPTY_BG,
            border: isConflictCell
              ? `1px solid ${COLOR_CONFLICT_BORDER}`
              : isCurrent
                ? `1px solid ${COLOR_CURRENT_BORDER}`
                : isExisting
                  ? `1px solid ${COLOR_EXISTING_BORDER}`
                  : `1px solid ${COLOR_EMPTY_BORDER}`,
            transition: 'background 0.15s',
          }}
        />,
      )
    }
  }

  return (
    <div style={{ marginTop: 4 }}>
      <div
        style={{
          display: 'flex',
          gap: 12,
          fontSize: 10,
          color: '#888',
          marginBottom: 4,
        }}
      >
        <span style={{ fontWeight: 500 }}>课表</span>
        <span>
          <span style={{ color: '#1976d2', fontWeight: 700 }}>■</span> 已有
        </span>
        <span>
          <span style={{ color: isConflict ? '#e53935' : '#f57c00', fontWeight: 700 }}>■</span>{' '}
          {isConflict ? '冲突' : '当前'}
        </span>
      </div>
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: `${LABEL_W}px repeat(7, ${CELL}px)`,
          gap: `${GAP}px`,
          width: 'fit-content',
        }}
      >
        {cells}
      </div>
    </div>
  )
}

export default function CourseCard({ course, isConflict = false, onSelect, schedule, keyword = '', checked = false, onToggle, onAddToPlan }: CourseCardProps) {
  const remainingRate = course.capacity > 0
    ? Math.round((course.remaining / course.capacity) * 100)
    : 0
  const isFull = course.remaining <= 0

  const isDisabled = isConflict || !onSelect || isFull
  const disabledTitle = isFull ? '该课程已满' : isConflict ? '已选课程，不可重复选课' : '点击选课'

  const checkboxDisabled = isDisabled

  return (
    <div style={{
      border: isConflict ? '1px solid #ffcdd2' : isFull ? '1px solid #e0e0e0' : '1px solid #e0e0e0',
      borderRadius: 8,
      padding: 16,
      display: 'flex',
      flexDirection: 'column',
      gap: 8,
      background: isConflict ? '#fff5f5' : isFull ? '#fafafa' : '#fff',
      boxShadow: isFull ? 'none' : '0 1px 3px rgba(0,0,0,0.08)',
      opacity: isFull ? 0.5 : checked ? 1 : 0.85,
      transition: 'opacity 0.15s, box-shadow 0.15s',
      outline: checked ? '2px solid #1a73e8' : 'none',
      outlineOffset: checked ? -2 : 0,
    }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 8 }}>
        {/* 复选框 — 批量选课勾选 */}
        {onToggle && (
          <label
            onClick={(e) => { e.stopPropagation() }}
            style={{
              display: 'flex',
              alignItems: 'center',
              cursor: checkboxDisabled ? 'not-allowed' : 'pointer',
              opacity: checkboxDisabled ? 0.4 : 1,
              flexShrink: 0,
              paddingTop: 2,
            }}
            title={checkboxDisabled ? disabledTitle : (checked ? '取消勾选' : '加入批量选课')}
          >
            <input
              type="checkbox"
              checked={checked}
              disabled={checkboxDisabled}
              onChange={onToggle}
              style={{
                width: 18,
                height: 18,
                cursor: checkboxDisabled ? 'not-allowed' : 'pointer',
                accentColor: '#1a73e8',
              }}
            />
          </label>
        )}
        <div style={{ flex: 1, minWidth: 0 }}>
          <h3 style={{ margin: 0, fontSize: 16, fontWeight: 600, color: isFull ? '#999' : undefined }}>
            {highlightText(course.name, keyword, course.matched_fields?.includes('name') ?? false)}
          </h3>
          <span style={{ fontSize: 12, color: isFull ? '#bbb' : '#666' }}>
            {highlightText(course.course_code, keyword, course.matched_fields?.includes('course_code') ?? false)} · {course.seq_code}
          </span>
        </div>
        {isFull ? (
          <div style={{
            background: '#f5f5f5',
            color: '#999',
            padding: '2px 8px',
            borderRadius: 4,
            fontSize: 12,
            fontWeight: 600,
            whiteSpace: 'nowrap',
          }}>
            已满
          </div>
        ) : (
          <div style={{
            background: remainingRate > 30 ? '#e8f5e9' : remainingRate > 0 ? '#fff3e0' : '#ffebee',
            color: remainingRate > 30 ? '#2e7d32' : remainingRate > 0 ? '#e65100' : '#c62828',
            padding: '2px 8px',
            borderRadius: 4,
            fontSize: 12,
            fontWeight: 600,
            whiteSpace: 'nowrap',
          }}>
            余 {course.remaining}/{course.capacity}
          </div>
        )}
      </div>

      <div style={{ fontSize: 14, color: '#444', display: 'flex', flexDirection: 'column', gap: 4 }}>
        {course.teachers.length > 0 && (
          <div>👨‍🏫 {course.teachers.map((t, i) => (
            <span key={i}>
              {i > 0 && '、'}
              {highlightText(t, keyword, course.matched_fields?.includes('teachers') ?? false)}
            </span>
          ))}</div>
        )}
        {course.time_slots.length > 0 && (
          <div>🕐 {formatTimeSlots(course.time_slots)}</div>
        )}
        {course.week_desc && (
          <div style={{ fontSize: 12, color: '#666' }}>📅 {course.week_desc}</div>
        )}
        {course.classroom && (
          <div>📍 {course.campus} {course.classroom}</div>
        )}
        <div style={{ display: 'flex', gap: 12, fontSize: 12, color: '#888', flexWrap: 'wrap' }}>
          {course.credit > 0 && <span>学分: {course.credit}</span>}
          {course.exam_type && <span>{course.exam_type}</span>}
          {course.course_category && (
            <span style={{
              background: '#e3f2fd', color: '#1565c0',
              padding: '1px 6px', borderRadius: 3,
            }}>
              {course.course_category}
            </span>
          )}
          {course.department && <span>{course.department}</span>}
          {course.selection_mode && (
            <span style={{ color: course.selection_mode === '直选式' ? '#2e7d32' : '#e65100' }}>
              {course.selection_mode}
            </span>
          )}
        </div>
        {course.restriction && (
          <div style={{ fontSize: 11, color: '#bbb', lineHeight: 1.3 }}>
            限制: {course.restriction.length > 80 ? course.restriction.slice(0, 80) + '...' : course.restriction}
          </div>
        )}
      </div>

      {/* 选中概率进度条 */}
      <div style={{ marginTop: 2 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11, color: '#666', marginBottom: 2 }}>
          <span>选中概率</span>
          <span style={{ fontWeight: 600 }}>{(course.selection_probability * 100).toFixed(0)}%</span>
        </div>
        <div style={{
          height: 6,
          borderRadius: 3,
          background: '#e8e8e8',
          overflow: 'hidden',
        }}>
          <div style={{
            height: '100%',
            width: `${course.selection_probability * 100}%`,
            borderRadius: 3,
            background: course.selection_probability >= 0.7
              ? '#4caf50'
              : course.selection_probability >= 0.3
                ? '#ff9800'
                : '#f44336',
            transition: 'width 0.3s ease',
          }} />
        </div>
      </div>

      {/* 迷你课表预览: 已有课程蓝 / 当前课程(橙/红) */}
      {schedule && (
        <TimetableMini
          schedule={schedule}
          courseSlots={course.time_slots}
          courseCode={course.course_code}
          isConflict={isConflict}
        />
      )}

      <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 4 }}>
        {onToggle && (
          <button
            disabled={checkboxDisabled}
            title={checkboxDisabled ? disabledTitle : '加入批量选课队列'}
            onClick={onToggle}
            style={{
              padding: '5px 12px',
              border: `1px solid ${checked ? '#1a73e8' : '#ddd'}`,
              borderRadius: 4,
              fontSize: 12,
              cursor: checkboxDisabled ? 'not-allowed' : 'pointer',
              background: checked ? '#e8f0fe' : '#fff',
              color: checked ? '#1a73e8' : checkboxDisabled ? '#bbb' : '#555',
              fontWeight: 500,
              whiteSpace: 'nowrap',
            }}
          >
            {checked ? '✓ 已勾选' : '勾选'}
          </button>
        )}
        {onAddToPlan && (
          <button
            title="加入模拟课表（模拟层可无视满员/冲突）"
            onClick={onAddToPlan}
            style={{
              padding: '5px 12px',
              border: '1px solid #ce93d8',
              borderRadius: 4,
              fontSize: 12,
              cursor: 'pointer',
              background: '#f3e5f5',
              color: '#6a1b9a',
              fontWeight: 500,
              whiteSpace: 'nowrap',
            }}
          >
            ＋模拟课表
          </button>
        )}
        <button
          disabled={isDisabled}
          title={disabledTitle}
          onClick={onSelect}
          style={{
            padding: '5px 12px',
            border: 'none',
            borderRadius: 4,
            fontSize: 13,
            cursor: isDisabled ? 'not-allowed' : 'pointer',
            background: isDisabled ? '#e0e0e0' : '#1a73e8',
            color: isDisabled ? '#999' : '#fff',
            fontWeight: 500,
            whiteSpace: 'nowrap',
          }}
        >
          {isConflict ? '已选' : isFull ? '已满' : '选课'}
        </button>
      </div>
    </div>
  )
}

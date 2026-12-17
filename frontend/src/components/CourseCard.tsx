/**
 * 课程信息卡片组件（任务 010 s2）
 *
 * 瘦高流媒体式卡片：课程名、课程号/班号/教师、学分、考核、类别、
 * 时间（节次 + 钟点）、校区/教学楼/教室、周次、余量/概率，
 * 以及铺满卡宽的 7×12 周内时段小课表。
 *
 * 小课表三态：
 *  - 本课程：课程类别色
 *  - 已选的其他课程：浅绿
 *  - 冲突：红色描边（只标冲突格，不整块填红）
 *
 * 已选 / 冲突课程显示徽标、禁用选课按钮与计数提示。
 * 卡片可点击打开共享课程详情抽屉；有评价数据时在课程名旁显示均分徽标，
 * 并让匹配到的教师名可点开教师评价抽屉。业务回调（选课、勾选、加入模拟课表）
 * 保持原有语义。
 */

import type { KeyboardEvent, MouseEvent, ReactNode } from 'react'
import type {
  CourseInfo,
  CourseRatingSummary,
  ScheduleCourse,
  TeacherRatingSummary,
} from '../api/client'
import RatingBadge from './RatingBadge'

interface CourseCardProps {
  course: CourseInfo
  /** 该课程是否已在当前课表中 */
  isSelected?: boolean
  /** 该课程是否与当前课表中的其他课程时间冲突 */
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
  /** 打开共享课程详情抽屉 */
  onOpenDetail?: () => void
  /** 批量解析得到的课程评价摘要；无数据时不渲染评分徽标 */
  courseRating?: CourseRatingSummary | null
  /** 批量解析得到的教师评价摘要；存在时教师名可点开评价抽屉 */
  teacherRating?: TeacherRatingSummary | null
  /** 打开教师评价抽屉 */
  onOpenTeacherRating?: (key: string) => void
}

type Tone = 'blue' | 'green' | 'amber' | 'violet' | 'teal' | 'rose'

const TONES: readonly Tone[] = ['blue', 'green', 'amber', 'violet', 'teal', 'rose']

const WEEKDAY_NAMES: Record<number, string> = {
  1: '周一', 2: '周二', 3: '周三', 4: '周四',
  5: '周五', 6: '周六', 7: '周日',
}

const DAY_LABELS = ['一', '二', '三', '四', '五', '六', '日']

/** 四川大学 12 节作息钟点，用于把节次换算为具体时间 */
const PERIOD_TIMES: ReadonlyArray<readonly [string, string]> = [
  ['08:15', '09:00'], ['09:10', '09:55'], ['10:15', '11:00'], ['11:10', '11:55'],
  ['13:50', '14:35'], ['14:45', '15:30'], ['15:40', '16:25'], ['16:45', '17:30'],
  ['17:40', '18:25'], ['19:20', '20:05'], ['20:15', '21:00'], ['21:10', '21:55'],
]

/** 根据课程类别稳定地分配一个类别色，避免每次渲染跳色 */
function toneFor(course: CourseInfo): Tone {
  const key = course.course_category || course.department || course.course_code
  let hash = 0
  for (let i = 0; i < key.length; i += 1) hash = (hash * 31 + key.charCodeAt(i)) >>> 0
  return TONES[hash % TONES.length]
}

function periodClock(start: number, duration: number): string {
  const from = PERIOD_TIMES[start - 1]?.[0]
  const to = PERIOD_TIMES[start + duration - 2]?.[1]
  return from && to ? `${from}–${to}` : ''
}

function highlightText(text: string, keyword: string, shouldHighlight: boolean): ReactNode {
  if (!keyword || !shouldHighlight) return text
  const idx = text.toLowerCase().indexOf(keyword.toLowerCase())
  if (idx === -1) return text
  return (
    <>
      {text.slice(0, idx)}
      <mark className="search-hl">{text.slice(idx, idx + keyword.length)}</mark>
      {text.slice(idx + keyword.length)}
    </>
  )
}

function slotsOverlap(a: CourseInfo['time_slots'][number], b: ScheduleCourse['time_slots'][number]): boolean {
  if (a.weekday !== b.weekday) return false
  const aEnd = a.start_period + a.duration
  const bEnd = b.start_period + b.duration
  return !(aEnd <= b.start_period || bEnd <= a.start_period)
}

function occupiedAt(slots: CourseInfo['time_slots'], weekday: number, period: number): boolean {
  return slots.some(slot => weekday === slot.weekday && period >= slot.start_period && period < slot.start_period + slot.duration)
}

/** 周内时段小课表（7 列 × 12 节，铺满卡宽） */
function TimetableMini({
  course,
  schedule,
  tone,
}: {
  course: CourseInfo
  schedule: ScheduleCourse[]
  tone: Tone
}) {
  const others = schedule.filter(item => item.course_code !== course.course_code)

  const heads = DAY_LABELS.map(day => (
    <span key={`head-${day}`} className="mw-head">{day}</span>
  ))

  const cells: ReactNode[] = []
  for (let period = 1; period <= 12; period += 1) {
    for (let weekday = 1; weekday <= 7; weekday += 1) {
      const own = occupiedAt(course.time_slots, weekday, period)
      const other = others.some(item => occupiedAt(item.time_slots, weekday, period))
      let cls = 'mw-cell'
      if (own && other) cls += ` conflict on tone-${tone}`
      else if (own) cls += ` on tone-${tone}`
      else if (other) cls += ' other'
      cells.push(<i key={`cell-${period}-${weekday}`} className={cls} />)
    }
  }

  return (
    <div className="mini-week">
      {heads}
      {cells}
    </div>
  )
}

/** 教务教师串可能带「*」主讲标记或空格，比较时去掉这些字符。 */
function normalizeTeacherName(name: string): string {
  return name.replace(/[*＊\s]/g, '')
}

export default function CourseCard({
  course,
  isSelected = false,
  isConflict = false,
  onSelect,
  schedule,
  keyword = '',
  checked = false,
  onToggle,
  onAddToPlan,
  onOpenDetail,
  courseRating = null,
  teacherRating = null,
  onOpenTeacherRating,
}: CourseCardProps) {
  const tone = toneFor(course)
  // 进度条按选中概率（0–1）显示，不再使用 remaining / capacity；
  // 名额数字与 low 颜色仍基于余量。
  const probabilityValue = Math.max(0, Math.min(1, course.selection_probability ?? 0))
  const isFull = course.remaining <= 0
  const selectionDisabled = !onSelect || isFull || isSelected || isConflict
  const toggleDisabled = isFull || isSelected || isConflict

  const disabledTitle = isSelected
    ? '已选课程，不可重复选课'
    : isConflict
      ? '与当前课表时间冲突'
      : isFull
        ? '该课程已满'
        : '点击选课'

  const status = isSelected
    ? { label: '已选', tone: 'success' }
    : isConflict
      ? { label: '冲突', tone: 'danger' }
      : isFull
        ? { label: '已满', tone: 'warning' }
        : { label: '可选', tone: '' }

  const selectLabel = isSelected ? '已选' : isConflict ? '冲突' : isFull ? '已满' : '选课'

  const conflictNames = schedule
    ? [...new Set(
      schedule
        .filter(item => item.course_code !== course.course_code)
        .filter(item => item.time_slots.some(other => course.time_slots.some(slot => slotsOverlap(slot, other))))
        .map(item => item.name),
    )]
    : []

  const probability = Math.round(probabilityValue * 100)

  const handleKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (!onOpenDetail) return
    if (event.target !== event.currentTarget) return
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault()
      onOpenDetail()
    }
  }

  const stop = (event: MouseEvent) => event.stopPropagation()

  return (
    <article
      className={`course-card${isSelected ? ' selected' : ''}${isConflict ? ' conflict' : ''}`}
      onClick={onOpenDetail}
      onKeyDown={onOpenDetail ? handleKeyDown : undefined}
      tabIndex={onOpenDetail ? 0 : undefined}
      role={onOpenDetail ? 'button' : undefined}
      aria-label={onOpenDetail ? `${course.name} 课程详情` : undefined}
    >
      <span className={`cc-accent tone-${tone}`} />
      <div className="cc-inner">
        <div className="cc-topline">
          <div className="cc-topline-left">
            {onToggle && (
              <input
                type="checkbox"
                className="cc-check"
                checked={checked}
                disabled={toggleDisabled}
                onChange={onToggle}
                onClick={stop}
                title={toggleDisabled ? disabledTitle : checked ? '取消勾选' : '加入批量选课'}
              />
            )}
            <span className="cc-code">
              {highlightText(course.course_code, keyword, course.matched_fields?.includes('course_code') ?? false)}
              {' '}· {course.seq_code} 班
            </span>
          </div>
          <span className={`tag ${status.tone} cc-status`}>{status.label}</span>
        </div>

        <div className="cc-title-row">
          <h3 className="cc-name">
            {highlightText(course.name, keyword, course.matched_fields?.includes('name') ?? false)}
          </h3>
          <RatingBadge
            avg={courseRating?.avg_rate}
            count={courseRating?.evaluation_count}
          />
        </div>

        <div className="cc-teacher">
          {course.teachers.length > 0
            ? course.teachers.map((teacher, index) => {
              const rated =
                teacherRating !== null &&
                onOpenTeacherRating !== undefined &&
                normalizeTeacherName(teacher) ===
                  normalizeTeacherName(teacherRating.name)
              return (
                <span key={teacher + index}>
                  {index > 0 && '、'}
                  {rated ? (
                    <button
                      type="button"
                      className="teacher-link"
                      title="查看教师评价"
                      onClick={(event) => {
                        event.stopPropagation()
                        onOpenTeacherRating(teacherRating.key)
                      }}
                    >
                      {highlightText(teacher, keyword, course.matched_fields?.includes('teachers') ?? false)}
                    </button>
                  ) : (
                    highlightText(teacher, keyword, course.matched_fields?.includes('teachers') ?? false)
                  )}
                </span>
              )
            })
            : '教师待定'}
          {course.credit > 0 && ` · ${course.credit} 学分`}
          {course.exam_type && ` · ${course.exam_type}`}
        </div>

        <div className="cc-tags">
          {course.course_category && <span className="tag blue">{course.course_category}</span>}
          {course.selection_mode && <span className="tag">{course.selection_mode}</span>}
          {isFull && !isSelected && !isConflict && <span className="tag warning">余量紧张</span>}
        </div>

        <div className="cc-info">
          <div className="cc-info-row">
            <span>时间</span>
            <div>
              {course.time_slots.length > 0
                ? course.time_slots.map((slot, index) => (
                  <p key={`${slot.weekday}-${slot.start_period}-${index}`}>
                    {WEEKDAY_NAMES[slot.weekday] || `周${slot.weekday}`}{' '}
                    {slot.start_period}-{slot.start_period + slot.duration - 1} 节
                    <em>{periodClock(slot.start_period, slot.duration)}</em>
                  </p>
                ))
                : '时间待定'}
            </div>
          </div>
          <div className="cc-info-row">
            <span>地点</span>
            <div>
              <p>{course.campus || '校区待定'}</p>
              {course.classroom && <p>{course.classroom}</p>}
            </div>
          </div>
          <div className="cc-info-row">
            <span>院系</span>
            <div>{course.department || '—'}{course.week_desc ? ` · ${course.week_desc}` : ''}</div>
          </div>
        </div>

        <div className="cc-seats">
          <div className="seats-line">
            <span className={`seats-num${course.remaining <= 10 ? ' low' : ''}`}>
              {course.remaining}
              <span>
                {" / "}
                {course.enrolled > 0 ? course.enrolled : course.capacity}
              </span>
            </span>
            <span className="prob">选中概率 {probability}%</span>
          </div>
          <div className="progress"><i style={{ width: `${probabilityValue * 100}%` }} /></div>
        </div>

        {schedule && (
          <div className="cc-week">
            <div className="cc-week-head"><span>周内时段</span><span>周一–周日 · 1–12 节</span></div>
            <TimetableMini course={course} schedule={schedule} tone={tone} />
            <div className="cc-week-legend">
              <span><i className={`lg-own tone-${tone}`} />本课程</span>
              <span><i className="lg-other" />已选</span>
              <span><i className="lg-conflict" />冲突</span>
            </div>
            {conflictNames.length > 0 && (
              <p className="cc-conflict-note">与 {conflictNames.join('、')} 时间冲突</p>
            )}
          </div>
        )}

        <div className="cc-footer">
          <div className="cc-actions">
            <button
              type="button"
              className="btn tonal sm"
              disabled={selectionDisabled}
              title={disabledTitle}
              onClick={(event) => { stop(event); onSelect?.() }}
            >
              {selectLabel}
            </button>
            {onAddToPlan && (
              <button
                type="button"
                className="btn ghost sm"
                title="加入模拟课表（模拟层可无视满员/冲突）"
                onClick={(event) => { stop(event); onAddToPlan() }}
              >
                ＋ 模拟课表
              </button>
            )}
          </div>
          {onOpenDetail && (
            <span
              className="text-btn"
              role="presentation"
              onClick={(event) => { stop(event); onOpenDetail() }}
            >
              详情 →
            </span>
          )}
        </div>
      </div>
    </article>
  )
}

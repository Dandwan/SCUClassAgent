/**
 * 共享课程详情抽屉（任务 010 s2 / s10）
 *
 * 展示课程基本信息、时间、地点、名额/概率与选课限制，底部提供选课与加入模拟课表。
 * 任务 010 s10 起展示评价摘要：课程均分、教师均分、评价数与查看入口；
 * 数据未启用或无匹配时优雅降级。课程视图不展示考勤频率。
 * 抽屉可复用父级批量解析结果（`rating`），否则打开时自行解析单门课程。
 */

import { useEffect, useMemo, useState } from 'react'
import { createPortal } from 'react-dom'
import type { RatingsResolved, TimeSlot } from '../api/client'
import { useCourseRating } from '../hooks/useRatings'
import RatingDrawer, { type RatingTarget } from './RatingDrawer'
import { RatingStars, formatScore } from './ratingDisplay'

/**
 * 抽屉所需的最小课程字段：课程目录的 CourseInfo 与真实课表的 ScheduleCourse
 * 都可直接传入。缺省字段用于真实课表（没有名额、概率、选课限制等信息）。
 */
export interface DrawerCourse {
  course_code: string
  seq_code: string
  name: string
  teachers: string[]
  credit: number
  course_category?: string
  time_slots: TimeSlot[]
  campus?: string
  classroom?: string
  week_desc?: string
  exam_type?: string
  department?: string
  selection_mode?: string
  restriction?: string
  capacity?: number
  remaining?: number
  enrolled?: number
  selection_probability?: number
}

interface CourseDetailDrawerProps {
  course: DrawerCourse | null
  open: boolean
  onClose: () => void
  onSelect?: () => void
  onAddToPlan?: () => void
  isSelected?: boolean
  isConflict?: boolean
  /** 只读模式：用于真实课表，隐藏名额/概率、选课限制与底部操作。 */
  readOnly?: boolean
  /**
   * 父级已解析的评价结果（课程列表页批量解析后复用）。
   * 省略时抽屉打开后自行请求单门课程的评价摘要。
   */
  rating?: RatingsResolved | null
}

const WEEKDAY_NAMES: Record<number, string> = {
  1: '周一', 2: '周二', 3: '周三', 4: '周四',
  5: '周五', 6: '周六', 7: '周日',
}

const PERIOD_TIMES: ReadonlyArray<readonly [string, string]> = [
  ['08:15', '09:00'], ['09:10', '09:55'], ['10:15', '11:00'], ['11:10', '11:55'],
  ['13:50', '14:35'], ['14:45', '15:30'], ['15:40', '16:25'], ['16:45', '17:30'],
  ['17:40', '18:25'], ['19:20', '20:05'], ['20:15', '21:00'], ['21:10', '21:55'],
]

function periodClock(start: number, duration: number): string {
  const from = PERIOD_TIMES[start - 1]?.[0]
  const to = PERIOD_TIMES[start + duration - 2]?.[1]
  return from && to ? `${from}–${to}` : ''
}

export default function CourseDetailDrawer({
  course,
  open,
  onClose,
  onSelect,
  onAddToPlan,
  isSelected = false,
  isConflict = false,
  readOnly = false,
  rating,
}: CourseDetailDrawerProps) {
  // 抽屉内打开的评价详情；打开时临时隐藏课程抽屉，关闭后回到课程详情。
  const [ratingTarget, setRatingTarget] = useState<RatingTarget | null>(null)
  const visible = open && course !== null && ratingTarget === null
  const courseCode = course?.course_code ?? ''
  const seqCode = course?.seq_code ?? ''

  // 关闭抽屉或切换到另一门课程时清除评价目标，避免下次打开残留。
  useEffect(() => {
    if (!open) setRatingTarget(null)
  }, [open, courseCode, seqCode])

  const ratingItem = useMemo(
    () =>
      course
        ? {
            course_code: course.course_code,
            seq_code: course.seq_code,
            course_name: course.name,
            teacher: course.teachers.join('、'),
            department: course.department ?? '',
          }
        : null,
    [course],
  )

  const courseRating = useCourseRating(
    ratingItem,
    open && rating === undefined && ratingTarget === null,
  )
  const resolvedRating = rating !== undefined ? rating : courseRating.rating
  const ratingsEnabled = courseRating.dataEnabled || Boolean(rating)

  // 打开时锁定页面滚动并支持 ESC 关闭
  useEffect(() => {
    if (!visible) return
    const previous = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    const handleKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', handleKey)
    return () => {
      document.body.style.overflow = previous
      window.removeEventListener('keydown', handleKey)
    }
  }, [visible, onClose])

  if (!course) return null

  const hasEnrollment = course.capacity !== undefined && course.remaining !== undefined
  const isFull = hasEnrollment && (course.remaining as number) <= 0
  const selectDisabled = isSelected || isConflict || isFull
  const ratio = hasEnrollment && (course.capacity as number) > 0
    ? Math.round(((course.remaining as number) / (course.capacity as number)) * 100)
    : 0
  const probability = Math.round((course.selection_probability ?? 0) * 100)
  const selectLabel = isSelected ? '已选' : isConflict ? '存在冲突' : isFull ? '已满' : '选课'

  return (
    <>
      <div className={`scrim${visible ? ' open' : ''}`} onClick={onClose} aria-hidden="true" />
      <aside
        className={`sheet${visible ? ' open' : ''}`}
        aria-label="课程详情"
        aria-hidden={!visible}
      >
        <header className="sheet-head">
          <div>
            <p className="overline">{course.course_code} · {course.seq_code} 班</p>
            <h2>{course.name}</h2>
            <div className="tag-row">
              {course.course_category && <span className="tag blue">{course.course_category}</span>}
              {isSelected && <span className="tag success">已选</span>}
              {isConflict && <span className="tag danger">时间冲突</span>}
              {course.selection_mode && <span className="tag">{course.selection_mode}</span>}
            </div>
          </div>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="关闭">
            <svg viewBox="0 0 24 24" className="icon" aria-hidden="true">
              <path d="M6 6l12 12M18 6L6 18" />
            </svg>
          </button>
        </header>

        <div className="sheet-body">
          <section className="detail-section">
            <h3>基本信息</h3>
            <div className="detail-grid">
              <div><span>课程号 / 课序号</span><strong>{course.course_code} · {course.seq_code}</strong></div>
              <div><span>教师</span><strong>{course.teachers.length > 0 ? course.teachers.join('、') : '待定'}</strong></div>
              <div><span>学分</span><strong>{course.credit > 0 ? `${course.credit} 学分` : '—'}</strong></div>
              <div><span>考核方式</span><strong>{course.exam_type || '—'}</strong></div>
              <div><span>课程类别</span><strong>{course.course_category || '—'}</strong></div>
              <div><span>选课模式</span><strong>{course.selection_mode || '—'}</strong></div>
              <div><span>开课院系</span><strong>{course.department || '—'}</strong></div>
              <div><span>教学周</span><strong>{course.week_desc || '—'}</strong></div>
            </div>
          </section>

          <section className="detail-section">
            <h3>上课时间</h3>
            {course.time_slots.length > 0
              ? course.time_slots.map((slot, index) => (
                <div className="detail-time" key={`${slot.weekday}-${slot.start_period}-${index}`}>
                  <span className="dt-day">{WEEKDAY_NAMES[slot.weekday] || `周${slot.weekday}`}</span>
                  <span className="dt-clock">
                    {slot.start_period}-{slot.start_period + slot.duration - 1} 节 · {periodClock(slot.start_period, slot.duration)}
                  </span>
                  <span className="dt-weeks">{course.week_desc || ''}</span>
                </div>
              ))
              : <p className="detail-note">暂未获取到上课时间。</p>}
          </section>

          <section className="detail-section">
            <h3>上课地点</h3>
            <p className="detail-place">
              <svg viewBox="0 0 24 24" className="icon" aria-hidden="true">
                <path d="M12 21s7-5.4 7-11a7 7 0 1 0-14 0c0 5.6 7 11 7 11z" />
                <circle cx="12" cy="10" r="2.4" />
              </svg>
              {[course.campus, course.classroom].filter(Boolean).join(' · ') || '地点待定'}
            </p>
          </section>

          {!readOnly && hasEnrollment && (
            <section className="detail-section">
              <h3>名额与概率</h3>
              <div className="detail-progress">
                <span>剩余名额</span>
                <strong>
                  {(course.remaining as number)} /{" "}
                  {(course.enrolled ?? 0) > 0
                    ? (course.enrolled as number)
                    : (course.capacity as number)}
                </strong>
              </div>
              <div className="progress"><i style={{ width: `${ratio}%` }} /></div>
              <p className="note">选中概率 {probability}%，按当前余量估算，仅供参考。</p>
            </section>
          )}

          <section className="detail-section">
            <h3>评价</h3>
            {courseRating.statusError ? (
              <p className="rating-empty">暂时无法读取评价数据，请稍后重试。</p>
            ) : courseRating.statusLoading ? (
              <p className="rating-empty">正在读取评价数据…</p>
            ) : !ratingsEnabled ? (
              <p className="rating-empty">
                评价数据未导入或未启用，可在设置页导入。
              </p>
            ) : courseRating.ratingLoading && !resolvedRating ? (
              <p className="rating-empty">正在读取评价数据…</p>
            ) : !resolvedRating?.matched ? (
              <p className="rating-empty">
                暂无评价数据。评价库未命中这门课或这位教师。
              </p>
            ) : (
              <div className="detail-rating">
                {resolvedRating.course && (
                  <div className="detail-rating-row">
                    <div className="left">
                      <span>课程均分</span>
                      <strong>{formatScore(resolvedRating.course.avg_rate)}</strong>
                      <RatingStars score={resolvedRating.course.avg_rate} size={10} />
                      <em>{resolvedRating.course.evaluation_count} 条</em>
                    </div>
                    <button
                      type="button"
                      className="text-btn"
                      onClick={() =>
                        setRatingTarget({ kind: 'course', key: resolvedRating.course!.key })
                      }
                    >
                      查看课程评价 →
                    </button>
                  </div>
                )}
                {resolvedRating.teacher && (
                  <div className="detail-rating-row">
                    <div className="left">
                      <span>教师均分</span>
                      <strong>{formatScore(resolvedRating.teacher.avg_rate)}</strong>
                      <RatingStars score={resolvedRating.teacher.avg_rate} size={10} />
                      <button
                        type="button"
                        className="teacher-link"
                        title="查看教师评价"
                        onClick={() =>
                          setRatingTarget({ kind: 'teacher', key: resolvedRating.teacher!.key })
                        }
                      >
                        {resolvedRating.teacher.name}
                      </button>
                      <em>{resolvedRating.teacher.evaluation_count} 条</em>
                    </div>
                    <button
                      type="button"
                      className="text-btn"
                      onClick={() =>
                        setRatingTarget({ kind: 'teacher', key: resolvedRating.teacher!.key })
                      }
                    >
                      查看教师评价 →
                    </button>
                  </div>
                )}
              </div>
            )}
          </section>

          {!readOnly && (
            <section className="detail-section">
              <h3>选课限制</h3>
              <p className="detail-note">{course.restriction || '无专业限制。'}</p>
            </section>
          )}
        </div>

        {!readOnly && (
          <footer className="sheet-foot">
            {onAddToPlan && (
              <button type="button" className="btn tonal" onClick={onAddToPlan}>
                加入模拟课表
              </button>
            )}
            <button
              type="button"
              className="btn primary"
              disabled={selectDisabled || !onSelect}
              title={isSelected ? '已选课程，不可重复选课' : isConflict ? '与当前课表时间冲突' : isFull ? '该课程已满' : '选课'}
              onClick={() => onSelect?.()}
            >
              {selectLabel}
            </button>
          </footer>
        )}
      </aside>

      {createPortal(
        <RatingDrawer
          key={ratingTarget ? `${ratingTarget.kind}|${ratingTarget.key}` : 'closed'}
          target={ratingTarget}
          enabled={courseRating.dataEnabled}
          onClose={() => setRatingTarget(null)}
          onNavigate={(next) => setRatingTarget(next)}
        />,
        document.body,
      )}
    </>
  )
}

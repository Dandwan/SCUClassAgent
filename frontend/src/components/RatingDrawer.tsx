/**
 * 教师 / 课程评价抽屉（任务 010 s9）
 *
 * 展示均分、评价数、分布、评价正文分页，并支持教师与课程互相跳转。
 * 课程不展示考勤频率；评价数据未启用或无数据时优雅降级。
 * 复用现有 `.scrim` / `.sheet` 抽屉样式。
 */

import { useEffect, useState } from 'react'
import {
  resolveRatings,
  type CourseRatingDetail,
  type RatingEvaluation,
  type TeacherRatingCourse,
  type TeacherRatingDetail,
} from '../api/client'
import { useRatingDetail, type RatingKind } from '../hooks/useRatings'
import {
  CHECK_LABELS,
  CHECK_COLORS,
  EXAM_LABELS,
  SCORE_LABELS,
  RatingExamChips,
  RatingScoreBars,
  RatingStack,
  RatingStars,
  dominantKey,
  formatRatingDate,
  formatScore,
} from './ratingDisplay'

export interface RatingTarget {
  kind: RatingKind
  key: string
}

interface RatingDrawerProps {
  target: RatingTarget | null
  enabled: boolean
  onClose: () => void
  onNavigate: (target: RatingTarget) => void
}

const PAGE_SIZE = 20

function EvaluationItem({
  evaluation,
  kind,
}: {
  evaluation: RatingEvaluation
  kind: RatingKind
}) {
  return (
    <div className="evaluation">
      <div className="eval-head">
        <RatingStars score={evaluation.rate} size={10} />
        <strong>{formatScore(evaluation.rate)}</strong>
        <span className="date">{formatRatingDate(evaluation.created_at)}</span>
      </div>
      {kind === 'teacher' && evaluation.course_name && (
        <div className="eval-course">{evaluation.course_name}</div>
      )}
      {kind === 'course' && evaluation.joint_course && (
        <div className="eval-course">合上课程</div>
      )}
      {evaluation.description && (
        <p className="eval-text">{evaluation.description}</p>
      )}
      <div className="eval-meta">
        {kind === 'teacher' && evaluation.check_probability !== null && (
          <span>
            点名：
            {CHECK_LABELS[String(evaluation.check_probability)] ??
              evaluation.check_probability}
          </span>
        )}
        {evaluation.score !== null && (
          <span>
            给分：
            {SCORE_LABELS[String(evaluation.score)] ?? evaluation.score}
          </span>
        )}
        {evaluation.exam_method !== null && (
          <span>
            {EXAM_LABELS[String(evaluation.exam_method)] ??
              `考核 ${evaluation.exam_method}`}
          </span>
        )}
      </div>
    </div>
  )
}

export default function RatingDrawer({
  target,
  enabled,
  onClose,
  onNavigate,
}: RatingDrawerProps) {
  const visible = target !== null
  const [offset, setOffset] = useState(0)
  const [resolvingCourse, setResolvingCourse] = useState<string | null>(null)
  const [notice, setNotice] = useState('')

  const detailQuery = useRatingDetail(
    target?.kind ?? null,
    target?.key ?? null,
    offset,
    PAGE_SIZE,
    enabled,
  )

  // 抽屉打开时锁定页面滚动，支持 ESC 关闭。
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

  const detail = detailQuery.data
  const teacherDetail =
    target?.kind === 'teacher' ? (detail as TeacherRatingDetail | undefined) : undefined
  const courseDetail =
    target?.kind === 'course' ? (detail as CourseRatingDetail | undefined) : undefined

  const title = teacherDetail?.name ?? courseDetail?.display_name ?? '评价详情'
  const overline = target?.kind === 'course' ? '课程评价' : '教师评价'

  const evaluations = detail?.evaluations
  const total = evaluations?.total ?? 0
  const limit = evaluations?.limit ?? PAGE_SIZE
  const canPrev = offset > 0
  const canNext = offset + limit < total

  async function openRelatedCourse(course: TeacherRatingCourse) {
    if (!teacherDetail) return
    const id = course.id || course.name
    setNotice('')
    setResolvingCourse(id)
    try {
      const res = await resolveRatings({
        course_name: course.name,
        teacher: teacherDetail.name,
        department: '',
      })
      const key = res.success ? res.data?.course?.key : undefined
      if (key) {
        onNavigate({ kind: 'course', key })
      } else {
        setNotice(`「${course.name}」暂无课程评价`)
      }
    } catch (error) {
      setNotice(error instanceof Error ? error.message : '解析课程评价失败')
    } finally {
      setResolvingCourse(null)
    }
  }

  return (
    <>
      <div className={`scrim${visible ? ' open' : ''}`} onClick={onClose} aria-hidden="true" />
      <aside
        className={`sheet${visible ? ' open' : ''}`}
        aria-label="评价详情"
        aria-hidden={!visible}
      >
        <header className="sheet-head">
          <div>
            <p className="overline">{overline}</p>
            <h2>{title}</h2>
            <div className="tag-row">
              {teacherDetail && (
                <>
                  {teacherDetail.college && (
                    <span className="tag blue">{teacherDetail.college}</span>
                  )}
                  <span className="tag">{teacherDetail.evaluation_count} 条评价</span>
                  <span className="tag">{teacherDetail.course_count} 门课程</span>
                </>
              )}
              {courseDetail && (
                <>
                  <span className="tag blue">{courseDetail.course_count} 个班级</span>
                  <span className="tag">{courseDetail.evaluation_count} 条评价</span>
                  <span className="tag">{courseDetail.teacher_count} 位教师</span>
                </>
              )}
            </div>
          </div>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="关闭">
            <svg viewBox="0 0 24 24" className="icon" aria-hidden="true">
              <path d="M6 6l12 12M18 6L6 18" />
            </svg>
          </button>
        </header>

        <div className="sheet-body">
          {!target && <div className="empty-state">暂无评价详情。</div>}

          {target && !enabled && (
            <div className="empty-state">评价数据未启用，请先在设置页导入。</div>
          )}

          {target && enabled && detailQuery.isError && (
            <div className="empty-state">
              {detailQuery.error instanceof Error
                ? detailQuery.error.message
                : '无法加载评价详情，请稍后重试。'}
            </div>
          )}

          {target && enabled && !detailQuery.isError && !detail && (
            <div className="empty-state">加载中…</div>
          )}

          {teacherDetail && (
            <>
              <div className="rating-summary">
                <div className="rating-summary-main">
                  <strong>{formatScore(teacherDetail.avg_rate)}</strong>
                  <div>
                    <RatingStars score={teacherDetail.avg_rate} size={15} />
                    <span className="count">
                      {teacherDetail.evaluation_count} 条脱敏评价
                    </span>
                  </div>
                </div>
                <div className="rating-summary-tags">
                  {teacherDetail.college && (
                    <span className="tag blue">{teacherDetail.college}</span>
                  )}
                  <span className="tag">
                    点名：
                    {CHECK_LABELS[dominantKey(teacherDetail.stats.check_dist)] ?? '暂无'}
                  </span>
                  <span className="tag">
                    给分：
                    {SCORE_LABELS[dominantKey(teacherDetail.stats.score_dist)]
                      ? `${SCORE_LABELS[dominantKey(teacherDetail.stats.score_dist)]}居多`
                      : '暂无'}
                  </span>
                </div>
              </div>

              <div className="rating-stats">
                <div>
                  <span>评价数</span>
                  <strong>{teacherDetail.evaluation_count}</strong>
                </div>
                <div>
                  <span>课程数</span>
                  <strong>{teacherDetail.course_count}</strong>
                </div>
                <div>
                  <span>点名频率</span>
                  <strong>
                    {CHECK_LABELS[dominantKey(teacherDetail.stats.check_dist)] ?? '暂无'}
                  </strong>
                </div>
              </div>

              <div className="rating-section">
                <h3>点名频率</h3>
                <div className="dist-block">
                  <RatingStack
                    dist={teacherDetail.stats.check_dist}
                    labels={CHECK_LABELS}
                    colors={CHECK_COLORS}
                  />
                </div>
              </div>
              <div className="rating-section">
                <h3>给分分布</h3>
                <RatingScoreBars dist={teacherDetail.stats.score_dist} />
              </div>
              <div className="rating-section">
                <h3>考核方式</h3>
                <RatingExamChips dist={teacherDetail.stats.exam_dist} />
              </div>
            </>
          )}

          {courseDetail && (
            <>
              <div className="rating-summary">
                <div className="rating-summary-main">
                  <strong>{formatScore(courseDetail.avg_rate)}</strong>
                  <div>
                    <RatingStars score={courseDetail.avg_rate} size={15} />
                    <span className="count">
                      {courseDetail.evaluation_count} 条脱敏评价
                    </span>
                  </div>
                </div>
                <div className="rating-summary-tags">
                  <span className="tag blue">{courseDetail.course_count} 个班级</span>
                  <span className="tag">
                    给分：
                    {SCORE_LABELS[dominantKey(courseDetail.stats.score_dist)]
                      ? `${SCORE_LABELS[dominantKey(courseDetail.stats.score_dist)]}居多`
                      : '暂无'}
                  </span>
                </div>
              </div>

              <div className="rating-stats">
                <div>
                  <span>评价数</span>
                  <strong>{courseDetail.evaluation_count}</strong>
                </div>
                <div>
                  <span>班级数</span>
                  <strong>{courseDetail.course_count}</strong>
                </div>
                <div>
                  <span>教师数</span>
                  <strong>{courseDetail.teacher_count}</strong>
                </div>
              </div>

              <div className="rating-section">
                <h3>给分分布</h3>
                <RatingScoreBars dist={courseDetail.stats.score_dist} />
              </div>
              <div className="rating-section">
                <h3>考核方式</h3>
                <RatingExamChips dist={courseDetail.stats.exam_dist} />
              </div>
            </>
          )}

          {detail && (
            <div className="rating-section">
              <h3>评价明细</h3>
              {evaluations && evaluations.items.length > 0 ? (
                evaluations.items.map((evaluation) => (
                  <EvaluationItem
                    key={evaluation.id}
                    evaluation={evaluation}
                    kind={target?.kind ?? 'teacher'}
                  />
                ))
              ) : (
                <p className="rating-empty">暂无评价正文。</p>
              )}
              {total > limit && (
                <div className="rating-pagination">
                  <button
                    type="button"
                    className="btn ghost sm"
                    disabled={!canPrev}
                    onClick={() => setOffset(Math.max(0, offset - limit))}
                  >
                    上一页
                  </button>
                  <span>
                    第 {Math.min(offset + 1, total)}–
                    {Math.min(offset + (evaluations?.items.length ?? 0), total)} 条 / 共{' '}
                    {total} 条
                  </span>
                  <button
                    type="button"
                    className="btn ghost sm"
                    disabled={!canNext}
                    onClick={() => setOffset(offset + limit)}
                  >
                    下一页
                  </button>
                </div>
              )}
            </div>
          )}

          {teacherDetail && (
            <div className="rating-section">
              <h3>开设课程</h3>
              {teacherDetail.courses.length > 0 ? (
                <div className="course-teacher-list">
                  {teacherDetail.courses.map((course) => {
                    const id = course.id || course.name
                    return (
                      <button
                        key={id}
                        type="button"
                        onClick={() => void openRelatedCourse(course)}
                        disabled={resolvingCourse === id}
                      >
                        <span>{course.name}</span>
                        <span>
                          {resolvingCourse === id
                            ? '解析中…'
                            : course.rate !== null
                              ? `${formatScore(course.rate)} ★`
                              : '查看 →'}
                        </span>
                      </button>
                    )
                  })}
                </div>
              ) : (
                <p className="rating-empty">暂无关联课程。</p>
              )}
              {notice && <p className="note">{notice}</p>}
            </div>
          )}

          {courseDetail && (
            <div className="rating-section">
              <h3>授课教师</h3>
              {courseDetail.teachers.length > 0 ? (
                <div className="course-teacher-list">
                  {courseDetail.teachers.map((teacher) => (
                    <button
                      key={teacher.key}
                      type="button"
                      onClick={() => onNavigate({ kind: 'teacher', key: teacher.key })}
                    >
                      <span>
                        {teacher.name}
                        {teacher.college ? ` · ${teacher.college}` : ''}
                      </span>
                      <span>查看 →</span>
                    </button>
                  ))}
                </div>
              ) : (
                <p className="rating-empty">暂无关联教师。</p>
              )}
            </div>
          )}
        </div>
      </aside>
    </>
  )
}

/**
 * 评价库页面（任务 010 s9）
 *
 * 教师 / 课程搜索、数据状态、结果卡片、未导入引导与空状态。
 * 教师卡显示均分、评价数、点名/给分摘要；课程卡显示均分、评价数、
 * 班级与教师数，不展示考勤频率。点击卡片打开评价抽屉。
 */

import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import {
  type CourseRatingSummary,
  type RatingsCourseSearchResult,
  type RatingsTeacherSearchResult,
  type TeacherRatingSummary,
} from '../api/client'
import { useRatingSearch, useRatingsStatus } from '../hooks/useRatings'
import RatingDrawer, { type RatingTarget } from '../components/RatingDrawer'
import {
  CHECK_LABELS,
  CHECK_COLORS,
  SCORE_LABELS,
  RatingStack,
  RatingStars,
  dominantKey,
  formatScore,
} from '../components/ratingDisplay'

const PAGE_SIZE = 20

type RatingTab = 'teacher' | 'course'

function formatCount(value: number | null | undefined): string {
  return Number(value ?? 0).toLocaleString('zh-CN')
}

function formatDate(value: string | null | undefined): string {
  if (!value) return ''
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return value.slice(0, 10)
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${date.getFullYear()}-${month}-${day}`
}

function TeacherCard({
  teacher,
  onOpen,
}: {
  teacher: TeacherRatingSummary
  onOpen: () => void
}) {
  const checkKey = dominantKey(teacher.check_dist)
  const scoreKey = dominantKey(teacher.score_dist)
  return (
    <article
      className="rating-card"
      role="button"
      tabIndex={0}
      onClick={onOpen}
      onKeyDown={(event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault()
          onOpen()
        }
      }}
    >
      <div className="rc-top">
        <span className="rc-avatar">{teacher.name.slice(0, 1)}</span>
        <div className="rc-identity">
          <h3>{teacher.name}</h3>
          <p>
            {teacher.college || '未知学院'} · {teacher.course_count} 门课程
          </p>
        </div>
        <div className="rc-score">
          <strong>{formatScore(teacher.avg_rate)}</strong>
          <RatingStars score={teacher.avg_rate} size={10} />
          <em>{teacher.evaluation_count} 条评价</em>
        </div>
      </div>
      <div className="rc-tags">
        <span className="tag">点名：{CHECK_LABELS[checkKey] ?? '暂无'}</span>
        <span className="tag">
          给分：{SCORE_LABELS[scoreKey] ? `${SCORE_LABELS[scoreKey]}居多` : '暂无'}
        </span>
      </div>
      <div className="rc-dist">
        <div className="rc-dist-label">
          <span>点名频率</span>
          <span>共 {teacher.evaluation_count} 条</span>
        </div>
        <RatingStack dist={teacher.check_dist} labels={CHECK_LABELS} colors={CHECK_COLORS} />
      </div>
      <div className="rc-foot">
        <span>{teacher.course_count} 门课程</span>
        <span className="text-btn">查看评价 →</span>
      </div>
    </article>
  )
}

function CourseCard({
  course,
  onOpen,
}: {
  course: CourseRatingSummary
  onOpen: () => void
}) {
  return (
    <article
      className="rating-card"
      role="button"
      tabIndex={0}
      onClick={onOpen}
      onKeyDown={(event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault()
          onOpen()
        }
      }}
    >
      <div className="rc-top">
        <span className="rc-avatar gold">{course.display_name.slice(0, 1)}</span>
        <div className="rc-identity">
          <h3>{course.display_name}</h3>
          <p>
            {course.course_count} 个班级 · {course.teacher_count} 位教师
          </p>
        </div>
        <div className="rc-score">
          <strong>{formatScore(course.avg_rate)}</strong>
          <RatingStars score={course.avg_rate} size={10} />
          <em>{course.evaluation_count} 条评价</em>
        </div>
      </div>
      <div className="rc-tags">
        <span className="tag">{course.course_count} 个班级</span>
        <span className="tag">{course.teacher_count} 位教师</span>
      </div>
      <div className="rc-foot">
        <span>{course.evaluation_count} 条评价</span>
        <span className="text-btn">查看评价 →</span>
      </div>
    </article>
  )
}

export default function RatingsPage() {
  const [tab, setTab] = useState<RatingTab>('teacher')
  const [input, setInput] = useState('')
  const [query, setQuery] = useState('')
  const [offset, setOffset] = useState(0)
  const [target, setTarget] = useState<RatingTarget | null>(null)

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setQuery(input.trim())
      setOffset(0)
    }, 300)
    return () => window.clearTimeout(timer)
  }, [input])

  const statusQuery = useRatingsStatus()
  const status = statusQuery.data
  const enabled = Boolean(status?.enabled)

  const searchQuery = useRatingSearch(tab, query, enabled, PAGE_SIZE, offset)
  const result = searchQuery.data
  const total = result?.total ?? 0
  const teacherItems =
    tab === 'teacher'
      ? (result as RatingsTeacherSearchResult | undefined)?.items ?? []
      : []
  const courseItems =
    tab === 'course'
      ? (result as RatingsCourseSearchResult | undefined)?.items ?? []
      : []
  const page = Math.floor(offset / PAGE_SIZE) + 1
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE))

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <p className="overline">教师评分与评价库</p>
          <h1>评价库</h1>
          <p className="lede">
            按教师或课程查看均分、点名与给分分布，以及脱敏后的评价正文。
          </p>
        </div>
        <div className="head-actions">
          <Link className="btn outline" to="/settings">
            管理数据
          </Link>
        </div>
      </div>

      <div className="card ratings-toolbar">
        <label className="searchbar">
          <svg viewBox="0 0 24 24" className="icon" aria-hidden="true">
            <circle cx="10.5" cy="10.5" r="6.5" />
            <path d="M15.5 15.5L21 21" />
          </svg>
          <input
            type="search"
            value={input}
            placeholder="搜索教师姓名、学院或课程名"
            disabled={!enabled}
            onChange={(event) => setInput(event.target.value)}
          />
        </label>
        <div className="segmented" id="ratingTabs">
          <button
            type="button"
            className={tab === 'teacher' ? 'active' : ''}
            disabled={!enabled}
            onClick={() => {
              setTab('teacher')
              setOffset(0)
            }}
          >
            教师
          </button>
          <button
            type="button"
            className={tab === 'course' ? 'active' : ''}
            disabled={!enabled}
            onClick={() => {
              setTab('course')
              setOffset(0)
            }}
          >
            课程
          </button>
        </div>
      </div>

      {statusQuery.isError && (
        <section className="card ratings-onboarding">
          <span className="onboarding-icon" aria-hidden="true">★</span>
          <h2>无法读取评价数据状态</h2>
          <p>请稍后重试，或确认后端服务是否正常。</p>
          <button
            type="button"
            className="btn primary"
            onClick={() => void statusQuery.refetch()}
          >
            重试
          </button>
        </section>
      )}

      {!statusQuery.isError && statusQuery.isLoading && (
        <div className="ratings-status">
          <span className="status-dot" />
          <span>正在读取评价数据状态…</span>
        </div>
      )}

      {!statusQuery.isError && !statusQuery.isLoading && !enabled && (
        <>
          <div className="ratings-status">
            <span className="status-dot" style={{ background: 'var(--amber)' }} />
            <span>{status?.data_present ? '评价数据已停用' : '尚未导入评价数据'}</span>
            <span className="muted">
              在设置页导入或启用后，这里会出现教师与课程评价。
            </span>
          </div>
          <section className="card ratings-onboarding">
            <span className="onboarding-icon" aria-hidden="true">★</span>
            <h2>{status?.data_present ? '评价数据已停用' : '尚未导入评价数据'}</h2>
            <p>
              {status?.data_present
                ? '评价数据已导入但当前处于停用状态。可以在设置页重新启用。'
                : '评价数据由用户自行导入并启用。导入后，课程卡片会显示评分徽标，教师名也可以点开查看评价。'}
            </p>
            <Link className="btn primary" to="/settings">
              {status?.data_present ? '前往设置启用' : '前往设置导入'}
            </Link>
          </section>
        </>
      )}

      {enabled && (
        <>
          <div className="ratings-status">
            <span className="status-dot" />
            <span>评价数据已启用</span>
            <span className="muted">
              {formatCount(status?.counts.teachers)} 位教师 ·{' '}
              {formatCount(status?.counts.courses)} 门课程 ·{' '}
              {formatCount(status?.counts.evaluations)} 条评价
              {status?.generated_at ? ` · 生成于 ${formatDate(status.generated_at)}` : ''}
            </span>
            <Link className="text-btn" to="/settings">
              管理 →
            </Link>
          </div>

          <p className="ratings-count">
            共 <strong>{formatCount(total)}</strong>{' '}
            {tab === 'teacher' ? '位教师' : '门课程'}
            {query ? ` · 匹配「${query}」` : ''}
          </p>

          {searchQuery.isLoading ? (
            <div className="empty-state">搜索中…</div>
          ) : searchQuery.isError ? (
            <div className="empty-state">
              {searchQuery.error instanceof Error
                ? searchQuery.error.message
                : '搜索失败，请稍后重试。'}
            </div>
          ) : total === 0 ? (
            <div className="empty-state">
              {query
                ? `没有匹配的${tab === 'teacher' ? '教师' : '课程'}，换个关键词试试。`
                : `评价库暂无${tab === 'teacher' ? '教师' : '课程'}数据。`}
            </div>
          ) : (
            <div className="ratings-grid">
              {tab === 'teacher'
                ? teacherItems.map((teacher) => (
                    <TeacherCard
                      key={teacher.key}
                      teacher={teacher}
                      onOpen={() => setTarget({ kind: 'teacher', key: teacher.key })}
                    />
                  ))
                : courseItems.map((course) => (
                    <CourseCard
                      key={course.key}
                      course={course}
                      onOpen={() => setTarget({ kind: 'course', key: course.key })}
                    />
                  ))}
            </div>
          )}

          {total > PAGE_SIZE && (
            <div className="rating-pagination">
              <button
                type="button"
                className="btn ghost sm"
                disabled={offset === 0}
                onClick={() => setOffset(Math.max(0, offset - PAGE_SIZE))}
              >
                上一页
              </button>
              <span>
                第 {page} / {pages} 页 · 共 {formatCount(total)} 条
              </span>
              <button
                type="button"
                className="btn ghost sm"
                disabled={offset + PAGE_SIZE >= total}
                onClick={() => setOffset(offset + PAGE_SIZE)}
              >
                下一页
              </button>
            </div>
          )}
        </>
      )}

      <RatingDrawer
        key={target ? `${target.kind}|${target.key}` : 'closed'}
        target={target}
        enabled={enabled}
        onClose={() => setTarget(null)}
        onNavigate={(next) => setTarget(next)}
      />
    </div>
  )
}

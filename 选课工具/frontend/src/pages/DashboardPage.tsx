/**
 * 概览页（任务 010 s3 重做）
 *
 * 统计卡（已选课程 / 总学分 / 尚有余量 / 课程缓存）、本周课表预览、
 * 今日安排、快捷操作与数据状态。所有数据来自现有 `useSchedule`、
 * `useCourses` 与全量缓存 hook，不使用假数据。
 */

import { useMemo, useState } from 'react'
import type { ReactNode } from 'react'
import { useNavigate } from 'react-router-dom'
import { useSchedule, useCourses, useFullCachedCourses } from '../hooks/useCourses'
import { CACHE_TTL } from '../utils/courseCache'
import ScheduleGrid from '../components/ScheduleGrid'
import CourseDetailDrawer from '../components/CourseDetailDrawer'
import type { ScheduleCourse } from '../api/client'

const WEEKDAY_NAMES: Record<number, string> = {
  1: '周一', 2: '周二', 3: '周三', 4: '周四',
  5: '周五', 6: '周六', 7: '周日',
}

const PERIOD_TIMES: ReadonlyArray<readonly [string, string]> = [
  ['08:15', '09:00'], ['09:10', '09:55'], ['10:15', '11:00'], ['11:10', '11:55'],
  ['13:50', '14:35'], ['14:45', '15:30'], ['15:40', '16:25'], ['16:45', '17:30'],
  ['17:40', '18:25'], ['19:20', '20:05'], ['20:15', '21:00'], ['21:10', '21:55'],
]

function todayWeekday(): number {
  const day = new Date().getDay()
  return day === 0 ? 7 : day
}

function periodClock(start: number, duration: number): string {
  const from = PERIOD_TIMES[start - 1]?.[0]
  const to = PERIOD_TIMES[start + duration - 2]?.[1]
  return from && to ? `${from}–${to}` : ''
}

function formatMoment(ts: number): string {
  const d = new Date(ts)
  return `${d.getMonth() + 1}月${d.getDate()}日 ${d.getHours().toString().padStart(2, '0')}:${d.getMinutes().toString().padStart(2, '0')}`
}

function relativeTime(ts: number): string {
  const diff = Date.now() - ts
  if (diff < 60 * 1000) return '刚刚'
  if (diff < 3600 * 1000) return `${Math.floor(diff / 60000)} 分钟前`
  if (diff < 86400 * 1000) return `${Math.floor(diff / 3600000)} 小时前`
  return `${Math.floor(diff / 86400000)} 天前`
}

function formatTTL(cachedAt: number): string {
  const remaining = CACHE_TTL - (Date.now() - cachedAt)
  if (remaining <= 0) return '已过期'
  const hours = Math.floor(remaining / 3600000)
  const mins = Math.floor((remaining % 3600000) / 60000)
  if (hours >= 24) return `${Math.floor(hours / 24)} 天 ${hours % 24} 小时`
  if (hours > 0) return `${hours} 小时 ${mins} 分`
  return `${mins} 分`
}

function courseKey(course: { course_code: string; seq_code?: string }): string {
  return `${course.course_code}/${course.seq_code ?? ''}`
}

export default function DashboardPage() {
  const navigate = useNavigate()
  const { data: scheduleRes, isLoading: scheduleLoading } = useSchedule()
  const { data: coursesRes, isLoading: coursesLoading } = useCourses()

  // 全量缓存：与课程页共享同一份数据。
  const { data: cachedCourses, dataUpdatedAt } = useFullCachedCourses('free')
  const cachedTotal = cachedCourses?.length
  const cachedRemainingCount = cachedCourses?.filter((c) => c.remaining > 0 && c.capacity > 0).length
  const cacheTimestamp = dataUpdatedAt ?? 0
  const hasCache = Boolean(cachedCourses && cachedCourses.length > 0)

  const scheduleCourses = useMemo(() => scheduleRes?.data ?? [], [scheduleRes?.data])
  const availableCourses = coursesRes?.data?.items || []
  const availableTotal = coursesRes?.data?.total ?? availableCourses.length

  const totalCredits = scheduleCourses.reduce((sum, c) => sum + c.credit, 0)
  const totalPeriods = scheduleCourses.reduce(
    (sum, c) => sum + c.time_slots.reduce((inner, slot) => inner + slot.duration, 0),
    0,
  )
  const displayTotal = cachedCourses ? cachedTotal : coursesLoading ? undefined : availableTotal
  const displayRemaining = cachedCourses
    ? cachedRemainingCount
    : coursesLoading
      ? undefined
      : availableCourses.filter((c) => c.remaining > 0).length

  const [detailCourse, setDetailCourse] = useState<ScheduleCourse | null>(null)

  const courseByKey = useMemo(() => {
    const map = new Map<string, ScheduleCourse>()
    scheduleCourses.forEach((course) => map.set(courseKey(course), course))
    return map
  }, [scheduleCourses])

  const today = todayWeekday()
  const todayCourses = useMemo(() => {
    return scheduleCourses
      .filter((course) => course.time_slots.some((slot) => slot.weekday === today))
      .sort((a, b) => {
        const sa = Math.min(...a.time_slots.filter((s) => s.weekday === today).map((s) => s.start_period))
        const sb = Math.min(...b.time_slots.filter((s) => s.weekday === today).map((s) => s.start_period))
        return sa - sb
      })
  }, [scheduleCourses, today])

  const todayPeriods = todayCourses.reduce(
    (sum, course) =>
      sum + course.time_slots.filter((slot) => slot.weekday === today).reduce((inner, slot) => inner + slot.duration, 0),
    0,
  )
  const firstTodaySlot = todayCourses[0]?.time_slots.find((slot) => slot.weekday === today)
  const firstTodayStart = firstTodaySlot ? PERIOD_TIMES[firstTodaySlot.start_period - 1]?.[0] : undefined

  const openDetail = (course: { course_code: string; seq_code?: string }) => {
    const full = courseByKey.get(courseKey(course))
    if (full) setDetailCourse(full)
  }

  const now = new Date()
  const dateLabel = `${now.getMonth() + 1} 月 ${now.getDate()} 日 · ${WEEKDAY_NAMES[today]}`

  let lede: string
  if (scheduleLoading) {
    lede = '正在加载课表…'
  } else if (scheduleCourses.length === 0) {
    lede = '还没有课表数据。登录并同步后，这里会显示本学期课程与今日安排。'
  } else if (todayCourses.length === 0) {
    lede = `今天没有课程安排。本学期已选 ${scheduleCourses.length} 门、${totalCredits} 学分。`
  } else {
    lede = `今天有 ${todayCourses.length} 段课程，${firstTodayStart ? `最早 ${firstTodayStart} 开始` : '详见下方安排'}。本学期已选 ${scheduleCourses.length} 门、${totalCredits} 学分。`
  }

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <p className="overline">{dateLabel}</p>
          <h1>概览</h1>
          <p className="lede">{lede}</p>
        </div>
        <div className="head-actions">
          <button type="button" className="btn outline" onClick={() => navigate('/courses')}>
            浏览可选课程
          </button>
          <button type="button" className="btn primary" onClick={() => navigate('/schedule')}>
            查看完整课表
          </button>
        </div>
      </div>

      <div className="stats">
        <StatCard
          tone="blue"
          label="已选课程"
          value={scheduleLoading ? '…' : String(scheduleCourses.length)}
          unit="门"
          note="来自当前课表"
          icon={<path d="M4 5.5A1.5 1.5 0 0 1 5.5 4H11v16H5.5A1.5 1.5 0 0 1 4 18.5zM20 5.5A1.5 1.5 0 0 0 18.5 4H13v16h5.5a1.5 1.5 0 0 0 1.5-1.5z" />}
        />
        <StatCard
          tone="green"
          label="总学分"
          value={scheduleLoading ? '…' : String(totalCredits)}
          unit="分"
          note="已选课程合计"
          icon={<><circle cx="12" cy="9" r="5" /><path d="M8.5 13L7 21l5-2.6L17 21l-1.5-8" /></>}
        />
        <StatCard
          tone="amber"
          label="尚有余量"
          value={displayRemaining !== undefined ? String(displayRemaining) : '…'}
          unit="门"
          note={displayTotal !== undefined ? `全量目录 ${displayTotal} 门` : '正在读取课程缓存'}
          icon={<path d="M5 20v-9M10 20V7M15 20v-6M20 20V4" />}
        />
        <StatCard
          tone="violet"
          label="课程缓存"
          value={hasCache && cacheTimestamp > 0 ? relativeTime(cacheTimestamp) : '未缓存'}
          note={hasCache ? `有效 3 天 · 剩余 ${formatTTL(cacheTimestamp)}` : '前往可选课程页同步'}
          icon={<><ellipse cx="12" cy="6" rx="7" ry="3" /><path d="M5 6v6c0 1.7 3.1 3 7 3s7-1.3 7-3V6M5 12v6c0 1.7 3.1 3 7 3s7-1.3 7-3v-6" /></>}
        />
      </div>

      <div className="dash-grid">
        <section className="card schedule-preview">
          <div className="card-head">
            <div>
              <h2>本周课表</h2>
              <p className="card-sub">
                {scheduleLoading
                  ? '正在加载…'
                  : `${scheduleCourses.length} 门课程 · ${totalPeriods} 节`}
              </p>
            </div>
            <button type="button" className="text-btn" onClick={() => navigate('/schedule')}>
              完整课表 →
            </button>
          </div>
          {scheduleLoading ? (
            <div className="empty-state">加载中…</div>
          ) : scheduleCourses.length === 0 ? (
            <div className="empty-state">暂无课表数据</div>
          ) : (
            <ScheduleGrid courses={scheduleCourses} compact onCourseClick={openDetail} />
          )}
        </section>

        <aside className="dash-side">
          <section className="card">
            <div className="card-head">
              <div>
                <h2>今日安排</h2>
                <p className="card-sub">
                  {WEEKDAY_NAMES[today]} · {todayCourses.length} 段课程 · {todayPeriods} 节
                </p>
              </div>
            </div>
            <ol className="timeline">
              {todayCourses.length === 0 ? (
                <li className="timeline-empty">今天没有课程安排。</li>
              ) : (
                todayCourses.map((course) => {
                  const slots = course.time_slots.filter((slot) => slot.weekday === today)
                  const first = slots[0]
                  return (
                    <li key={courseKey(course)}>
                      <span className="t">
                        {slots
                          .map((slot) => periodClock(slot.start_period, slot.duration))
                          .filter(Boolean)
                          .join('、') || '时间待定'}
                      </span>
                      <div>
                        <p className="n">{course.name}</p>
                        <p className="p">
                          {[course.teachers.join('、'), course.classroom].filter(Boolean).join(' · ') || '地点待定'}
                        </p>
                      </div>
                      <span className="tag">
                        {first ? `${first.start_period} 节起` : '待定'}
                      </span>
                    </li>
                  )
                })
              )}
            </ol>
          </section>

          <section className="card">
            <div className="card-head">
              <div><h2>快捷操作</h2></div>
            </div>
            <ul className="quick-list">
              <li>
                <button type="button" onClick={() => navigate('/courses')}>
                  <span className="quick-icon">
                    <svg viewBox="0 0 24 24" className="icon" aria-hidden="true">
                      <circle cx="10.5" cy="10.5" r="6.5" />
                      <path d="M15.5 15.5L21 21" />
                    </svg>
                  </span>
                  <span className="quick-text">
                    <strong>浏览可选课程</strong>
                    <em>筛选课程、查看余量与概率</em>
                  </span>
                </button>
              </li>
              <li>
                <button type="button" onClick={() => navigate('/plans')}>
                  <span className="quick-icon">
                    <svg viewBox="0 0 24 24" className="icon" aria-hidden="true">
                      <path d="M4 19V5M4 19h16" />
                      <path d="M7 15l3-4 3 2 4-6" />
                    </svg>
                  </span>
                  <span className="quick-text">
                    <strong>模拟课表分析</strong>
                    <em>查看计划冲突、压力与选课概率</em>
                  </span>
                </button>
              </li>
              <li>
                <button type="button" onClick={() => navigate('/schedule')}>
                  <span className="quick-icon">
                    <svg viewBox="0 0 24 24" className="icon" aria-hidden="true">
                      <rect x="4" y="5" width="16" height="15" rx="2" />
                      <path d="M8 3v4M16 3v4M4 10h16" />
                    </svg>
                  </span>
                  <span className="quick-text">
                    <strong>查看完整课表</strong>
                    <em>周视图与按天列表</em>
                  </span>
                </button>
              </li>
            </ul>
          </section>

          <section className="card">
            <div className="card-head">
              <div><h2>数据状态</h2></div>
              <span className={`tag ${hasCache ? 'success' : 'warning'}`}>
                {hasCache ? '正常' : '未缓存'}
              </span>
            </div>
            <div className="status-row">
              <span>课程缓存</span>
              <strong>{hasCache ? `${cachedTotal ?? 0} 门` : '尚无缓存'}</strong>
            </div>
            <div className="progress">
              <i style={{ width: hasCache ? '100%' : '0%' }} />
            </div>
            <p className="note">
              {hasCache
                ? `最近加载 ${formatMoment(cacheTimestamp)}，缓存将在 ${formatTTL(cacheTimestamp)} 后过期。`
                : '打开可选课程页同步全量课程后，这里会显示缓存状态。'}
            </p>
          </section>
        </aside>
      </div>

      <CourseDetailDrawer
        course={detailCourse}
        open={detailCourse !== null}
        onClose={() => setDetailCourse(null)}
        readOnly
        isSelected
      />
    </div>
  )
}

function StatCard({
  tone,
  label,
  value,
  unit,
  note,
  icon,
}: {
  tone: 'blue' | 'green' | 'amber' | 'violet'
  label: string
  value: string
  unit?: string
  note: string
  icon: ReactNode
}) {
  return (
    <div className="stat-card">
      <span className={`stat-icon ${tone}`}>
        <svg viewBox="0 0 24 24" className="icon" aria-hidden="true">
          {icon}
        </svg>
      </span>
      <div className="stat-body">
        <span className="stat-label">{label}</span>
        <strong className="stat-value">
          {value}
          {unit && <span className="unit">{unit}</span>}
        </strong>
        <span className="stat-note">{note}</span>
      </div>
    </div>
  )
}

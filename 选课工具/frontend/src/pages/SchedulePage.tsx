/**
 * 我的课表页（任务 010 s3 重做）
 *
 * 保留周视图 / 列表视图切换：
 * - 周视图复用 `ScheduleGrid`，课程块显示课程名与教室，冲突红色描边；
 * - 列表视图按天分组，展示节次、钟点、教师与地点；
 * - 点击课程（网格块或列表项）打开共享 `CourseDetailDrawer`（只读模式）。
 */

import { useMemo, useState } from 'react'
import { useSchedule } from '../hooks/useCourses'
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

function periodRange(start: number, duration: number): string {
  return start === start + duration - 1
    ? `${start} 节`
    : `${start}–${start + duration - 1} 节`
}

function periodClock(start: number, duration: number): string {
  const from = PERIOD_TIMES[start - 1]?.[0]
  const to = PERIOD_TIMES[start + duration - 2]?.[1]
  return from && to ? `${from}–${to}` : ''
}

function courseKey(course: { course_code: string; seq_code?: string }): string {
  return `${course.course_code}/${course.seq_code ?? ''}`
}

function overlaps(a: ScheduleCourse, b: ScheduleCourse): boolean {
  return a.time_slots.some((sa) =>
    b.time_slots.some(
      (sb) =>
        sa.weekday === sb.weekday &&
        sa.start_period < sb.start_period + sb.duration &&
        sb.start_period < sa.start_period + sa.duration,
    ),
  )
}

export default function SchedulePage() {
  const { data: scheduleRes, isLoading, error } = useSchedule()
  const [viewMode, setViewMode] = useState<'week' | 'list'>('week')
  const [detailCourse, setDetailCourse] = useState<ScheduleCourse | null>(null)
  const courses = useMemo(() => scheduleRes?.data ?? [], [scheduleRes?.data])

  // 真实课表也可能存在时间冲突：将互相重叠的课程标红。
  const conflictKeys = useMemo(() => {
    const keys = new Set<string>()
    for (let i = 0; i < courses.length; i += 1) {
      for (let j = i + 1; j < courses.length; j += 1) {
        if (overlaps(courses[i], courses[j])) {
          keys.add(courseKey(courses[i]))
          keys.add(courseKey(courses[j]))
        }
      }
    }
    return keys
  }, [courses])

  const courseByKey = useMemo(() => {
    const map = new Map<string, ScheduleCourse>()
    courses.forEach((course) => map.set(courseKey(course), course))
    return map
  }, [courses])

  const totalCredits = courses.reduce((sum, course) => sum + course.credit, 0)

  const dayGroups = useMemo(() => {
    const groups = new Map<number, ScheduleCourse[]>()
    courses.forEach((course) => {
      course.time_slots.forEach((slot) => {
        if (!groups.has(slot.weekday)) groups.set(slot.weekday, [])
        const list = groups.get(slot.weekday)!
        if (!list.includes(course)) list.push(course)
      })
    })
    groups.forEach((list, day) => {
      list.sort((a, b) => {
        const sa = Math.min(...a.time_slots.filter((s) => s.weekday === day).map((s) => s.start_period))
        const sb = Math.min(...b.time_slots.filter((s) => s.weekday === day).map((s) => s.start_period))
        return sa - sb
      })
    })
    return groups
  }, [courses])

  const openDetail = (course: { course_code: string; seq_code?: string }) => {
    const full = courseByKey.get(courseKey(course))
    if (full) setDetailCourse(full)
  }

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <p className="overline">本学期课表 · 周视图 / 列表视图</p>
          <h1>我的课表</h1>
          <p className="lede">
            {isLoading
              ? '正在加载课表…'
              : `已选 ${courses.length} 门课程，${totalCredits} 学分。点击课程可查看时间、地点与评价。`}
          </p>
        </div>
        <div className="segmented" role="group" aria-label="切换课表视图">
          <button
            type="button"
            className={viewMode === 'week' ? 'active' : ''}
            aria-pressed={viewMode === 'week'}
            onClick={() => setViewMode('week')}
          >
            周视图
          </button>
          <button
            type="button"
            className={viewMode === 'list' ? 'active' : ''}
            aria-pressed={viewMode === 'list'}
            onClick={() => setViewMode('list')}
          >
            列表视图
          </button>
        </div>
      </div>

      {isLoading && <div className="card empty-state">加载中…</div>}

      {error && <div className="card empty-state danger-text">课表数据加载失败</div>}

      {!isLoading && !error && courses.length === 0 && (
        <div className="card empty-state">
          暂无课表数据。登录并同步后，已选课程会出现在这里。
        </div>
      )}

      {!isLoading && !error && courses.length > 0 && viewMode === 'week' && (
        <section className="card schedule-week-card">
          <div className="card-head">
            <div>
              <h2>周课表</h2>
              <p className="card-sub">周一至周日 · 12 节</p>
            </div>
            <div className="legend">
              <span><i className="dot blue" />已选课程</span>
              <span><i className="dot red" />时间冲突</span>
            </div>
          </div>
          <ScheduleGrid
            courses={courses}
            conflictKeys={conflictKeys}
            onCourseClick={openDetail}
          />
        </section>
      )}

      {!isLoading && !error && courses.length > 0 && viewMode === 'list' && (
        <section className="card">
          <div className="card-head">
            <div>
              <h2>按天查看</h2>
              <p className="card-sub">课程时间与上课地点</p>
            </div>
          </div>
          <div className="schedule-list">
            {[1, 2, 3, 4, 5, 6, 7].map((weekday) => {
              const dayCourses = dayGroups.get(weekday) || []
              if (dayCourses.length === 0) return null
              return (
                <div className="schedule-list-day" key={weekday}>
                  <h3>{WEEKDAY_NAMES[weekday]}</h3>
                  {dayCourses.map((course) => {
                    const slots = course.time_slots.filter((slot) => slot.weekday === weekday)
                    return (
                      <button
                        type="button"
                        className="schedule-list-item"
                        key={`${weekday}-${course.course_code}-${course.seq_code}`}
                        onClick={() => setDetailCourse(course)}
                      >
                        <span className="t">
                          {slots.map((slot) => periodRange(slot.start_period, slot.duration)).join('、')}
                          {slots[0] ? ` · ${periodClock(slots[0].start_period, slots[0].duration)}` : ''}
                        </span>
                        <span className="n">
                          <strong>{course.name}</strong>
                          <span>
                            {course.teachers.length > 0 ? course.teachers.join('、') : '教师待定'}
                            {course.week_desc ? ` · ${course.week_desc}` : ''}
                          </span>
                        </span>
                        <span className="r">{[course.campus, course.classroom].filter(Boolean).join(' · ') || '地点待定'}</span>
                      </button>
                    )
                  })}
                </div>
              )
            })}
          </div>
        </section>
      )}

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

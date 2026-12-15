/**
 * 完整课表页
 *
 * 以清爽列表形式展示已有课程的时间安排。
 * 可切换日视图/周视图。
 */

import { useState } from 'react'
import { useSchedule } from '../hooks/useCourses'
import ScheduleGrid from '../components/ScheduleGrid'

const WEEKDAY_NAMES: Record<number, string> = {
  1: '周一', 2: '周二', 3: '周三', 4: '周四',
  5: '周五', 6: '周六', 7: '周日',
}

export default function SchedulePage() {
  const { data: scheduleRes, isLoading, error } = useSchedule()
  const [viewMode, setViewMode] = useState<'week' | 'list'>('week')
  const courses = scheduleRes?.data || []

  // 按天分组
  const dayGroups = new Map<number, typeof courses>()
  courses.forEach((c) => {
    c.time_slots.forEach((slot) => {
      if (!dayGroups.has(slot.weekday)) dayGroups.set(slot.weekday, [])
      dayGroups.get(slot.weekday)!.push(c)
    })
  })

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <h2 style={{ margin: 0, fontSize: 22 }}>我的课表</h2>
        <div style={{ display: 'flex', gap: 8 }}>
          <button
            onClick={() => setViewMode('week')}
            style={{
              padding: '6px 16px',
              border: '1px solid #ddd',
              borderRadius: 4,
              cursor: 'pointer',
              background: viewMode === 'week' ? '#1a73e8' : '#fff',
              color: viewMode === 'week' ? '#fff' : '#333',
            }}
          >
            周视图
          </button>
          <button
            onClick={() => setViewMode('list')}
            style={{
              padding: '6px 16px',
              border: '1px solid #ddd',
              borderRadius: 4,
              cursor: 'pointer',
              background: viewMode === 'list' ? '#1a73e8' : '#fff',
              color: viewMode === 'list' ? '#fff' : '#333',
            }}
          >
            列表视图
          </button>
        </div>
      </div>

      {isLoading && (
        <div style={{ textAlign: 'center', padding: 48, color: '#888' }}>加载中...</div>
      )}

      {error && (
        <div style={{ textAlign: 'center', padding: 48, color: '#c62828' }}>
          课表数据加载失败
        </div>
      )}

      {!isLoading && !error && courses.length === 0 && (
        <div style={{ padding: 48, color: '#888', textAlign: 'center', border: '1px dashed #ddd', borderRadius: 8 }}>
          暂无课表数据
        </div>
      )}

      {!isLoading && courses.length > 0 && viewMode === 'week' && (
        <ScheduleGrid courses={courses} />
      )}

      {!isLoading && courses.length > 0 && viewMode === 'list' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          {[1, 2, 3, 4, 5, 6, 7].map((weekday) => {
            const dayCourses = dayGroups.get(weekday) || []
            if (dayCourses.length === 0) return null

            return (
              <div key={weekday}>
                <h3 style={{ margin: '0 0 8px 0', fontSize: 16, color: '#333' }}>
                  {WEEKDAY_NAMES[weekday]}
                </h3>
                {dayCourses.map((course, idx) => (
                  <div
                    key={idx}
                    style={{
                      display: 'flex',
                      gap: 12,
                      padding: '8px 12px',
                      borderBottom: '1px solid #f0f0f0',
                      alignItems: 'center',
                    }}
                  >
                    <div style={{ fontSize: 12, color: '#888', whiteSpace: 'nowrap', minWidth: 80 }}>
                      {course.time_slots
                        .filter((s) => s.weekday === weekday)
                        .map((s) => `${s.start_period}-${s.start_period + s.duration - 1}节`)
                        .join('、')}
                    </div>
                    <div style={{ flex: 1 }}>
                      <strong>{course.name}</strong>
                      {course.teachers.length > 0 && (
                        <span style={{ color: '#666', marginLeft: 8, fontSize: 13 }}>
                          {course.teachers.join('、')}
                        </span>
                      )}
                    </div>
                    <div style={{ fontSize: 13, color: '#888', whiteSpace: 'nowrap' }}>
                      {course.classroom}
                    </div>
                  </div>
                ))}
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}

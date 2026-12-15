/**
 * 首页仪表盘
 *
 * 展示：
 * - 当前课表摘要（本周课程计数、学分总数）
 * - 可选课程概览（总数、未满课程数），优先从本地缓存读取
 * - 课程表的简化时间网格（7 天 × 12 节）
 * - 导航入口到课程列表和详细课表
 * - 本地缓存状态信息
 */

import { Link } from 'react-router-dom'
import { useSchedule, useCourses, useFullCachedCourses } from '../hooks/useCourses'
import { CACHE_TTL } from '../utils/courseCache'
import ScheduleGrid from '../components/ScheduleGrid'

function formatTime(ts: number): string {
  const d = new Date(ts)
  return `${d.getMonth() + 1}月${d.getDate()}日 ${d.getHours().toString().padStart(2, '0')}:${d.getMinutes().toString().padStart(2, '0')}`
}

function formatTTL(cachedAt: number): string {
  const remaining = CACHE_TTL - (Date.now() - cachedAt)
  if (remaining <= 0) return '已过期'
  const hours = Math.floor(remaining / 3600000)
  const mins = Math.floor((remaining % 3600000) / 60000)
  if (hours >= 24) return `${Math.floor(hours / 24)}天${hours % 24}小时`
  if (hours > 0) return `${hours}小时${mins}分`
  return `${mins}分`
}

export default function DashboardPage() {
  const { data: scheduleRes, isLoading: scheduleLoading } = useSchedule()
  const { data: coursesRes, isLoading: coursesLoading } = useCourses()

  // ── 缓存状态（使用共享 React Query hook，与 CoursesPage 共用数据） ──
  const { data: cachedCourses, dataUpdatedAt } = useFullCachedCourses('free')
  const cachedTotal = cachedCourses?.length
  const cachedEnrolledCount = cachedCourses?.filter(c => c.remaining > 0 && c.capacity > 0).length
  const cacheTimestamp = dataUpdatedAt ?? 0

  const scheduleCourses = scheduleRes?.data || []
  // coursesRes.data 是分页格式 { items: [...], total: N }
  const availableCourses = coursesRes?.data?.items || []
  const availableTotal = coursesRes?.data?.total ?? availableCourses.length

  const totalCredits = scheduleCourses.reduce((sum, c) => sum + c.credit, 0)
  const fullCourses = availableCourses.filter(c => c.remaining > 0).length
  const thisWeekCount = scheduleCourses.length

  // 优先使用缓存数据（如果缓存已加载），否则使用 API 数据
  const displayTotal = cachedCourses ? cachedTotal : (coursesLoading ? undefined : availableTotal)
  const displayEnrolledCount = cachedCourses ? cachedEnrolledCount : (coursesLoading ? undefined : fullCourses)

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 24 }}>
      {/* 概览卡片 */}
      <div style={{
        display: 'grid',
        gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))',
        gap: 16,
      }}>
        <Card title="已选课程" value={scheduleLoading ? '...' : String(thisWeekCount)} unit="门" />
        <Card title="总学分" value={scheduleLoading ? '...' : String(totalCredits)} unit="分" />
        <Card title="可选课程" value={displayTotal !== undefined ? String(displayTotal) : '...'} unit="门" />
        <Card title="有余量" value={displayEnrolledCount !== undefined ? String(displayEnrolledCount) : '...'} unit="门" color="#2e7d32" />
      </div>

      {/* 缓存状态提示 */}
      {cacheTimestamp > 0 && (
        <div style={{
          padding: '8px 14px',
          background: '#e8f5e9',
          borderRadius: 6,
          fontSize: 12,
          color: '#2e7d32',
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
        }}>
          <span>
            📦 课程数据已缓存（{formatTime(cacheTimestamp)}，剩余 {formatTTL(cacheTimestamp)}）
          </span>
          <Link
            to="/courses"
            style={{
              color: '#1a73e8',
              textDecoration: 'none',
              fontWeight: 500,
            }}
          >
            前往刷新 →
          </Link>
        </div>
      )}

      {/* 操作入口 */}
      <div style={{ display: 'flex', gap: 12 }}>
        <Link
          to="/courses"
          style={{
            padding: '10px 24px',
            background: '#1a73e8',
            color: '#fff',
            textDecoration: 'none',
            borderRadius: 8,
            fontSize: 15,
            fontWeight: 500,
          }}
        >
          📋 浏览可选课程
        </Link>
        <Link
          to="/schedule"
          style={{
            padding: '10px 24px',
            background: '#fff',
            color: '#1a73e8',
            textDecoration: 'none',
            borderRadius: 8,
            fontSize: 15,
            fontWeight: 500,
            border: '1px solid #1a73e8',
          }}
        >
          📅 查看完整课表
        </Link>
        <button
          onClick={() => window.open(
            'http://localhost:8000/',
            '_blank',
          )}
          style={{
            padding: '10px 24px',
            background: '#f5f5f5',
            color: '#333',
            border: '1px solid #ccc',
            borderRadius: 8,
            fontSize: 15,
            fontWeight: 500,
            cursor: 'pointer',
          }}
        >
          🌐 打开教务处
        </button>
      </div>

      {/* 课表预览 */}
      <div>
        <h3 style={{ margin: '0 0 12px 0', fontSize: 18 }}>本周课表</h3>
        {scheduleLoading ? (
          <div style={{ textAlign: 'center', padding: 48, color: '#888' }}>加载中...</div>
        ) : scheduleCourses.length === 0 ? (
          <div style={{ padding: 48, color: '#888', textAlign: 'center', border: '1px dashed #ddd', borderRadius: 8 }}>
            暂无课表数据
          </div>
        ) : (
          <ScheduleGrid courses={scheduleCourses} />
        )}
      </div>
    </div>
  )
}

function Card({ title, value, unit, color }: {
  title: string
  value: string
  unit: string
  color?: string
}) {
  return (
    <div style={{
      border: '1px solid #e0e0e0',
      borderRadius: 8,
      padding: 20,
      background: '#fff',
    }}>
      <div style={{ fontSize: 14, color: '#888' }}>{title}</div>
      <div style={{
        fontSize: 28,
        fontWeight: 700,
        color: color || '#333',
        marginTop: 4,
      }}>
        {value}
        <span style={{ fontSize: 16, fontWeight: 400, color: '#888', marginLeft: 4 }}>{unit}</span>
      </div>
    </div>
  )
}

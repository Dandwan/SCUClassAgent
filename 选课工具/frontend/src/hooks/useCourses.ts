/**
 * 课程数据 Hook
 *
 * 封装 @tanstack/react-query 的课程查询、筛选和分页逻辑。
 * 新增缓存感知 hooks，优先从本地 IndexedDB 读取课程数据。
 */

import { useState, useEffect } from 'react'
import { useQuery } from '@tanstack/react-query'
import { getFullCache } from '../utils/courseCache'
import { fetchCourses, fetchSchedule, fetchFilterOptions, type CoursesQuery, type FilterOptions } from '../api/client'

export function useCourses(filter?: CoursesQuery, options?: { enabled?: boolean }) {
  return useQuery({
    queryKey: ['courses', filter],
    queryFn: () => fetchCourses(filter),
    staleTime: 5 * 60 * 1000, // 5 分钟缓存
    retry: 2,
    enabled: options?.enabled,
  })
}

/**
 * 一次性获取指定模式下的全部课程。
 *
 * queryKey 只依赖 mode（不包含筛选参数），
 * 因此切换筛选条件不会触发重新请求。
 * 所有筛选/排序/分页应由调用方在客户端完成。
 *
 * @param mode 选课模式
 * @param options.enabled 是否启用查询（默认 true，用于延迟触发后台全量获取）
 */
export function useAllCourses(mode: string, options?: { enabled?: boolean }) {
  return useQuery({
    queryKey: ['allCourses', mode],
    queryFn: () => fetchCourses({ mode, page_size: 5000, skip_enrollments: true }),
    staleTime: 5 * 60 * 1000,
    retry: 2,
    enabled: options?.enabled,
  })
}

/**
 * 从本地缓存读取指定模式的课程总数（用于仪表盘展示）。
 * 如果缓存不存在，返回 undefined。
 */
export function useCachedCourseTotal(mode: string = 'free'): {
  total: number | undefined
  loading: boolean
} {
  const [total, setTotal] = useState<number | undefined>(undefined)
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    getFullCache(mode).then(courses => {
      if (cancelled) return
      if (courses) setTotal(courses.length)
      else setTotal(undefined)
      setLoading(false)
    })
    return () => { cancelled = true }
  }, [mode])

  return { total, loading }
}

/**
 * 全量课程数据共享 hook
 *
 * 使用 React Query 缓存全量课程数据，让 DashboardPage 和 CoursesPage
 * 共享同一份数据，避免跳转到课程列表页时重复下载全部课程。
 *
 * queryKey: ['fullCachedCourses', mode]
 * staleTime: 30 分钟（全量数据变化不频繁）
 * gcTime: 60 分钟（离开页面后仍可在内存中保留一段时间）
 */
export function useFullCachedCourses(mode: string, options?: { enabled?: boolean }) {
  return useQuery({
    queryKey: ['fullCachedCourses', mode],
    queryFn: () => getFullCache(mode),
    staleTime: 30 * 60 * 1000,   // 30 分钟内不重新请求
    gcTime: 60 * 60 * 1000,      // 60 分钟后才从内存移除
    retry: 1,
    enabled: options?.enabled,
  })
}

export function useSchedule() {
  return useQuery({
    queryKey: ['schedule'],
    queryFn: () => fetchSchedule(),
    staleTime: 5 * 60 * 1000,
    retry: 2,
  })
}

export function useFilterOptions() {
  return useQuery<FilterOptions | undefined>({
    queryKey: ['filterOptions'],
    queryFn: async () => {
      const res = await fetchFilterOptions()
      if (res.success && res.data) {
        return res.data
      }
      throw new Error(res.error || '获取筛选选项失败')
    },
    staleTime: 30 * 60 * 1000, // 30 分钟缓存（选项不常变）
    retry: 2,
  })
}

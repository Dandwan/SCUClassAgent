/**
 * 教师评价库数据 Hook（任务 010 s9）
 *
 * 封装评价数据状态、教师/课程搜索、详情分页与批量解析查询。
 * 评价数据未启用时由调用方传 `enabled=false`，不发起搜索或详情请求。
 *
 * 批量解析按 `course_code+seq_code` 作为查询缓存键，供课程列表页复用
 * （任务 010 s10）。评价接口的 `key` 含 `|`，统一由 `api/client.ts` 走查询参数。
 */

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  deleteRatings,
  fetchCourseRatingDetail,
  fetchRatingsStatus,
  fetchTeacherRatingDetail,
  importRatings,
  resolveRatingsBatch,
  searchRatingCourses,
  searchRatingTeachers,
  toggleRatings,
  type RatingsResolveBatchItem,
  type RatingsResolveBatchItemResult,
  type RatingsStatus,
} from '../api/client'

type Envelope<T> = { success: boolean; data?: T; error?: string }

function unwrap<T>(res: Envelope<T>, fallback: string): T {
  if (!res.success || res.data === undefined || res.data === null) {
    throw new Error(res.error || fallback)
  }
  return res.data
}

export type RatingKind = 'teacher' | 'course'

/** 评价数据状态；页面据此决定是否请求搜索与详情。 */
export function useRatingsStatus() {
  return useQuery({
    queryKey: ['ratings', 'status'],
    queryFn: async () =>
      unwrap(await fetchRatingsStatus(), '获取评价数据状态失败'),
    retry: 1,
  })
}

/**
 * 教师 / 课程搜索（服务端分页）。
 * `enabled` 为 false（评价数据未启用）时不发请求。
 */
export function useRatingSearch(
  kind: RatingKind,
  query: string,
  enabled: boolean,
  limit = 20,
  offset = 0,
) {
  return useQuery({
    queryKey: ['ratings', 'search', kind, query, limit, offset],
    queryFn: async () => {
      if (kind === 'teacher') {
        return unwrap(await searchRatingTeachers(query, limit, offset), '搜索教师失败')
      }
      return unwrap(await searchRatingCourses(query, limit, offset), '搜索课程失败')
    },
    enabled,
    retry: 1,
  })
}

/**
 * 教师 / 课程详情（评价分页）。
 * `enabled` 为 false 时不请求详情。
 */
export function useRatingDetail(
  kind: RatingKind | null,
  key: string | null,
  offset = 0,
  limit = 20,
  enabled = true,
) {
  return useQuery({
    queryKey: ['ratings', 'detail', kind, key, limit, offset],
    queryFn: async () => {
      if (!kind || !key) throw new Error('缺少评价详情参数')
      if (kind === 'teacher') {
        return unwrap(await fetchTeacherRatingDetail(key, limit, offset), '获取评价详情失败')
      }
      return unwrap(await fetchCourseRatingDetail(key, limit, offset), '获取评价详情失败')
    },
    enabled: Boolean(enabled && kind && key),
    retry: 1,
  })
}

/** 课程列表批量解析缓存键：course_code + seq_code。 */
export function ratingResolveKey(courseCode: string, seqCode: string): string {
  return `${courseCode}|${seqCode}`
}

/** 把批量解析结果整理为 `course_code|seq_code -> 结果` 映射（课程列表页使用）。 */
export function indexRatingResolveResults(
  results: RatingsResolveBatchItemResult[],
): Map<string, RatingsResolveBatchItemResult> {
  const map = new Map<string, RatingsResolveBatchItemResult>()
  for (const result of results) {
    map.set(ratingResolveKey(result.course_code, result.seq_code), result)
  }
  return map
}

/**
 * 批量解析当前页课程的评价摘要。
 * 响应按 `course_code+seq_code` 缓存；同一批课程重复查询不会重复请求。
 */
export function useRatingsResolveBatch(
  items: RatingsResolveBatchItem[],
  enabled = true,
) {
  const signature = items
    .map((item) => ratingResolveKey(item.course_code, item.seq_code))
    .sort()
  return useQuery({
    queryKey: ['ratings', 'resolveBatch', signature],
    queryFn: async () =>
      unwrap(await resolveRatingsBatch(items), '批量解析评价失败'),
    enabled: enabled && items.length > 0,
    retry: 1,
    staleTime: 5 * 60 * 1000,
  })
}

/** 导入 / 启用 / 删除后统一失效评价相关查询（状态、搜索、详情、批量解析）。 */
function useInvalidateRatings() {
  const queryClient = useQueryClient()
  return () =>
    queryClient.invalidateQueries({ queryKey: ['ratings'], refetchType: 'active' })
}

/** 导入评价数据 zip；成功后立即刷新状态、课程卡徽标与评价库。 */
export function useImportRatings() {
  const invalidate = useInvalidateRatings()
  return useMutation({
    mutationFn: async (file: File) =>
      unwrap(await importRatings(file), '导入评价数据失败'),
    onSuccess: () => {
      void invalidate()
    },
  })
}

/** 启用 / 停用评价数据。 */
export function useToggleRatings() {
  const invalidate = useInvalidateRatings()
  return useMutation({
    mutationFn: async (enabled: boolean) =>
      unwrap(await toggleRatings(enabled), '切换评价数据状态失败'),
    onSuccess: () => {
      void invalidate()
    },
  })
}

/** 删除本机评价数据；停用/删除后徽标与教师入口会随状态失效而消失。 */
export function useDeleteRatings() {
  const invalidate = useInvalidateRatings()
  return useMutation({
    mutationFn: async () =>
      unwrap(await deleteRatings(), '删除评价数据失败'),
    onSuccess: () => {
      void invalidate()
    },
  })
}

/**
 * 单门课程的评价摘要（课程详情抽屉使用）。
 * 数据未启用或 `active=false` 时不请求；父级已提供批量结果时传 `active=false` 复用。
 */
export function useCourseRating(
  item: RatingsResolveBatchItem | null,
  active = true,
) {
  const statusQuery = useRatingsStatus()
  const dataEnabled = Boolean(statusQuery.data?.enabled)
  const query = useRatingsResolveBatch(
    item ? [item] : [],
    dataEnabled && active && item !== null,
  )
  return {
    status: statusQuery.data,
    /** 后端是否已启用评价数据（决定展示摘要还是降级提示）。 */
    dataEnabled,
    statusLoading: statusQuery.isLoading,
    statusError: statusQuery.isError,
    /** 匹配结果；数据未启用时恒为 null。 */
    rating: dataEnabled ? (query.data?.items[0] ?? null) : null,
    ratingLoading: dataEnabled && active && query.isLoading,
  }
}

export type { RatingsStatus }

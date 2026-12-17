/**
 * 课程缓存服务
 *
 * 后端磁盘缓存的前端代理层。
 * 实际数据由后端自动缓存到本地文件系统（3 天 TTL），
 * 前端通过 API 调用查询缓存状态和获取课程数据。
 *
 * 与旧 IndexedDB 实现保持相同接口签名，
 * 确保调用方（CoursesPage / DashboardPage）无需修改。
 *
 * 缓存读取流程：
 *   1. 前端调用 GET /api/courses/cache?mode=xxx 查询后端缓存状态
 *   2. 缓存存在 → 调用 GET /api/courses（后端从缓存秒回）
 *   3. 缓存不存在 → 返回 null，触发正常获取流程
 *
 * 写入由后端自动完成，前端无需手动写入。
 */

import type { CourseInfo, PaginatedData, ApiResponse } from '../api/client'

export const CACHE_TTL = 3 * 24 * 60 * 60 * 1000 // 3 天

const BASE = '/api'

// ── 类型 ──────────────────────────────────────────────────────

interface CacheInfoItem {
  exists: boolean
  mode: string
  cachedAt: number
  expiresAt: number
  ttlRemaining: number
  courseCount: number
  expired: boolean
  fileSize?: number
}

// ── 通用请求 ──────────────────────────────────────────────────

async function apiGet<T>(url: string): Promise<T | null> {
  try {
    const res = await fetch(`${BASE}${url}`, { credentials: 'include' })
    if (!res.ok) return null
    const body = await res.json()
    return body?.data ?? null
  } catch {
    return null
  }
}

// ── 工具 ──────────────────────────────────────────────────────

export function isExpired(cachedAt: number): boolean {
  return Date.now() - cachedAt > CACHE_TTL
}

// ── 全量缓存 ──────────────────────────────────────────────────

/**
 * 获取后端缓存的指定模式全量课程数据。
 *
 * 先查询后端缓存状态（轻量请求），
 * 缓存存在时再获取课程数据（后端从磁盘直接返回）。
 *
 * @returns CourseInfo[]（后端有缓存且未过期）| null（无缓存/过期）
 */
export async function getFullCache(mode: string): Promise<CourseInfo[] | null> {
  try {
    // 1) 检查后端缓存是否存在
    const info = await apiGet<CacheInfoItem>(`/courses/cache?mode=${encodeURIComponent(mode)}`)
    if (!info?.exists || info.expired) return null

    // 2) 缓存存在，获取课程数据（后端从磁盘缓存直接返回，无教务请求）
    const res = await fetch(
      `${BASE}/courses?mode=${encodeURIComponent(mode)}&page_size=5000&skip_enrollments=true`,
      { credentials: 'include' },
    )
    if (!res.ok) return null
    const body: ApiResponse<{ items: CourseInfo[]; total: number }> = await res.json()
    if (!body.success || !body.data) return null

    return body.data.items
  } catch {
    return null
  }
}

/**
 * 保存全量课程数据到后端缓存。
 * 后端在每次 fetch_available_courses 成功后自动缓存，
 * 此方法仅在需要时作为补充。
 */
export async function setFullCache(_mode: string, _courses: CourseInfo[]): Promise<void> {
  // 后端自动缓存，前端无需手动写入
  // 此函数保留以保持接口兼容，实际操作为空
}

/**
 * 清除后端缓存。
 * mode 不传则清除所有模式的缓存。
 */
export async function clearFullCache(mode?: string): Promise<void> {
  try {
    const params = mode ? `?mode=${encodeURIComponent(mode)}` : ''
    await fetch(`${BASE}/courses/cache${params}`, {
      method: 'DELETE',
      credentials: 'include',
    })
  } catch {
    // 静默失败
  }
}

// ── 页面缓存（后端自动处理，前端保留空实现） ────────────

export async function getPageCache(
  _mode: string,
  _params: Record<string, string>,
): Promise<PaginatedData<CourseInfo> | null> {
  // 后端透明缓存，前端无需单独查询页面缓存
  return null
}

export async function setPageCache(
  _mode: string,
  _params: Record<string, string>,
  _data: PaginatedData<CourseInfo>,
): Promise<void> {
  // 后端自动缓存，前端无需手动写入
}

export async function clearPageCache(_mode?: string): Promise<void> {
  // 调用 clearFullCache 即可：后端全量缓存更新后，
  // `GET /api/courses` 返回的数据即是最新的全量数据
}

export async function clearAllCache(): Promise<void> {
  await clearFullCache()
}

// ── 缓存信息（调试展示） ──────────────────────────────────

export async function getCacheInfo(): Promise<{
  fullModes: string[]
  fullExpired: boolean[]
  pageCount: number
  totalSize: number
}> {
  try {
    const infos = await apiGet<CacheInfoItem[]>('/courses/cache')
    if (!infos) {
      return { fullModes: [], fullExpired: [], pageCount: 0, totalSize: 0 }
    }

    const fullModes: string[] = []
    const fullExpired: boolean[] = []
    let pageCount = 0
    let totalSize = 0

    for (const info of infos) {
      fullModes.push(info.mode)
      fullExpired.push(info.expired)
      pageCount += info.courseCount > 0 ? 1 : 0
      totalSize += info.fileSize ?? 0
    }

    return { fullModes, fullExpired, pageCount, totalSize }
  } catch {
    return { fullModes: [], fullExpired: [], pageCount: 0, totalSize: 0 }
  }
}

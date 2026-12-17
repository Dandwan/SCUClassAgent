/**
 * API 客户端 — 封装所有后端 API 调用
 *
 * 每个函数返回 Promise，统一错误处理（401 → 跳转到登录页），请求超时 15s。
 * 所有请求统一附加 X-Client-Id，用于后端按浏览器隔离模拟课表数据。
 */

import { getClientId } from '../utils/clientId'

const BASE = '/api'
const TIMEOUT_MS = 15000

/**
 * 全量课程抓取与人数刷新的长请求超时（任务 018 s2）。
 * 后端首次全量抓取会同步刷新约 6400 门课程的人数，通常需要 20–60 秒，
 * 不能沿用默认 15 秒超时，否则会表现为「刷新瞬间失败/无变化」。
 */
export const LONG_TIMEOUT_MS = 300000

/** 刷新人数分批大小：单批最多 500 门，顺序调用，避免单请求过大。 */
export const REFRESH_ENROLLMENTS_BATCH_SIZE = 500

export class ApiError extends Error {
  status: number
  constructor(message: string, status: number) {
    super(message)
    this.name = 'ApiError'
    this.status = status
  }
}

/**
 * 合并两个 AbortSignal，任一触发则合并后的 signal 触发。
 */
function combineAbortSignals(...signals: AbortSignal[]): AbortSignal {
  const controller = new AbortController()
  for (const sig of signals) {
    if (sig.aborted) {
      controller.abort(sig.reason)
      return controller.signal
    }
    sig.addEventListener('abort', () => controller.abort(sig.reason), { once: true })
  }
  return controller.signal
}

interface RequestBehavior {
  /**
   * 401 时是否跳转登录页，默认 true。
   * 需登录但计划页可优雅降级的端点（如计划周序列）传 false，
   * 由调用方展示提示，不打断页面其他功能。
   */
  redirectOn401?: boolean
  /** 是否默认发送 `Content-Type: application/json`，默认 true；multipart 上传传 false。 */
  jsonContentType?: boolean
  /** 自定义超时毫秒数，默认 15s。 */
  timeoutMs?: number
}

async function request<T>(
  url: string,
  options?: RequestInit,
  behavior?: RequestBehavior,
): Promise<T> {
  const timeoutController = new AbortController()
  const timeoutId = setTimeout(() => timeoutController.abort(), behavior?.timeoutMs ?? TIMEOUT_MS)

  // 合并外部 signal 与超时 signal
  const externalSignal = options?.signal
  const combinedSignal = externalSignal
    ? combineAbortSignals(timeoutController.signal, externalSignal)
    : timeoutController.signal

  // 仅在请求带 body 时发送 `Content-Type: application/json`。
  // 无 body 的 POST/PATCH/DELETE 若携带该头，Fastify 会以
  // 「Body cannot be empty when content-type is set to 'application/json'」拒绝。
  // multipart 上传（jsonContentType: false）由浏览器自行写入 boundary，不设置该头。
  const hasBody = options?.body !== undefined && options?.body !== null
  const sendJsonContentType = hasBody && behavior?.jsonContentType !== false

  try {
    const res = await fetch(`${BASE}${url}`, {
      ...options,
      signal: combinedSignal,
      credentials: 'include',
      headers: {
        ...(sendJsonContentType ? { 'Content-Type': 'application/json' } : {}),
        'X-Client-Id': getClientId(),
        ...options?.headers,
      },
    })

    clearTimeout(timeoutId)

    if (res.status === 401) {
      // 未登录；默认跳转登录页，标记 redirectOn401=false 时交由调用方降级处理。
      if (behavior?.redirectOn401 !== false) {
        window.location.href = '/login'
      }
      throw new ApiError('未登录', 401)
    }

    if (!res.ok) {
      const body = await res.json().catch(() => ({ error: res.statusText }))
      throw new ApiError(body.error || res.statusText, res.status)
    }

    // 判断响应类型
    const contentType = res.headers.get('content-type') || ''
    if (contentType.includes('application/json')) {
      return res.json()
    }
    return res.text() as unknown as T
  } catch (e) {
    clearTimeout(timeoutId)
    if (e instanceof ApiError) throw e
    if (e instanceof DOMException && e.name === 'AbortError') {
      throw new ApiError('请求超时', 408)
    }
    throw new ApiError('网络错误', 0)
  }
}

// ── 认证 API ──────────────────────────────────────────────

export interface LoginStatus {
  logged_in: boolean
}

export interface LoginSubmitResult {
  success: boolean
  error?: string
}

export function fetchLoginPage(): Promise<string> {
  return request<string>('/proxy/login')
}

/**
 * 提交登录表单（通用字段对象版本）。
 * 可透传教务原始表单的任意字段集合。
 */
export function submitLogin(fields: Record<string, string>): Promise<LoginSubmitResult>
/**
 * 提交登录表单（旧签名 convenience wrapper）。
 * 内部转为字段对象透传。
 */
export function submitLogin(username: string, password: string): Promise<LoginSubmitResult>
export function submitLogin(a: Record<string, string> | string, b?: string): Promise<LoginSubmitResult> {
  const fields: Record<string, string> = typeof a === 'string'
    ? { username: a, password: b ?? '' }
    : a
  return request<LoginSubmitResult>('/proxy/submit', {
    method: 'POST',
    body: JSON.stringify(fields),
  })
}

export function checkLoginStatus(): Promise<LoginStatus> {
  return request<LoginStatus>('/proxy/status')
}

// ── 数据 API ──────────────────────────────────────────────

export interface TimeSlot {
  weekday: number
  start_period: number
  duration: number
}

export interface CourseInfo {
  course_code: string
  seq_code: string
  name: string
  teachers: string[]
  credit: number
  exam_type: string
  department: string
  department_code: string
  course_category: string
  course_category_code: string
  course_category2: string
  course_category2_code: string
  selection_mode: string
  restriction: string
  time_slots: TimeSlot[]
  campus: string
  classroom: string
  capacity: number
  enrolled: number
  remaining: number
  week_desc: string
  selection_probability: number
  matched_fields?: string[]
}

export interface ScheduleCourse {
  course_code: string
  seq_code: string
  name: string
  teachers: string[]
  credit: number
  course_property: string
  course_category: string
  status: string
  time_slots: TimeSlot[]
  campus: string
  classroom: string
  week_desc: string
}

export interface FilterOption {
  code: string
  name: string
}

export interface FilterOptions {
  departments: FilterOption[]
  categories: FilterOption[]
  categories2: FilterOption[]
  campuses: FilterOption[]
}

export interface PaginatedData<T> {
  items: T[]
  total: number
  page: number
  page_size: number
}

export interface ApiResponse<T> {
  success: boolean
  data?: T
  error?: string
}

export interface CoursesQuery {
  mode?: string
  keyword?: string
  campus?: string
  teacher?: string
  department?: string
  course_category?: string
  hide_conflict?: boolean
  sort_by?: string
  prob_min?: number
  prob_max?: number
  page?: number
  page_size?: number
  skip_enrollments?: boolean
  my_major?: string
}

export function fetchSchedule(): Promise<ApiResponse<ScheduleCourse[]>> {
  return request<ApiResponse<ScheduleCourse[]>>('/schedule')
}

export function fetchCourses(
  filter?: CoursesQuery,
  behavior?: { timeoutMs?: number },
): Promise<ApiResponse<PaginatedData<CourseInfo>>> {
  const params = new URLSearchParams()
  if (filter?.mode) params.set('mode', filter.mode)
  if (filter?.keyword) params.set('keyword', filter.keyword)
  if (filter?.campus) params.set('campus', filter.campus)
  if (filter?.teacher) params.set('teacher', filter.teacher)
  if (filter?.department) params.set('department', filter.department)
  if (filter?.course_category) params.set('course_category', filter.course_category)
  if (filter?.hide_conflict) params.set('hide_conflict', 'true')
  if (filter?.sort_by) params.set('sort_by', filter.sort_by)
  if (filter?.prob_min !== undefined) params.set('prob_min', String(filter.prob_min))
  if (filter?.prob_max !== undefined) params.set('prob_max', String(filter.prob_max))
  if (filter?.page) params.set('page', String(filter.page))
  if (filter?.page_size) params.set('page_size', String(filter.page_size))
  if (filter?.skip_enrollments) params.set('skip_enrollments', 'true')
  if (filter?.my_major) params.set('my_major', filter.my_major)

  const qs = params.toString()
  return request<ApiResponse<PaginatedData<CourseInfo>>>(
    `/courses${qs ? `?${qs}` : ''}`,
    undefined,
    behavior,
  )
}

export function fetchFilterOptions(): Promise<ApiResponse<FilterOptions>> {
  return request<ApiResponse<FilterOptions>>('/proxy/filter-options')
}

export interface SelectCourseRequest {
  course_code: string
  seq_code: string
  token_value?: string
  input_code?: string
  deal_type?: string
  fajhh?: string
}

export interface SelectCourseResult {
  success: boolean
  error?: string
  data?: { message: string }
}

export function submitSelectCourse(req: SelectCourseRequest): Promise<SelectCourseResult> {
  return request<SelectCourseResult>('/courses/select', {
    method: 'POST',
    body: JSON.stringify(req),
  })
}

/** 获取选课验证码图片（返回 Base64 DataURL） */
export function fetchSelectCaptcha(): Promise<ApiResponse<{ captcha: string }>> {
  return request<ApiResponse<{ captcha: string }>>('/courses/select/captcha')
}

// ── 批量选课 ──────────────────────────────────────────────

export interface BatchSelectItem {
  course_code: string
  seq_code: string
}

export interface SingleSelectResult {
  course_code: string
  seq_code: string
  success: boolean
  message: string
  need_captcha: boolean
}

export interface BatchSelectSummary {
  total: number
  success: number
  need_captcha: number
  failed: number
}

export interface BatchSelectData {
  results: SingleSelectResult[]
  summary: BatchSelectSummary
}

export function batchSelectCourses(
  courses: BatchSelectItem[],
  input_code?: string,
): Promise<ApiResponse<BatchSelectData>> {
  return request<ApiResponse<BatchSelectData>>('/courses/select-batch', {
    method: 'POST',
    body: JSON.stringify({ courses, input_code: input_code || '' }),
  })
}

// ── 专业列表 ───────────────────────────────────────────

export function fetchMajors(): Promise<ApiResponse<string[]>> {
  return request<ApiResponse<string[]>>('/courses/majors')
}

// ── 课余量刷新 ──────────────────────────────────────────

export interface EnrollmentUpdate {
  course_code: string
  seq_code: string
  enrolled: number
}

export interface RefreshResult {
  updates: EnrollmentUpdate[]
  /** 服务端成功刷新的门数（任务 018 s1 起返回）。 */
  updated?: number
  /** 服务端刷新失败的门数；失败课程不出现在 `updates` 中。 */
  failed?: number
  /** 人数记录更新时间（毫秒时间戳）。 */
  updated_at?: number
}

export interface RefreshEnrollmentsOptions {
  signal?: AbortSignal
  /** 长请求超时；默认 `LONG_TIMEOUT_MS`（300000ms）。 */
  timeoutMs?: number
}

/**
 * 刷新一批课程的人数。
 *
 * 该请求可能触发后端首次学期推断与教务逐门查询，因此默认使用 300 秒超时；
 * 调用方如需短超时可显式传 `timeoutMs`。
 */
export function refreshEnrollments(
  courses: Array<{ course_code: string; seq_code: string }>,
  options?: RefreshEnrollmentsOptions,
): Promise<ApiResponse<RefreshResult>> {
  return request<ApiResponse<RefreshResult>>(
    '/courses/refresh-enrollments',
    {
      method: 'POST',
      body: JSON.stringify({ courses }),
      signal: options?.signal,
    },
    { timeoutMs: options?.timeoutMs ?? LONG_TIMEOUT_MS },
  )
}

export interface RefreshEnrollmentsProgress {
  /** 已处理课程数（含失败批）。 */
  processed: number
  total: number
  /** 当前完成的批次序号（从 1 开始）。 */
  batch: number
  batches: number
}

export interface RefreshEnrollmentsBatchSummary {
  /** 全部成功批次合并后的更新。 */
  updates: EnrollmentUpdate[]
  /** 成功刷新门数；单批失败按整批门数计入 `failed`。 */
  updated: number
  failed: number
  batches: number
  /** 请求失败（网络/服务端）的批次数。 */
  failedBatches: number
  updated_at?: number
}

export interface RefreshEnrollmentsBatchOptions extends RefreshEnrollmentsOptions {
  /** 每批课程数，默认 500。 */
  batchSize?: number
  /** 每批结束后回调，用于展示「刷新中 x/y」。 */
  onProgress?: (progress: RefreshEnrollmentsProgress) => void
  /** 成功批次回调；调用方可在此逐批合并内存并持久化。 */
  onBatch?: (result: RefreshResult, batchIndex: number) => void | Promise<void>
}

/**
 * 分批顺序刷新全部课程人数（任务 018 s2）。
 *
 * 每批最多 `batchSize`（默认 500）门，单批失败只计入 `failedBatches` 与
 * `failed`，不阻断后续批次；成功批次通过 `onBatch` 逐批交给调用方合并。
 */
export async function refreshEnrollmentsInBatches(
  courses: Array<{ course_code: string; seq_code: string }>,
  options?: RefreshEnrollmentsBatchOptions,
): Promise<RefreshEnrollmentsBatchSummary> {
  const batchSize = Math.max(1, options?.batchSize ?? REFRESH_ENROLLMENTS_BATCH_SIZE)
  const total = courses.length
  const batches = Math.ceil(total / batchSize)
  const summary: RefreshEnrollmentsBatchSummary = {
    updates: [],
    updated: 0,
    failed: 0,
    batches,
    failedBatches: 0,
  }

  for (
    let start = 0, batchIndex = 0;
    start < total;
    start += batchSize, batchIndex += 1
  ) {
    if (options?.signal?.aborted) break
    const chunk = courses.slice(start, start + batchSize)
    try {
      const res = await refreshEnrollments(chunk, options)
      if (!res.success || !res.data) {
        throw new ApiError(res.error || '刷新人数失败', 0)
      }
      const data = res.data
      summary.updates.push(...data.updates)
      summary.updated += data.updated ?? data.updates.length
      summary.failed += data.failed ?? Math.max(0, chunk.length - data.updates.length)
      if (data.updated_at !== undefined) summary.updated_at = data.updated_at
      await options?.onBatch?.(data, batchIndex)
    } catch {
      // 单批失败（网络/服务端）不阻断后续批次；该批课程计入失败数，无可合并数据。
      summary.failedBatches += 1
      summary.failed += chunk.length
    }
    options?.onProgress?.({
      processed: Math.min(start + chunk.length, total),
      total,
      batch: batchIndex + 1,
      batches,
    })
  }

  return summary
}

// ── 抢课 API ──────────────────────────────────────────────

export interface GrabCourseItem {
  course_code: string
  seq_code: string
}

export interface GrabCourseStatusItem {
  course_code: string
  seq_code: string
  status: 'pending' | 'success' | 'failed' | 'blocked'
  message: string
  attempts: number
}

export interface GrabStatusData {
  task_id: string
  status: 'waiting' | 'running' | 'completed' | 'stopped' | 'captcha'
  total: number
  success: number
  failed: number
  blocked: number
  pending: number
  courses: GrabCourseStatusItem[]
  start_time: string
  max_frequency: number
  created_at: string
  captcha_image?: string
}

/**
 * 开始抢课任务
 *
 * 将选中课程提交到后台抢课任务管理器。
 * 任务按指定时间启动，按指定频率重试失败的课程。
 */
export function startGrab(
  courses: GrabCourseItem[],
  startTime: string,
  maxFrequency: number,
): Promise<ApiResponse<{ task_id: string; status: string; total: number }>> {
  return request<ApiResponse<{ task_id: string; status: string; total: number }>>('/courses/grab/start', {
    method: 'POST',
    body: JSON.stringify({
      courses,
      start_time: startTime,
      max_frequency: maxFrequency,
    }),
  })
}

/**
 * 获取抢课任务状态
 */
export function getGrabStatus(taskId: string): Promise<ApiResponse<GrabStatusData>> {
  return request<ApiResponse<GrabStatusData>>(`/courses/grab/status?task_id=${encodeURIComponent(taskId)}`)
}

/**
 * 停止抢课任务
 */
export function stopGrab(taskId: string): Promise<ApiResponse<{ task_id: string; status: string }>> {
  return request<ApiResponse<{ task_id: string; status: string }>>('/courses/grab/stop', {
    method: 'POST',
    body: JSON.stringify({ task_id: taskId }),
  })
}

/**
 * 提交抢课验证码
 *
 * 抢课遇到验证码时，用户输入验证码后通过此接口提交。
 * 后台抢课循环收到验证码后会继续执行。
 */
export function submitGrabCaptcha(taskId: string, inputCode: string): Promise<ApiResponse<{ task_id: string; input_code: string }>> {
  return request<ApiResponse<{ task_id: string; input_code: string }>>('/courses/grab/captcha', {
    method: 'POST',
    body: JSON.stringify({ task_id: taskId, input_code: inputCode }),
  })
}

/**
 * 获取当前用户的所有抢课任务列表
 */
export function listGrabTasks(): Promise<ApiResponse<{ tasks: GrabStatusData[] }>> {
  return request<ApiResponse<{ tasks: GrabStatusData[] }>>('/courses/grab/list')
}

/**
 * 追加课程到现有抢课任务
 */
export function addGrabCourses(
  taskId: string,
  courses: GrabCourseItem[],
): Promise<ApiResponse<{ task_id: string; status: string; total: number; added: number }>> {
  return request<ApiResponse<{ task_id: string; status: string; total: number; added: number }>>('/courses/grab/add', {
    method: 'POST',
    body: JSON.stringify({ task_id: taskId, courses }),
  })
}

// ── 模拟课表（计划）API ────────────────────────────────────

export interface PeriodTime {
  period: number
  start: string
  end: string
}

export interface StressWeights {
  per_period: number
  early_penalty: number
  late_penalty: number
  consecutive_penalty: number
  campus_transfer_penalty: number
}

export interface PlanSettings {
  periods: PeriodTime[]
  sleep_wash_minutes: number
  nap_sufficient_minutes: number
  stress_weights: StressWeights
  my_major: string
  my_grade: string
  campus: string
  expected_credits: number
  expected_course_count: number
  required_courses: string[]
  preferred_tags: string[]
  avoid_tags: string[]
  interest_directions: string[]
  disinterest_directions: string[]
  extra_notes: string
  campus_transfer_minutes: number
}

export type PlanItemSource = 'catalog' | 'schedule' | 'manual'

/** 模拟课表类型：临时草稿 / 候选方案 / 恒定基线。 */
export type PlanKind = 'temporary' | 'candidate' | 'constant'
/** 用户可主动切换的方案类型；恒定课表仅由系统管理。 */
export type EditablePlanKind = 'temporary' | 'candidate'

export interface PlanItem {
  course_code: string
  seq_code: string
  name: string
  teachers: string[]
  credit: number
  time_slots: TimeSlot[]
  campus: string
  classroom: string
  department: string
  course_category: string
  course_category2: string
  course_property: string
  restriction: string
  selection_mode: string
  week_desc: string
  weeks: number[]
  capacity: number
  enrolled: number
  remaining: number
  locked: boolean
  required: boolean
  source: PlanItemSource
  snapshot_at: string
  selectable: boolean
  select_reasons: string[]
  forced: boolean
  /** 旧「预制课程」标记，仅保留兼容；新逻辑改用 `constant`。 */
  prefab: boolean
  /** 课程来自恒定课表（快照标记），Agent 不得编辑；旧数据缺失时按 false 处理。 */
  constant?: boolean
}

export interface PlanItemEligibility {
  course_code: string
  seq_code: string
  name: string
  selectable: boolean
  forced: boolean
  reasons: string[]
  probability: number
}

export interface Plan {
  id: string
  name: string
  /** 方案类型；旧数据缺失时按 candidate 处理。 */
  kind?: PlanKind
  items: PlanItem[]
  created_at: string
  updated_at: string
}

export interface PlanSummary {
  id: string
  name: string
  /** 方案类型；旧数据缺失时按 candidate 处理。 */
  kind?: PlanKind
  item_count: number
  total_credit: number
  updated_at: string
}

export interface DayAnalysis {
  weekday: number
  expected_periods: number
  periods_p80: number
  expected_stress: number
  stress_p80: number
  full_day_probability: number
  lunch_window_minutes: number | null
  dinner_window_minutes: number | null
  overnight_free_minutes: number | null
  nap_sufficient_probability: number | null
}

export interface WeekPoint {
  week: number
  daily_avg_stress: number
  weekly_total_stress: number
  expected_periods: number
}

export interface PlanConflict {
  course_a: string
  course_b: string
  weekday: number
  overlap_periods: number[]
}

export interface PlanAnalysis {
  plan_id: string
  generated_at: string
  iterations: number
  days: DayAnalysis[]
  weeks: WeekPoint[]
  conflicts: PlanConflict[]
  items: PlanItemEligibility[]
  notes: string[]
}

// ── 计划周序列（任务 010 s4/s5，统计图数据）─────────────────

export type PlanSeriesDay = 'all' | '1' | '2' | '3' | '4' | '5' | '6' | '7'
export type PlanSeriesPeriod = 'all' | 'morning' | 'afternoon' | 'evening'
export type PlanSeriesMetric = 'stress' | 'periods' | 'full_probability'

export interface PlanSeries {
  day: PlanSeriesDay
  period: PlanSeriesPeriod
  metric: PlanSeriesMetric
  unit: 'score' | 'periods' | 'probability'
  /** 与响应 `weeks` 一一对齐的每周原始值；满课概率为 0–1 小数。 */
  values: number[]
}

export interface PlanSeriesResponse {
  plan_id: string
  /** 周次 1..max_week；无可用周次时为空数组。 */
  weeks: number[]
  series: PlanSeries[]
}

// ── 一键选课只读预检（任务 007 s5）──────────────────────────
// 预检端点只读：不写计划、不调用任何真实选课端点。

export interface SelectPreflightItem {
  course_code: string
  seq_code: string
  name: string
  reasons: string[]
}

export interface SelectPreflightResult {
  candidates: SelectPreflightItem[]
  skipped: SelectPreflightItem[]
  failed: SelectPreflightItem[]
}

export interface EnsureDefaultResult {
  created: boolean
  plan: Plan | null
}

// ── 恒定课表 / 临时清理 / 类型修改（任务 011 s3）──────────────

/** 恒定课表中已不在教务已选课程里的课程（只减不增的候选）。 */
export interface ConstantMissingCourse {
  course_code: string
  seq_code: string
  name: string
}

/** 恒定课表状态；未登录时 `schedule_available=false`，接口本身不报错。 */
export interface ConstantPlanStatus {
  exists: boolean
  needs_bootstrap: boolean
  schedule_available: boolean
  missing_from_schedule: ConstantMissingCourse[]
  dismissed: boolean
}

/** 以教务已选课程建立恒定课表的结果；幂等，已存在时 `created=false`。 */
export interface ConstantPlanBootstrapResult {
  created: boolean
  plan: Plan | null
}

/** 恒定课表只减不增同步的结果。 */
export interface ConstantPlanSyncResult {
  removed: ConstantMissingCourse[]
  plan: Plan | null
}

/** 清理临时课表的结果。 */
export interface CleanupTemporaryResult {
  deleted: number
  plan_ids: string[]
}

/** 修改方案类型的请求体；仅允许 temporary ⇄ candidate。 */
export interface PlanKindUpdate {
  kind: EditablePlanKind
}

export interface DismissResult {
  dismissed: boolean
}

function planPath(planId: string): string {
  return `/plans/${encodeURIComponent(planId)}`
}

function planItemPath(planId: string, courseCode: string, seqCode: string): string {
  return `${planPath(planId)}/items/${encodeURIComponent(courseCode)}/${encodeURIComponent(seqCode)}`
}

export function fetchPlans(): Promise<ApiResponse<PlanSummary[]>> {
  return request<ApiResponse<PlanSummary[]>>('/plans')
}

/**
 * 新建模拟课表。
 *
 * 服务端已忽略 `from_schedule`，新方案会自动带入当前恒定课程；
 * 保留可选参数仅为兼容旧调用方，默认不再发送该字段。
 */
export function createPlan(name: string, fromSchedule?: boolean): Promise<ApiResponse<Plan>> {
  const body: { name: string; from_schedule?: boolean } = { name }
  if (fromSchedule) body.from_schedule = true
  return request<ApiResponse<Plan>>('/plans', {
    method: 'POST',
    body: JSON.stringify(body),
  })
}

export function ensureDefaultPlan(): Promise<ApiResponse<EnsureDefaultResult>> {
  return request<ApiResponse<EnsureDefaultResult>>('/plans/ensure-default', {
    method: 'POST',
  })
}

// ── 恒定课表 / 临时清理 / 类型修改（任务 011 s3）──────────────
// 恒定摘要与状态查询不得触发全局 401 跳转，未登录时由调用方优雅降级。

/** 获取恒定课表摘要；不存在时返回 `data: null`。 */
export function fetchConstantPlanSummary(): Promise<ApiResponse<PlanSummary | null>> {
  return request<ApiResponse<PlanSummary | null>>(
    '/plans/constant',
    undefined,
    { redirectOn401: false },
  )
}

/** 以当前教务已选课程建立恒定课表；幂等，需登录。 */
export function bootstrapConstantPlan(): Promise<ApiResponse<ConstantPlanBootstrapResult>> {
  return request<ApiResponse<ConstantPlanBootstrapResult>>('/plans/constant/from-schedule', {
    method: 'POST',
  })
}

/** 读取恒定课表状态；教务未登录时 `schedule_available=false`，不报错。 */
export function fetchConstantPlanStatus(): Promise<ApiResponse<ConstantPlanStatus>> {
  return request<ApiResponse<ConstantPlanStatus>>(
    '/plans/constant/status',
    undefined,
    { redirectOn401: false },
  )
}

/** 本进程内不再询问「教务课表缺少恒定课程」。 */
export function dismissConstantUpdate(): Promise<ApiResponse<DismissResult>> {
  return request<ApiResponse<DismissResult>>('/plans/constant/dismiss-update', {
    method: 'POST',
  })
}

/** 本进程内不再询问「以教务课表建立恒定课表」。 */
export function dismissConstantBootstrap(): Promise<ApiResponse<DismissResult>> {
  return request<ApiResponse<DismissResult>>('/plans/constant/dismiss-bootstrap', {
    method: 'POST',
  })
}

/** 恒定课表只减不增同步；需登录，教务失败返回 502 且不写数据。 */
export function syncConstantPlan(): Promise<ApiResponse<ConstantPlanSyncResult>> {
  return request<ApiResponse<ConstantPlanSyncResult>>('/plans/constant/sync', {
    method: 'POST',
  })
}

/** 一键清理全部临时课表（含版本历史）；仅删除 `kind=temporary`。 */
export function cleanupTemporaryPlans(): Promise<ApiResponse<CleanupTemporaryResult>> {
  return request<ApiResponse<CleanupTemporaryResult>>('/plans/cleanup-temporary', {
    method: 'POST',
  })
}

/** 修改方案类型；仅允许临时 ⇄ 候选，恒定课表由系统管理。 */
export function updatePlanKind(
  planId: string,
  kind: EditablePlanKind,
): Promise<ApiResponse<Plan>> {
  const body: PlanKindUpdate = { kind }
  return request<ApiResponse<Plan>>(`${planPath(planId)}/kind`, {
    method: 'PATCH',
    body: JSON.stringify(body),
  })
}

export function fetchPlan(planId: string): Promise<ApiResponse<Plan>> {
  return request<ApiResponse<Plan>>(planPath(planId))
}

export function renamePlan(planId: string, name: string): Promise<ApiResponse<Plan>> {
  return request<ApiResponse<Plan>>(planPath(planId), {
    method: 'PATCH',
    body: JSON.stringify({ name }),
  })
}

export function deletePlan(planId: string): Promise<ApiResponse<{ deleted: boolean }>> {
  return request<ApiResponse<{ deleted: boolean }>>(planPath(planId), {
    method: 'DELETE',
  })
}

export function duplicatePlan(planId: string): Promise<ApiResponse<Plan>> {
  return request<ApiResponse<Plan>>(`${planPath(planId)}/duplicate`, {
    method: 'POST',
  })
}

export function addPlanItem(
  planId: string,
  courseCode: string,
  seqCode: string,
  force = false,
): Promise<ApiResponse<Plan>> {
  return request<ApiResponse<Plan>>(`${planPath(planId)}/items`, {
    method: 'POST',
    body: JSON.stringify({
      course_code: courseCode,
      seq_code: seqCode,
      force,
    }),
  })
}

export function removePlanItem(
  planId: string,
  courseCode: string,
  seqCode: string,
): Promise<ApiResponse<Plan>> {
  return request<ApiResponse<Plan>>(planItemPath(planId, courseCode, seqCode), {
    method: 'DELETE',
  })
}

export function patchPlanItem(
  planId: string,
  courseCode: string,
  seqCode: string,
  patch: { locked?: boolean; required?: boolean; forced?: boolean; prefab?: boolean },
): Promise<ApiResponse<Plan>> {
  return request<ApiResponse<Plan>>(planItemPath(planId, courseCode, seqCode), {
    method: 'PATCH',
    body: JSON.stringify(patch),
  })
}

export function fetchPlanSettings(): Promise<ApiResponse<PlanSettings>> {
  return request<ApiResponse<PlanSettings>>('/plans/settings')
}

export function updatePlanSettings(value: PlanSettings): Promise<ApiResponse<PlanSettings>> {
  return request<ApiResponse<PlanSettings>>('/plans/settings', {
    method: 'PUT',
    body: JSON.stringify(value),
  })
}

export function fetchPlanAnalysis(planId: string): Promise<ApiResponse<PlanAnalysis>> {
  return request<ApiResponse<PlanAnalysis>>(`${planPath(planId)}/analysis`)
}

/**
 * 只读计划周序列（统计图数据）。
 * 该端点需登录教务；401 时不跳转登录页，交由计划页显示提示并保持其余功能可用。
 */
export function fetchPlanSeries(planId: string): Promise<ApiResponse<PlanSeriesResponse>> {
  return request<ApiResponse<PlanSeriesResponse>>(
    `${planPath(planId)}/series`,
    undefined,
    { redirectOn401: false },
  )
}

/** 一键选课只读预检：返回候选/跳过/失败清单，不提交任何选课。 */
export function fetchPlanSelectPreflight(
  planId: string,
): Promise<ApiResponse<SelectPreflightResult>> {
  return request<ApiResponse<SelectPreflightResult>>(`${planPath(planId)}/select-preflight`)
}

// ── 计划版本历史（任务 006 s2）────────────────────────────────

export interface PlanVersionSummary {
  version_id: string
  created_at: string
  source: 'manual' | 'ai'
  label: string
  item_count: number
  total_credit: number
}

export function fetchPlanVersions(planId: string): Promise<ApiResponse<PlanVersionSummary[]>> {
  return request<ApiResponse<PlanVersionSummary[]>>(`${planPath(planId)}/versions`)
}

export function restorePlanVersion(
  planId: string,
  versionId: string,
): Promise<ApiResponse<Plan>> {
  return request<ApiResponse<Plan>>(
    `${planPath(planId)}/versions/${encodeURIComponent(versionId)}/restore`,
    { method: 'POST' },
  )
}

// ── AI 上游设置（任务 006 s3）─────────────────────────────────

export interface AiProvider {
  id: string
  name: string
  base_url: string
  model: string
  enabled: boolean
  has_api_key: boolean
  created_at: string
}

export interface AiProviderCreate {
  name: string
  base_url: string
  model: string
  api_key?: string
}

export interface AiProviderUpdate {
  name?: string
  base_url?: string
  model?: string
  api_key?: string
}

export interface AiProviderTestRequest {
  provider_id?: string
  base_url?: string
  model?: string
  api_key?: string
}

export interface AiProviderTestResult {
  ok: boolean
  supports_tools: boolean
  status_code?: number | null
  message: string
  latency_ms: number
}

export function fetchAiProviders(): Promise<ApiResponse<AiProvider[]>> {
  return request<ApiResponse<AiProvider[]>>('/ai/providers')
}

export function createAiProvider(body: AiProviderCreate): Promise<ApiResponse<AiProvider>> {
  return request<ApiResponse<AiProvider>>('/ai/providers', {
    method: 'POST',
    body: JSON.stringify(body),
  })
}

export function updateAiProvider(
  providerId: string,
  body: AiProviderUpdate,
): Promise<ApiResponse<AiProvider>> {
  return request<ApiResponse<AiProvider>>(`/ai/providers/${encodeURIComponent(providerId)}`, {
    method: 'PATCH',
    body: JSON.stringify(body),
  })
}

export function deleteAiProvider(providerId: string): Promise<ApiResponse<{ deleted: boolean }>> {
  return request<ApiResponse<{ deleted: boolean }>>(`/ai/providers/${encodeURIComponent(providerId)}`, {
    method: 'DELETE',
  })
}

export function activateAiProvider(providerId: string): Promise<ApiResponse<AiProvider>> {
  return request<ApiResponse<AiProvider>>(`/ai/providers/${encodeURIComponent(providerId)}/activate`, {
    method: 'POST',
  })
}

export function testAiProvider(body: AiProviderTestRequest): Promise<ApiResponse<AiProviderTestResult>> {
  return request<ApiResponse<AiProviderTestResult>>('/ai/providers/test', {
    method: 'POST',
    body: JSON.stringify(body),
  })
}

// ── AI 对话（SSE，任务 006 s4）────────────────────────────────
// 手写 text/event-stream 解析，支持 POST body 与 AbortSignal，不引入依赖。

export type AiChatEventName =
  | 'start'
  | 'delta'
  | 'tool_call'
  | 'tool_result'
  | 'ask_user'
  | 'done'
  | 'error'

export interface AiStartData {
  conversation_id: string
  provider: string
  model: string
  active_plan_id: string | null
  resumed?: boolean
}

export interface AiDeltaData {
  content: string
}

export interface AiToolCallData {
  id: string
  name: string
  arguments: unknown
}

export interface AiToolResultData {
  id: string
  name: string
  result: unknown
}

export interface AiAskUserOption {
  id: string
  label: string
  description: string
}

export interface AiAskUserData {
  tool_call_id: string
  question: string
  options: AiAskUserOption[]
  allow_multiple: boolean
  context: string
}

export interface AiDoneData {
  finish_reason: string
}

export interface AiErrorData {
  message: string
}

export interface AskUserAnswer {
  option_ids: string[]
  text: string
  discuss: boolean
}

const SSE_SEPARATOR = /\r?\n\r?\n/

function dispatchSseBlock(
  raw: string,
  onEvent: (name: string, data: unknown) => void,
): void {
  let eventName = 'message'
  const dataLines: string[] = []
  for (const line of raw.split(/\r?\n/)) {
    if (!line || line.startsWith(':')) continue
    if (line.startsWith('event:')) {
      eventName = line.slice(6).trim()
    } else if (line.startsWith('data:')) {
      dataLines.push(line.slice(5).replace(/^ /, ''))
    }
  }
  if (dataLines.length === 0) return
  const text = dataLines.join('\n')
  let data: unknown = text
  try {
    data = JSON.parse(text)
  } catch {
    // 保留原始文本，交由上层按字符串处理
  }
  onEvent(eventName, data)
}

/**
 * 发起一次 SSE POST 请求，逐事件回调。
 * 与 `request()` 不同，聊天流可能持续较久，不施加 15s 超时。
 */
async function streamSse(
  path: string,
  body: unknown,
  onEvent: (name: string, data: unknown) => void,
  signal?: AbortSignal,
): Promise<void> {
  const res = await fetch(`${BASE}${path}`, {
    method: 'POST',
    credentials: 'include',
    signal,
    headers: {
      'Content-Type': 'application/json',
      Accept: 'text/event-stream',
      'X-Client-Id': getClientId(),
    },
    body: JSON.stringify(body),
  })

  if (res.status === 401) {
    window.location.href = '/login'
    throw new ApiError('未登录', 401)
  }
  if (!res.ok) {
    const payload = await res.json().catch(() => ({ error: res.statusText }))
    throw new ApiError(payload.error || res.statusText, res.status)
  }
  if (!res.body) {
    throw new ApiError('浏览器不支持流式响应', 0)
  }

  const reader = res.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      buffer += decoder.decode(value, { stream: true })
      let match = SSE_SEPARATOR.exec(buffer)
      while (match && match.index !== undefined) {
        const raw = buffer.slice(0, match.index)
        buffer = buffer.slice(match.index + match[0].length)
        if (raw.trim()) dispatchSseBlock(raw, onEvent)
        match = SSE_SEPARATOR.exec(buffer)
      }
    }
    buffer += decoder.decode()
    if (buffer.trim()) dispatchSseBlock(buffer, onEvent)
  } finally {
    reader.releaseLock()
  }
}

export function streamAiChat(
  payload: { conversation_id?: string; message: string },
  onEvent: (name: string, data: unknown) => void,
  signal?: AbortSignal,
): Promise<void> {
  return streamSse('/ai/chat', payload, onEvent, signal)
}

export function answerAiQuestion(
  conversationId: string,
  answer: AskUserAnswer,
  onEvent: (name: string, data: unknown) => void,
  signal?: AbortSignal,
): Promise<void> {
  return streamSse(
    `/ai/conversations/${encodeURIComponent(conversationId)}/answer`,
    answer,
    onEvent,
    signal,
  )
}

export function resetAiConversation(
  conversationId: string,
): Promise<ApiResponse<{ deleted: boolean; conversation_id: string }>> {
  return request<ApiResponse<{ deleted: boolean; conversation_id: string }>>(
    `/ai/conversations/${encodeURIComponent(conversationId)}`,
    { method: 'DELETE' },
  )
}

// ── 教师评价库（任务 010 s9）──────────────────────────────────
// 评价数据由用户导入并启用；以下接口只读写统计数据与脱敏评价正文，
// 不包含 API Key、原始 zip/jsonl 或评价者身份。

export interface RatingsCounts {
  teachers: number
  courses: number
  evaluations: number
}

export interface RatingsStatus {
  enabled: boolean
  data_present: boolean
  schema_version: number | null
  generated_at: string | null
  imported_at: string | null
  source: string
  counts: RatingsCounts
  error: string | null
}

/** 评价分布；键为枚举值的字符串形式（如 "10"/"80"）。 */
export interface RatingsDistributions {
  rate_dist: Record<string, number>
  check_dist: Record<string, number>
  score_dist: Record<string, number>
  exam_dist: Record<string, number>
}

export interface TeacherRatingSummary {
  key: string
  name: string
  college: string
  same_name_group: string
  avg_rate: number | null
  evaluation_count: number
  course_count: number
  check_dist: Record<string, number>
  score_dist: Record<string, number>
  exam_dist: Record<string, number>
}

export interface CourseRatingSummary {
  key: string
  display_name: string
  avg_rate: number | null
  evaluation_count: number
  course_count: number
  teacher_count: number
}

export interface TeacherRatingCourse {
  id: string
  name: string
  campus: string
  category: number | null
  rate: number | null
}

export interface RatingEvaluation {
  id: string
  course_id: string
  course_name: string
  rate: number | null
  check_probability: number | null
  score: number | null
  exam_method: number | null
  description: string
  created_at: string | null
  joint_course: boolean
}

export interface RatingEvaluationPage {
  items: RatingEvaluation[]
  total: number
  limit: number
  offset: number
}

export interface TeacherRatingDetail {
  key: string
  name: string
  college: string
  same_name_group: string
  aliases: string[]
  avg_rate: number | null
  evaluation_count: number
  course_count: number
  stats: RatingsDistributions
  courses: TeacherRatingCourse[]
  evaluations: RatingEvaluationPage
}

export interface CourseRatingTeacher {
  key: string
  name: string
  college: string
}

export interface CourseRatingDetail {
  key: string
  display_name: string
  base_name: string
  course_count: number
  teacher_count: number
  teachers: CourseRatingTeacher[]
  campuses: string[]
  categories: number[]
  avg_rate: number | null
  evaluation_count: number
  stats: RatingsDistributions
  evaluations: RatingEvaluationPage
}

export interface RatingsTeacherSearchResult {
  items: TeacherRatingSummary[]
  total: number
  limit: number
  offset: number
}

export interface RatingsCourseSearchResult {
  items: CourseRatingSummary[]
  total: number
  limit: number
  offset: number
}

export interface RatingsResolveRequest {
  course_name: string
  teacher: string
  department: string
}

export interface RatingsMatchInfo {
  teacher_method: string | null
  course_method: string | null
}

export interface RatingsResolved {
  matched: boolean
  teacher: TeacherRatingSummary | null
  course: CourseRatingSummary | null
  match: RatingsMatchInfo
}

export interface RatingsResolveBatchItem {
  course_code: string
  seq_code: string
  course_name: string
  teacher: string
  department: string
}

export interface RatingsResolveBatchItemResult extends RatingsResolved {
  course_code: string
  seq_code: string
}

export interface RatingsResolveBatchResult {
  items: RatingsResolveBatchItemResult[]
}

export function fetchRatingsStatus(): Promise<ApiResponse<RatingsStatus>> {
  return request<ApiResponse<RatingsStatus>>('/ratings/status')
}

/**
 * 上传评价数据 zip。multipart 上传不设置 JSON Content-Type，
 * 由浏览器写入 boundary；50MB 上限由后端校验。
 */
export function importRatings(file: File): Promise<ApiResponse<RatingsStatus>> {
  const form = new FormData()
  form.append('file', file)
  return request<ApiResponse<RatingsStatus>>(
    '/ratings/import',
    { method: 'POST', body: form },
    { jsonContentType: false, timeoutMs: 120000 },
  )
}

export function toggleRatings(enabled: boolean): Promise<ApiResponse<RatingsStatus>> {
  return request<ApiResponse<RatingsStatus>>('/ratings/toggle', {
    method: 'POST',
    body: JSON.stringify({ enabled }),
  })
}

export function deleteRatings(): Promise<ApiResponse<RatingsStatus>> {
  return request<ApiResponse<RatingsStatus>>('/ratings/data', { method: 'DELETE' })
}

function ratingsQuery(params: Record<string, string | number>): string {
  const search = new URLSearchParams()
  for (const [key, value] of Object.entries(params)) {
    search.set(key, String(value))
  }
  return search.toString()
}

export function searchRatingTeachers(
  q = '',
  limit = 20,
  offset = 0,
): Promise<ApiResponse<RatingsTeacherSearchResult>> {
  return request<ApiResponse<RatingsTeacherSearchResult>>(
    `/ratings/teachers?${ratingsQuery({ q, limit, offset })}`,
  )
}

export function fetchTeacherRatingDetail(
  key: string,
  limit = 20,
  offset = 0,
): Promise<ApiResponse<TeacherRatingDetail>> {
  return request<ApiResponse<TeacherRatingDetail>>(
    `/ratings/teachers/detail?${ratingsQuery({ key, limit, offset })}`,
  )
}

export function searchRatingCourses(
  q = '',
  limit = 20,
  offset = 0,
): Promise<ApiResponse<RatingsCourseSearchResult>> {
  return request<ApiResponse<RatingsCourseSearchResult>>(
    `/ratings/courses?${ratingsQuery({ q, limit, offset })}`,
  )
}

export function fetchCourseRatingDetail(
  key: string,
  limit = 20,
  offset = 0,
): Promise<ApiResponse<CourseRatingDetail>> {
  return request<ApiResponse<CourseRatingDetail>>(
    `/ratings/courses/detail?${ratingsQuery({ key, limit, offset })}`,
  )
}

export function resolveRatings(
  body: RatingsResolveRequest,
): Promise<ApiResponse<RatingsResolved>> {
  return request<ApiResponse<RatingsResolved>>('/ratings/resolve', {
    method: 'POST',
    body: JSON.stringify(body),
  })
}

export function resolveRatingsBatch(
  items: RatingsResolveBatchItem[],
): Promise<ApiResponse<RatingsResolveBatchResult>> {
  return request<ApiResponse<RatingsResolveBatchResult>>('/ratings/resolve-batch', {
    method: 'POST',
    body: JSON.stringify({ items }),
  })
}

// ── 网络设置（任务 012 s10）────────────────────────────────

export interface NetworkSettings {
  /** 是否允许局域网访问；默认关闭。 */
  lanAccess: boolean
}

/** 读取局域网访问开关。 */
export function fetchNetworkSettings(): Promise<NetworkSettings> {
  return request<NetworkSettings>('/settings/network')
}

/**
 * 切换局域网访问开关。
 * 后端在同一端口重绑 0.0.0.0 / 127.0.0.1，失败时返回可读错误并回滚。
 */
export function updateNetworkSettings(lanAccess: boolean): Promise<NetworkSettings> {
  return request<NetworkSettings>('/settings/network', {
    method: 'PUT',
    body: JSON.stringify({ lanAccess }),
  })
}

// ── 本地凭据与数据目录（任务 013 s2）──────────────────────────
// 凭据接口由后端 Fernet 加密落盘、仅回环可访问；列表等响应不含密码。

export interface CredentialMeta {
  username: string
  /** ISO 8601 最近使用时间。 */
  lastUsedAt: string
}

export interface CredentialListData {
  items: CredentialMeta[]
}

/** `resolve` 是唯一返回明文密码的端点，仅供登录页填充表单。 */
export interface ResolvedCredential {
  username: string
  password: string
}

export interface StorageInfo {
  dataDir: string
}

export interface StorageOpenResult {
  opened: boolean
}

export interface StorageClearResult {
  cleared: boolean
  restartRequired: boolean
}

/** 读取已保存账号列表（仅用户名与最近使用时间）。 */
export async function fetchCredentials(): Promise<CredentialMeta[]> {
  const res = await request<ApiResponse<CredentialListData>>('/credentials')
  return res.data?.items ?? []
}

/** 解析指定账号密码；不存在时后端返回 404。 */
export async function resolveCredential(username: string): Promise<ResolvedCredential> {
  const res = await request<ApiResponse<ResolvedCredential>>('/credentials/resolve', {
    method: 'POST',
    body: JSON.stringify({ username }),
  })
  if (!res.data) {
    throw new ApiError(res.error || '未保存该账号', 404)
  }
  return res.data
}

/** 保存账号密码，返回最新列表。 */
export async function saveCredential(
  username: string,
  password: string,
): Promise<CredentialMeta[]> {
  const res = await request<ApiResponse<CredentialListData>>('/credentials', {
    method: 'POST',
    body: JSON.stringify({ username, password }),
  })
  return res.data?.items ?? []
}

/** 删除指定账号，返回剩余列表。 */
export async function removeCredential(username: string): Promise<CredentialMeta[]> {
  const res = await request<ApiResponse<CredentialListData>>('/credentials/remove', {
    method: 'POST',
    body: JSON.stringify({ username }),
  })
  return res.data?.items ?? []
}

/**
 * 清空全部凭据。
 * 端点无请求体；显式发送 `{}`，避免空 body 触发 JSON 解析错误。
 */
export async function clearCredentials(): Promise<void> {
  await request<ApiResponse<{ cleared: boolean }>>('/credentials/clear', {
    method: 'POST',
    body: JSON.stringify({}),
  })
}

/** 读取应用数据目录路径。 */
export async function fetchStorageInfo(): Promise<StorageInfo> {
  const res = await request<ApiResponse<StorageInfo>>('/settings/storage')
  if (!res.data) {
    throw new ApiError(res.error || '无法读取本地数据目录', 500)
  }
  return res.data
}

/** 用系统文件管理器打开数据目录（仅回环可调用）。 */
export async function openDataDir(): Promise<StorageOpenResult> {
  const res = await request<ApiResponse<StorageOpenResult>>('/settings/storage/open', {
    method: 'POST',
    body: JSON.stringify({}),
  })
  return res.data ?? { opened: true }
}

/** 清空数据目录全部内容并提示重启应用（仅回环可调用）。 */
export async function clearLocalData(): Promise<StorageClearResult> {
  const res = await request<ApiResponse<StorageClearResult>>('/settings/storage/clear', {
    method: 'POST',
    body: JSON.stringify({}),
  })
  return res.data ?? { cleared: true, restartRequired: true }
}

// ── 启动弹窗状态（任务 011 s5）──────────────────────────────

/** 启动状态：每后端进程、每 client 仅首次返回 `show: true`。 */
export interface IntroStatus {
  show: boolean
}

/**
 * 查询是否展示启动使用指南。
 *
 * 后端在首次查询时即记录已展示，同进程后续查询返回 `false`；
 * 因此只应在 App 挂载时请求一次（见 `hooks/useIntro.ts` 的模块级缓存）。
 */
export function fetchIntroStatus(): Promise<ApiResponse<IntroStatus>> {
  return request<ApiResponse<IntroStatus>>('/intro/status')
}

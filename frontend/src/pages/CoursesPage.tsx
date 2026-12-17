/**
 * 课程列表页
 *
 * 数据获取策略（按优先级）：
 *
 * 1. 本地缓存优先
 *    - 首次加载 / 切换选课模式时，先查 IndexedDB 本地缓存
 *    - 有「全量缓存」→ 直接展示，不再请求 API
 *    - 有「页面缓存」→ 展示缓存页面，后台异步拉取全量
 *    - 无缓存 → 发起 API 请求
 *
 * 2. 全量获取（background）
 *    逐页拉取指定模式下的全部课程，累积在 fullState 中。
 *    全部拉取完成后保存到本地缓存，同时清理页面缓存。
 *    可通过「自动同步」开关暂停后台全量获取。
 *
 * 3. 实时选课人数
 *    课程内容（名称/时间/教师等）缓存后不再更新。
 *    「刷新人数」按钮仅更新已选人数（enrolled），不更新课程内容。
 */

import { useState, useMemo, useEffect, useCallback, useRef } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useCourses, useSchedule, useFilterOptions, useFullCachedCourses } from '../hooks/useCourses'
import {
  fetchCourses,
  refreshEnrollmentsInBatches,
  fetchMajors,
  ApiError,
  LONG_TIMEOUT_MS,
  type CourseInfo,
  type EnrollmentUpdate,
  type SingleSelectResult,
} from '../api/client'
import { setFullCache, clearFullCache, clearPageCache, CACHE_TTL } from '../utils/courseCache'
import { usePlans, useAddPlanItem } from '../hooks/usePlans'
import {
  indexRatingResolveResults,
  ratingResolveKey,
  useRatingsResolveBatch,
  useRatingsStatus,
} from '../hooks/useRatings'
import CourseCard from '../components/CourseCard'
import CourseDetailDrawer from '../components/CourseDetailDrawer'
import RatingDrawer, { type RatingTarget } from '../components/RatingDrawer'
import FilterBar, { type FilterValues, type SlotSelection } from '../components/FilterBar'
import SlotPicker from '../components/SlotPicker'
import { getClientId } from '../utils/clientId'
import { submitSelectCourse, fetchSelectCaptcha, batchSelectCourses, startGrab, getGrabStatus, stopGrab, submitGrabCaptcha, listGrabTasks, addGrabCourses, type GrabStatusData } from '../api/client'
import type {
  RatingsResolveBatchItem,
  RatingsResolveBatchItemResult,
  ScheduleCourse,
} from '../api/client'

// ── 工具函数 ──────────────────────────────────────────────────

/** 当前课表中与本课程时间重叠的其他课程（排除课程号相同的已选课程） */
function conflictingCourses(course: CourseInfo, schedule: ScheduleCourse[]): ScheduleCourse[] {
  return schedule.filter(sc => {
    if (sc.course_code === course.course_code) return false
    return course.time_slots.some(ts1 =>
      sc.time_slots.some(ts2 => {
        if (ts1.weekday !== ts2.weekday) return false
        const ts1End = ts1.start_period + ts1.duration
        const ts2End = ts2.start_period + ts2.duration
        return !(ts1End <= ts2.start_period || ts2End <= ts1.start_period)
      }),
    )
  })
}

/** 检查课程是否与已有课表存在时间段重叠冲突（自身已选不算冲突） */
function hasTimeConflict(course: CourseInfo, schedule: ScheduleCourse[]): boolean {
  return conflictingCourses(course, schedule).length > 0
}

/** 解析课程限制文本，判断某专业是否有资格选课（前端版，与后端逻辑一致） */
function isMajorEligible(major: string, restriction: string): boolean {
  if (!restriction || !major) return true

  // 去除专业名称末尾的通用后缀避免通配匹配
  const stripMajorSuffix = (name: string): string => {
    for (const suffix of ['学院', '大学', '系']) {
      if (name.endsWith(suffix) && name.length > suffix.length) {
        return name.slice(0, -suffix.length)
      }
    }
    return name
  }
  major = stripMajorSuffix(major)

  // 无限制关键词
  const unrestrictedKeywords = ['全校', '不限', '无限制', '全部专业', '无']
  if (unrestrictedKeywords.some(kw => restriction.includes(kw))) return true

  // 清理函数
  const cleanName = (name: string): string => {
    let s = name.trim()
    s = s.replace(/^\d{4}级/, '')
    s = s.replace(/(?:班?开课|学生选课|学生开课|学生|培养方案|教学计划|实验班)$/, '')
    s = s.replace(/^\d{4}级/, '')
    return s.trim()
  }

  const isValidName = (name: string): boolean => {
    const skipKeywords = new Set(['主修', '辅修', '允许', '限制', '专业', '院系', '性别', '年级', '修读', '类型', '培养方案', '教学计划', '开课', '选课', '学生'])
    return !(!name || name.length < 2 || skipKeywords.has(name) || /^[\d\s、，,；;.。\n\r\t]+$/.test(name))
  }

  // 匹配检查
  const matchesMajor = (a: string, b: string): boolean => {
    if (a.includes(b) || b.includes(a)) return true
    const bigrams = (s: string) => { const r = new Set<string>(); for (let i = 0; i < s.length - 1; i++) r.add(s.substring(i, i + 2)); return r }
    const ab = bigrams(a), bb = bigrams(b)
    for (const bg of ab) { if (bb.has(bg)) return true }
    return false
  }

  // 按分号拆分子句
  const clauses = restriction.split(/[；;]/).map(c => c.trim()).filter(Boolean)
  if (clauses.length === 0) return true

  // 分隔符（不拆分括号内）
  const majorSep = /(?![^（(]*[）)])[，,、；;/]/
  const splitMajors = (text: string): string[] => {
    let cleaned = text.replace(/^[：:、\s]*专业[：:、\s]*/, '').trim()
    let parts = cleaned.split(majorSep).map(s => s.trim()).filter(Boolean)
    if (parts.length === 1 && /\s/.test(parts[0])) {
      parts = parts[0].split(/\s+/).filter(Boolean)
    }
    const seen = new Set<string>()
    const result: string[] = []
    for (const p of parts) {
      const c = cleanName(p)
      if (isValidName(c) && !seen.has(c)) { seen.add(c); result.push(c) }
    }
    return result
  }

  // 正则模式（处理换行：限制文本包含 \n，使用 's' flag 匹配跨行内容）
  const inclusivePatterns = [
    /允许院系专业[：:\s]+(.+?)(?:允许|$)/s,
    /(?<!不)(?:限制专业|面向专业|只面向|仅面向|仅限|招生面向|面向)[：:\s]*(.+?)(?:\n|允许|$)/s,
    /允许修读方案[：:\s]+(.+?)(?:允许|$)/s,
    /仅(?:限|面向)[：:\s]*(.+?)(?:\n|;|$)/s,
    /(?:限|只限|限于)[：:\s]*(.+?)(?:\n|允许|$)/s,
  ]
  const exclusivePatterns = [
    /(?:不面向专业|不面向)[：:\s]+(.+?)(?:允许|\n|$)/s,
    /(?:除|排除|不含|不含专业|非)[：:\s]+(.+?)(?:允许|\n|$)/s,
  ]

  const parseClause = (clause: string): { included: string[]; excluded: string[] } => {
    for (const pattern of inclusivePatterns) {
      const m = pattern.exec(clause); if (m) return { included: splitMajors(m[1]), excluded: [] }
    }
    for (const pattern of exclusivePatterns) {
      const m = pattern.exec(clause); if (m) return { included: [], excluded: splitMajors(m[1]) }
    }
    if (clause.includes('专业')) {
      const generic = /(?:专业|面向)?[：:\s]*([一-鿿]{2,10}(?:[，,、\s][一-鿿]{2,10}){0,10})/.exec(clause)
      if (generic) return { included: splitMajors(generic[1]), excluded: [] }
    }
    return { included: [], excluded: [] }
  }

  let hasRestriction = false
  const included: string[] = []
  const excluded: string[] = []

  for (const clause of clauses) {
    const { included: incl, excluded: excl } = parseClause(clause)
    if (incl.length > 0 || excl.length > 0) hasRestriction = true
    included.push(...incl)
    excluded.push(...excl)
  }

  if (hasRestriction) {
    if (included.length > 0) return included.some((zy: string) => matchesMajor(major, zy))
    if (excluded.length > 0) return !excluded.some((zy: string) => matchesMajor(major, zy))
  }

  return true
}

/**
 * 计算选中概率（任务 016 s2）：课余量 ÷（已选人数 + 1）。
 * 容量 ≤0 → 0；直选模式余量 >0 → 1；已选人数 ≤0 时用 `capacity - remaining`
 * 回退估算；结果 clamp 到 0–1，与服务端 `selectionProbability` 完全一致。
 * 分母 +1 后不会除零，无需单独的 `enrolled <= 0` 分支。
 */
function calcProbability(c: CourseInfo): number {
  if (c.capacity <= 0) return 0
  if (c.selection_mode?.includes('直选')) return c.remaining > 0 ? 1 : 0
  const enrolled = c.enrolled > 0 ? c.enrolled : Math.max(0, c.capacity - c.remaining)
  const ratio = c.remaining / (enrolled + 1)
  return Math.max(0, Math.min(1, ratio))
}

/** 展开课程全部占用格子（`weekday-period`），越界节次裁剪到 1–12。 */
function courseSlotKeys(course: CourseInfo): string[] {
  const keys: string[] = []
  for (const slot of course.time_slots) {
    if (!Number.isFinite(slot.weekday) || slot.weekday < 1 || slot.weekday > 7) continue
    const start = Math.max(1, slot.start_period)
    const end = Math.min(12, slot.start_period + Math.max(1, slot.duration) - 1)
    for (let period = start; period <= end; period += 1) {
      keys.push(`${slot.weekday}-${period}`)
    }
  }
  return keys
}

/** 课程是否满足位置筛选：全部节次都落在所选格子内（未选任何格子时始终满足）。 */
function courseMatchesSlots(course: CourseInfo, slots: SlotSelection[]): boolean {
  if (slots.length === 0) return true
  const wanted = new Set(slots.map((slot) => `${slot.weekday}-${slot.period}`))
  return courseSlotKeys(course).every((key) => wanted.has(key))
}

/** 将时间戳格式化为可读时间 */
function formatTime(ts: number): string {
  const d = new Date(ts)
  return `${d.getMonth() + 1}月${d.getDate()}日 ${d.getHours().toString().padStart(2, '0')}:${d.getMinutes().toString().padStart(2, '0')}`
}

/** 格式化缓存过期剩余时间 */
function formatTTL(cachedAt: number): string {
  const remaining = CACHE_TTL - (Date.now() - cachedAt)
  if (remaining <= 0) return '已过期'
  const hours = Math.floor(remaining / 3600000)
  const mins = Math.floor((remaining % 3600000) / 60000)
  if (hours >= 24) return `${Math.floor(hours / 24)}天${hours % 24}小时`
  if (hours > 0) return `${hours}小时${mins}分`
  return `${mins}分`
}

// ── 客户端全量筛选 ────────────────────────────────────────────

function filterAllCourses(
  courses: CourseInfo[],
  filter: FilterValues,
  sortBy: string,
  probMin: number,
  probMax: number,
): CourseInfo[] {
  let list = [...courses]

  const kw = filter.keyword.trim().toLowerCase()
  if (kw) {
    const matched: Array<CourseInfo & { matched_fields?: string[] }> = []
    for (const c of list) {
      const fields: string[] = []
      if (c.name.toLowerCase().includes(kw)) fields.push('name')
      if (c.course_code.toLowerCase().includes(kw)) fields.push('course_code')
      if (c.teachers.some(t => t.toLowerCase().includes(kw))) fields.push('teachers')
      if (fields.length > 0) {
        matched.push({ ...c, matched_fields: fields })
      }
    }
    list = matched as CourseInfo[]
  }

  if (filter.campus) {
    const cp = filter.campus.toLowerCase()
    list = list.filter(c => c.campus.toLowerCase().includes(cp))
  }

  if (filter.department) {
    const dp = filter.department.toLowerCase()
    list = list.filter(
      c =>
        c.department.toLowerCase().includes(dp) ||
        c.department_code.toLowerCase().includes(dp),
    )
  }

  if (filter.course_category) {
    const cc = filter.course_category.toLowerCase()
    list = list.filter(
      c =>
        c.course_category.toLowerCase().includes(cc) ||
        c.course_category_code.toLowerCase().includes(cc) ||
        c.course_category2.toLowerCase().includes(cc) ||
        c.course_category2_code.toLowerCase().includes(cc),
    )
  }

  // 按用户专业过滤（前端兜底：当后端未过滤或使用本地缓存时）
  if (filter.myMajor) {
    const major = filter.myMajor.trim()
    if (major) {
      list = list.filter(c => isMajorEligible(major, c.restriction))
    }
  }

  // 位置筛选：课程全部上课节次都必须落在所选 7×12 格子内。
  if (filter.slots.length > 0) {
    list = list.filter(c => courseMatchesSlots(c, filter.slots))
  }

  for (const c of list) {
    c.selection_probability = calcProbability(c)
  }

  const pMin = probMin / 100
  const pMax = probMax / 100
  if (pMin > 0 || pMax < 1) {
    list = list.filter(c => c.selection_probability >= pMin && c.selection_probability <= pMax)
  }

  if (sortBy === 'probability_desc') {
    list.sort((a, b) => b.selection_probability - a.selection_probability)
  } else if (sortBy === 'probability_asc') {
    list.sort((a, b) => a.selection_probability - b.selection_probability)
  }

  return list
}

// ── 组件 ──────────────────────────────────────────────────────

export default function CoursesPage() {
  const [filter, setFilter] = useState<FilterValues>({
    mode: 'free',
    keyword: '',
    campus: '',
    department: '',
    course_category: '',
    hideConflict: true,
    hideFull: true,
    myMajor: '',
    slots: [],
  })

  // ── 位置筛选弹窗 ──
  const [slotPickerOpen, setSlotPickerOpen] = useState(false)

  // ── 专业列表 ──
  const [majors, setMajors] = useState<string[]>([])

  // 挂载时获取专业列表
  useEffect(() => {
    fetchMajors().then(res => {
      if (res.success && res.data) {
        setMajors(res.data)
      }
    }).catch(() => {/* 专业列表获取失败不影响核心功能 */})
  }, [])
  const [sortBy, setSortBy] = useState('default')
  const [probMin, setProbMin] = useState(0)
  const [probMax, setProbMax] = useState(100)
  const [page, setPage] = useState(1)
  const pageSize = 50

  // ── 缓存状态 ──
  const [cacheLoaded, setCacheLoaded] = useState(false)
  const [cacheSource, setCacheSource] = useState<'full' | 'page' | 'none'>('none')
  const [cacheTimestamp, setCacheTimestamp] = useState<number>(0)

  // ── 全量获取状态 ──
  const [fullPhase, setFullPhase] = useState<'idle' | 'running' | 'done'>('idle')
  const [fullState, setFullState] = useState<{
    courses: CourseInfo[]
    nextPage: number
    total: number
  }>({ courses: [], nextPage: 1, total: 0 })
  const [fullTick, setFullTick] = useState(0)

  // ── 开关（自动全量同步） ──
  const [autoFetch, setAutoFetch] = useState(true)

  // ── 刷新人数状态 ──
  const [refreshingEnroll, setRefreshingEnroll] = useState(false)
  const [refreshProgress, setRefreshProgress] = useState<{ processed: number; total: number } | null>(null)
  const [refreshMessage, setRefreshMessage] = useState<string | null>(null)
  const [lastRefreshTime, setLastRefreshTime] = useState<string>('')

  // ── 强制刷新标记（用户点击刷新按钮时触发，清除缓存后要求重新获取） ──
  const [forceRefresh, setForceRefresh] = useState(0)

  // ── 选课状态 ──
  const [selecting, setSelecting] = useState<string | null>(null)
  const [selectError, setSelectError] = useState<string | null>(null)
  const [selectSuccess, setSelectSuccess] = useState<string | null>(null)
  const [selectingLoading, setSelectingLoading] = useState(false)
  const [captchaUrl, setCaptchaUrl] = useState<string | null>(null)
  const [captchaLoading, setCaptchaLoading] = useState(false)
  const [captchaRequired, setCaptchaRequired] = useState(false)
  const [inputCode, setInputCode] = useState('')

  // ── 课程详情抽屉与评价抽屉 ──
  const [detailCourse, setDetailCourse] = useState<CourseInfo | null>(null)
  const [ratingTarget, setRatingTarget] = useState<RatingTarget | null>(null)

  // ── 批量选课状态 ──
  const [selectedKeys, setSelectedKeys] = useState<Set<string>>(new Set())
  const [batchSelecting, setBatchSelecting] = useState(false)
  const [batchResults, setBatchResults] = useState<SingleSelectResult[] | null>(null)
  const [batchStatusMessage, setBatchStatusMessage] = useState<string | null>(null)

  // ── 批量选课验证码弹窗 ──
  const [batchCaptchaOpen, setBatchCaptchaOpen] = useState(false)
  const [batchCaptchaUrl, setBatchCaptchaUrl] = useState<string | null>(null)
  const [batchCaptchaCode, setBatchCaptchaCode] = useState('')
  const [batchCaptchaSubmitting, setBatchCaptchaSubmitting] = useState(false)
  const [batchCaptchaError, setBatchCaptchaError] = useState<string | null>(null)
  const [batchCaptchaPendingCourses, setBatchCaptchaPendingCourses] = useState<Array<{ course_code: string; seq_code: string }>>([])
  const [batchCaptchaPartialResults, setBatchCaptchaPartialResults] = useState<SingleSelectResult[]>([])

  // ── 抢课状态 ──
  const [grabDialogOpen, setGrabDialogOpen] = useState(false)
  const [grabStartTime, setGrabStartTime] = useState(() => {
    const now = new Date()
    now.setSeconds(now.getSeconds() + 10)
    return now.toISOString().slice(0, 16)  // "2026-07-08T12:00"
  })
  const [grabFrequency, setGrabFrequency] = useState(0.5)
  const [grabTaskId, setGrabTaskId] = useState<string | null>(null)
  const [grabStatusData, setGrabStatusData] = useState<GrabStatusData | null>(null)
  const [grabPolling, setGrabPolling] = useState(false)
  const grabPollRef = useRef<number | null>(null)
  const [grabStarting, setGrabStarting] = useState(false)
  const [grabStartError, setGrabStartError] = useState<string | null>(null)
  const [grabCaptchaCode, setGrabCaptchaCode] = useState('')
  const [grabCaptchaSubmitting, setGrabCaptchaSubmitting] = useState(false)
  const [activeGrabTasks, setActiveGrabTasks] = useState<GrabStatusData[]>([])
  const [addingToGrab, setAddingToGrab] = useState(false)

  // ── 模拟课表加入 ──
  const [targetPlanId, setTargetPlanId] = useState('')
  const [planNotice, setPlanNotice] = useState<string | null>(null)
  const { data: planSummaries } = usePlans()
  const addToPlanMutation = useAddPlanItem()
  const plans = useMemo(() => planSummaries ?? [], [planSummaries])
  useEffect(() => {
    if (!targetPlanId && plans.length > 0) setTargetPlanId(plans[0].id)
  }, [plans, targetPlanId])

  const handleAddToPlan = useCallback(
    async (course: CourseInfo) => {
      if (!targetPlanId) {
        setPlanNotice('暂无模拟课表，请先到「模拟课表」页创建')
        return
      }
      const vars = {
        planId: targetPlanId,
        courseCode: course.course_code,
        seqCode: course.seq_code,
      }
      try {
        await addToPlanMutation.mutateAsync(vars)
        setPlanNotice(`✅ 已加入模拟课表：${course.name}`)
      } catch (err) {
        const message = err instanceof Error ? err.message : '加入失败'
        const canForce =
          err instanceof ApiError && err.status === 422 && message.includes('不可选')
        if (canForce && window.confirm(`${message}\n\n是否强制加入？`)) {
          try {
            await addToPlanMutation.mutateAsync({ ...vars, force: true })
            setPlanNotice(`✅ 已强制加入模拟课表：${course.name}`)
          } catch (forceErr) {
            setPlanNotice(
              `❌ ${forceErr instanceof Error ? forceErr.message : '强制加入失败'}`,
            )
          }
        } else if (!canForce) {
          setPlanNotice(`❌ ${message}`)
        }
      }
    },
    [addToPlanMutation, targetPlanId],
  )

  const hasFilter = !!(filter.keyword || filter.campus || filter.department || filter.course_category || filter.myMajor)

  // ── 共享全量缓存（通过 React Query，与 DashboardPage 共用） ──
  const queryClient = useQueryClient()
  const { data: cachedCourses } = useFullCachedCourses(filter.mode)

  // 「刷新人数」的目标：当前模式下全部缓存课程。
  // React Query 命中全量缓存时优先用它；全量获取完成但尚未回写 React Query 时用 fullState。
  const allCachedCourses = useMemo(
    () => (cachedCourses && cachedCourses.length > 0 ? cachedCourses : fullState.courses),
    [cachedCourses, fullState.courses],
  )

  // ── 缓存加载 ──
  // 切换 mode / 强制刷新 / 缓存数据变化时，统一处理状态重置与恢复
  //
  // 逻辑：
  //   1. 总是在当前 effect 中先重置（清空旧数据）
  //   2. 若 cachedCourses 有数据（React Query 内存缓存命中），立即恢复
  //   3. 若 cachedCourses 为 undefined（新 mode 首次加载），等待异步数据
  //   4. 若 cachedCourses 为 null（无后端缓存），允许降级到逐页拉取
  //
  // 合并 filter.mode 和 forceRefresh 到同一个 effect 中，
  // 避免「重置 effect」和「恢复 effect」分离导致的竞态——
  // 当 React Query 同步返回缓存数据时，cachedCourses 引用可能不变
  // 导致恢复 effect 不触发，只剩下重置状态，课程消失。
  useEffect(() => {
    // 第一步：始终重置（无论是否有缓存）
    setCacheLoaded(false)
    setCacheSource('none')
    setCacheTimestamp(0)
    setFullState({ courses: [], nextPage: 1, total: 0 })
    setFullPhase('idle')
    setFullTick(0)
    setPage(1)

    // 第二步：缓存数据就绪（非 undefined）时恢复
    if (cachedCourses === undefined) return // 仍在加载中（undefined vs null）

    if (cachedCourses && cachedCourses.length > 0) {
      // 全量缓存命中 → 立即使用
      setFullState({ courses: cachedCourses, nextPage: 999999, total: cachedCourses.length })
      setFullPhase('done')
      setCacheSource('full')
      setCacheTimestamp(Date.now())
    }
    // else: null = 缓存不存在，允许降级到逐页拉取

    // 标记缓存加载完成
    setCacheLoaded(true)
  }, [cachedCourses, filter.mode, forceRefresh])

  // ── 旧流程：PAGE_FETCHING（有筛选时，且无全量缓存时使用） ──
  const hasFullCache = cacheSource === 'full'
  const { data: coursesRes, isFetching, error } = useCourses(
    !hasFullCache && hasFilter
      ? {
          mode: filter.mode,
          keyword: filter.keyword || undefined,
          campus: filter.campus || undefined,
          department: filter.department || undefined,
          course_category: filter.course_category || undefined,
          hide_conflict: filter.hideConflict,
          sort_by: sortBy !== 'default' ? sortBy : undefined,
          prob_min: probMin > 0 || probMax < 100 ? probMin / 100 : undefined,
          prob_max: probMin > 0 || probMax < 100 ? probMax / 100 : undefined,
          page,
          page_size: pageSize,
          my_major: filter.myMajor || undefined,
        }
      : undefined,
    { enabled: !hasFullCache && hasFilter && cacheLoaded },
  )

  // ── 课表与筛选选项 ──
  const { data: scheduleRes } = useSchedule()
  const { data: filterOptions } = useFilterOptions()

  // ── FULL_FETCHING：逐页拉取（仅在无全量缓存时启动） ──
  const fullPage = fullPhase === 'running' ? fullState.nextPage : null

  const { data: fullPageData } = useQuery({
    queryKey: ['fullPage', filter.mode, fullPage, fullTick],
    queryFn: () => {
      if (!fullPage || fullPhase !== 'running') return null as any
      // 后端首次全量抓取会同步刷新约 6400 门人数，必须显式放宽超时。
      return fetchCourses(
        { mode: filter.mode, page: fullPage, page_size: 50, skip_enrollments: true, my_major: filter.myMajor || undefined },
        { timeoutMs: LONG_TIMEOUT_MS },
      )
    },
    enabled: fullPhase === 'running' && fullPage !== null,
    staleTime: 5 * 60 * 1000,
    retry: 1,
  })

  // 累积全量数据
  useEffect(() => {
    if (fullPhase !== 'running' || !fullPageData?.data) return
    const { items, total } = fullPageData.data
    if (!items.length && fullState.total === 0) return

    setFullState(prev => {
      const newCourses = [...prev.courses, ...items]
      const newTotal = total || prev.total || 0
      const totalPages = Math.max(1, Math.ceil(newTotal / 50))
      const nextPage = prev.nextPage + 1

      if (nextPage > totalPages) {
        return { courses: newCourses, nextPage: totalPages + 1, total: newTotal }
      }
      return { courses: newCourses, nextPage, total: newTotal }
    })
  }, [fullPageData, fullPhase, fullState.total])

  // 全量获取完成 → 标记 done 并保存到缓存
  useEffect(() => {
    if (fullPhase !== 'running') return
    if (fullState.total > 0 && fullState.nextPage > Math.ceil(fullState.total / 50)) {
      setFullPhase('done')
      // 保存到本地缓存
      setFullCache(filter.mode, fullState.courses)
      setCacheSource('full')
      setCacheTimestamp(Date.now())
    }
  }, [fullPhase, fullState.nextPage, fullState.total, filter.mode])

  // 触发下一页
  const hasMoreFullPages =
    fullState.total === 0 || fullState.nextPage <= Math.ceil(fullState.total / 50)

  useEffect(() => {
    if (fullPhase !== 'running' || !hasMoreFullPages) return
    const id = setTimeout(() => setFullTick(t => t + 1), 50)
    return () => clearTimeout(id)
  }, [fullPhase, fullState.nextPage, fullState.total, hasMoreFullPages])

  // ── 全量获取启停逻辑 ──
  // 有全量缓存 → 不启动全量获取
  // 无全量缓存 + cacheLoaded → 空闲时启动全量获取（autoFetch 控制）
  const pageIsBusy = cacheSource !== 'full' && hasFilter && isFetching

  useEffect(() => {
    if (!cacheLoaded) return
    if (hasFullCache) return // 有全量缓存不需要获取
    if (fullPhase === 'done') return

    if (pageIsBusy && fullPhase === 'running') {
      setFullPhase('idle')
    } else if (!pageIsBusy && fullPhase === 'idle') {
      if (autoFetch) {
        setFullPhase('running')
      }
    }
  }, [pageIsBusy, fullPhase, cacheLoaded, hasFullCache, autoFetch])

  // ── 显示数据源选择 ──
  const scheduleData = scheduleRes?.data || []

  const displayResult = useMemo((): { items: CourseInfo[]; total: number } => {
    // 优先级 1：React Query 缓存的全部课程数据
    // 直接从 cachedCourses 判断，不经 fullState / cacheSource / fullPhase 过渡
    // 避免「切回缓存有效模式时 useMemo 在 effect 恢复状态之前运行」的竞态
    if (cachedCourses && cachedCourses.length > 0) {
      const schedule = scheduleData
      let list = filterAllCourses(cachedCourses, filter, sortBy, probMin, probMax)
      if (filter.hideConflict) list = list.filter(c => !hasTimeConflict(c, schedule))
      if (filter.hideFull) list = list.filter(c => c.remaining > 0)
      const total = list.length
      const start = (page - 1) * pageSize
      return { items: list.slice(start, start + pageSize), total }
    }

    // 优先级 2：逐页拉取完成（全量获取已完成）
    if (hasFullCache || fullPhase === 'done') {
      const schedule = scheduleData
      let list = filterAllCourses(fullState.courses, filter, sortBy, probMin, probMax)
      if (filter.hideConflict) list = list.filter(c => !hasTimeConflict(c, schedule))
      if (filter.hideFull) list = list.filter(c => c.remaining > 0)
      const total = list.length
      const start = (page - 1) * pageSize
      return { items: list.slice(start, start + pageSize), total }
    }

    // 优先级 3：页面缓存
    if (cacheSource === 'page' && !hasFilter && !coursesRes?.data) {
      const items = filter.slots.length > 0
        ? fullState.courses.filter(c => courseMatchesSlots(c, filter.slots))
        : fullState.courses
      return {
        items: items.length > 0 ? items : [],
        total: filter.slots.length > 0 ? items.length : (fullState.total || 0),
      }
    }

    // 优先级 4：旧 API 流程（有筛选时走后端分页）
    // 位置筛选只在客户端生效，这里对当前页兜底过滤。
    if (hasFilter) {
      const items = filter.slots.length > 0
        ? (coursesRes?.data?.items || []).filter(c => courseMatchesSlots(c, filter.slots))
        : (coursesRes?.data?.items || [])
      return {
        items,
        total: coursesRes?.data?.total || 0,
      }
    }

    // 优先级 5：逐页拉取中的部分结果（仅限无缓存 + 未完成时）
    if (fullState.courses.length > 0) {
      const schedule = scheduleData
      let list = filter.slots.length > 0
        ? fullState.courses.filter(c => courseMatchesSlots(c, filter.slots))
        : [...fullState.courses]
      if (filter.hideConflict) list = list.filter(c => !hasTimeConflict(c, schedule))
      if (filter.hideFull) list = list.filter(c => c.remaining > 0)
      const total = list.length
      const start = (page - 1) * pageSize
      return { items: list.slice(start, start + pageSize), total }
    }

    return { items: [], total: 0 }
  }, [cachedCourses, hasFullCache, fullPhase, fullState.courses, coursesRes, filter, sortBy, probMin, probMax, page, pageSize, scheduleData, cacheSource])

  const showingCourses = displayResult.items
  const showingTotal = displayResult.total
  const showingTotalPages = Math.max(1, Math.ceil(showingTotal / pageSize))

  // ── 当前页课程的评价摘要（批量解析，按课程号+课序号缓存） ──
  const ratingsStatus = useRatingsStatus()
  const ratingsEnabled = Boolean(ratingsStatus.data?.enabled)
  const ratingItems = useMemo<RatingsResolveBatchItem[]>(
    () =>
      showingCourses.map(course => ({
        course_code: course.course_code,
        seq_code: course.seq_code,
        course_name: course.name,
        teacher: course.teachers.join('、'),
        department: course.department,
      })),
    [showingCourses],
  )
  const ratingBatch = useRatingsResolveBatch(ratingItems, ratingsEnabled)
  const ratingMap = useMemo(() => {
    const map = new Map<string, RatingsResolveBatchItemResult>()
    if (ratingsEnabled && ratingBatch.data) {
      for (const [key, result] of indexRatingResolveResults(ratingBatch.data.items)) {
        map.set(key, result)
      }
    }
    return map
  }, [ratingsEnabled, ratingBatch.data])

  const scheduleIds = new Set(
    (scheduleRes?.data || []).map(c => c.course_code),
  )

  // ── 全选状态（计算属性） ──
  const selectableCourses = showingCourses.filter(c => {
    const isFull = c.remaining <= 0
    const isSelected = scheduleIds.has(c.course_code)
    const isConflict = !isSelected && hasTimeConflict(c, scheduleData)
    return !isFull && !isSelected && !isConflict
  })
  const allSelected = selectableCourses.length > 0 &&
    selectableCourses.every(c => selectedKeys.has(`${c.course_code}_${c.seq_code}`))

  // ── 刷新选课人数（任务 018 s2：刷新当前模式全部缓存课程） ──

  /** 将一批实时人数合并进 fullState 与 React Query 共享缓存。 */
  const applyEnrollmentUpdates = useCallback((updates: EnrollmentUpdate[]) => {
    if (updates.length === 0) return
    const updateMap = new Map<string, number>()
    for (const u of updates) {
      updateMap.set(`${u.course_code}_${u.seq_code}`, u.enrolled)
    }
    const mergeEnrolled = (courses: CourseInfo[]) =>
      courses.map(c => {
        const newEnrolled = updateMap.get(`${c.course_code}_${c.seq_code}`)
        return newEnrolled === undefined ? c : { ...c, enrolled: newEnrolled }
      })

    // 概率在 displayResult 中立即重算；同步 React Query 后刷新页面仍保留实时人数。
    setFullState(prev => ({ ...prev, courses: mergeEnrolled(prev.courses) }))
    queryClient.setQueryData<CourseInfo[] | null | undefined>(
      ['fullCachedCourses', filter.mode],
      prev => (prev ? mergeEnrolled(prev) : prev),
    )
  }, [filter.mode, queryClient])

  /** 把一批人数更新写回后端磁盘缓存，保证刷新页面后概率仍按实时人数计算。 */
  const persistEnrollmentUpdates = useCallback(async (updates: EnrollmentUpdate[]) => {
    if (updates.length === 0) return
    try {
      const res = await fetch('/api/courses/cache/enrollments', {
        method: 'PATCH',
        credentials: 'include',
        headers: {
          'Content-Type': 'application/json',
          'X-Client-Id': getClientId(),
        },
        body: JSON.stringify({
          courses: updates.map(u => ({
            course_code: u.course_code,
            seq_code: u.seq_code,
            enrolled: u.enrolled,
          })),
        }),
      })
      if (!res.ok) {
        console.warn('持久化选课人数缓存失败:', res.status, res.statusText)
      }
    } catch (persistError) {
      console.warn('持久化选课人数缓存失败:', persistError)
    }
  }, [])

  const handleRefreshEnrollments = useCallback(async () => {
    if (refreshingEnroll) return
    const targets = allCachedCourses
    if (targets.length === 0) return

    setRefreshingEnroll(true)
    setRefreshMessage(null)
    setRefreshProgress({ processed: 0, total: targets.length })
    try {
      const summary = await refreshEnrollmentsInBatches(
        targets.map(c => ({ course_code: c.course_code, seq_code: c.seq_code })),
        {
          timeoutMs: LONG_TIMEOUT_MS,
          onProgress: progress => {
            setRefreshProgress({ processed: progress.processed, total: progress.total })
          },
          // 每批完成立即合并并持久化；单批失败不影响后续批次。
          onBatch: async batch => {
            applyEnrollmentUpdates(batch.updates)
            await persistEnrollmentUpdates(batch.updates)
          },
        },
      )

      setLastRefreshTime(new Date().toLocaleTimeString())
      if (summary.failed === 0) {
        setRefreshMessage(`✅ 人数刷新完成：成功 ${summary.updated} 门`)
      } else if (summary.updated === 0) {
        setRefreshMessage(
          `❌ 人数刷新失败：${summary.failed} 门未更新${summary.failedBatches > 0 ? `（${summary.failedBatches} 批请求失败）` : ''}`,
        )
      } else {
        setRefreshMessage(
          `⚠️ 人数刷新完成：成功 ${summary.updated} 门，失败 ${summary.failed} 门${summary.failedBatches > 0 ? `（${summary.failedBatches} 批请求失败）` : ''}`,
        )
      }
    } catch (e) {
      console.error('刷新选课人数失败:', e)
      setRefreshMessage(`❌ 人数刷新失败：${e instanceof Error ? e.message : '未知错误'}`)
    } finally {
      setRefreshingEnroll(false)
      setRefreshProgress(null)
    }
  }, [allCachedCourses, refreshingEnroll, applyEnrollmentUpdates, persistEnrollmentUpdates])

  // ── 强制刷新 ──
  const handleFullRefresh = useCallback(async () => {
    // 清除后端磁盘缓存
    await clearFullCache(filter.mode)
    await clearPageCache(filter.mode)
    // 清除 React Query 内存缓存（确保下次 hook 重新获取）
    queryClient.invalidateQueries({ queryKey: ['fullCachedCourses', filter.mode] })
    setCacheSource('none')
    setCacheTimestamp(0)
    // 增加强制刷新标记 → useEffect 会重新加载
    setForceRefresh(n => n + 1)
  }, [filter.mode, queryClient])

  // ── 选课 ──
  const handleSelectCourse = (course: CourseInfo) => {
    setSelecting(`${course.course_code}_${course.seq_code}`)
    setSelectError(null)
    setSelectSuccess(null)
    setInputCode('')
    setCaptchaUrl(null)
    setCaptchaRequired(false)
  }

  const handleConfirmSelect = async () => {
    if (!selecting) return
    const [courseCode, seqCode] = selecting.split('_')
    setSelectError(null)
    setSelectingLoading(true)

    try {
      const result = await submitSelectCourse({
        course_code: courseCode,
        seq_code: seqCode,
        input_code: captchaRequired ? inputCode : undefined,
      })
      if (result.success) {
        setSelectSuccess(result.data?.message || '选课成功！')
        setSelecting(null)
      } else {
        // 检测到需要验证码 → 展示验证码并提示输入
        if (result.error?.includes('验证码') && !captchaRequired) {
          setCaptchaRequired(true)
          setCaptchaLoading(true)
          setSelectError('该课程需要输入验证码，请输入后重试')
          try {
            const capRes = await fetchSelectCaptcha()
            if (capRes.success && capRes.data?.captcha) {
              setCaptchaUrl(capRes.data.captcha)
            }
          } catch {} finally {
            setCaptchaLoading(false)
          }
        } else {
          setSelectError(result.error || '选课失败')
        }
      }
    } catch (e: unknown) {
      setSelectError(e instanceof Error ? e.message : '选课请求失败')
    } finally {
      setSelectingLoading(false)
    }
  }

  const handleFilterChange = useCallback((newFilter: FilterValues) => {
    setFilter(newFilter)
    setPage(1)
    setSelectedKeys(new Set())
  }, [])

  // ── 批量选课 ──────────────────────────────────────────

  /** 切换单门课程的勾选状态 */
  const toggleSelected = useCallback((course: CourseInfo) => {
    setSelectedKeys(prev => {
      const key = `${course.course_code}_${course.seq_code}`
      const next = new Set(prev)
      if (next.has(key)) {
        next.delete(key)
      } else {
        next.add(key)
      }
      return next
    })
  }, [])

  /** 全选/取消全选当前页面的可视课程 */
  const handleSelectAll = useCallback(() => {
    if (allSelected) {
      setSelectedKeys(new Set())
    } else {
      const keys = new Set<string>()
      for (const c of showingCourses) {
        const isFull = c.remaining <= 0
        const isSelected = scheduleIds.has(c.course_code)
        const isConflict = !isSelected && hasTimeConflict(c, scheduleData)
        if (!isFull && !isSelected && !isConflict) {
          keys.add(`${c.course_code}_${c.seq_code}`)
        }
      }
      setSelectedKeys(keys)
    }
  }, [allSelected, showingCourses, scheduleIds, scheduleData])

  /** 一键提交批量选课 */
  const handleBatchSelect = useCallback(async () => {
    if (selectedKeys.size === 0) return

    setBatchSelecting(true)
    setBatchStatusMessage(null)
    setBatchResults(null)

    const coursesToSelect = showingCourses.filter(c =>
      selectedKeys.has(`${c.course_code}_${c.seq_code}`),
    )

    try {
      const res = await batchSelectCourses(
        coursesToSelect.map(c => ({ course_code: c.course_code, seq_code: c.seq_code })),
        undefined,
      )

      if (res.success && res.data) {
        const needCaptcha = res.data.results.filter(r => r.need_captcha)

        if (needCaptcha.length > 0) {
          // ⭐ 需要验证码 → 弹出验证码对话窗
          setBatchCaptchaPartialResults(res.data.results.filter(r => !r.need_captcha))
          setBatchCaptchaPendingCourses(needCaptcha.map(r => ({
            course_code: r.course_code,
            seq_code: r.seq_code,
          })))
          setBatchCaptchaCode('')
          setBatchCaptchaError(null)
          setBatchCaptchaOpen(true)

          // 获取验证码图片
          try {
            const capRes = await fetchSelectCaptcha()
            setBatchCaptchaUrl(capRes.success && capRes.data?.captcha ? capRes.data.captcha : null)
          } catch {
            setBatchCaptchaUrl(null)
          }
        } else {
          // 无需验证码 → 直接显示结果
          setBatchResults(res.data.results)
          const summary = res.data.summary
          if (summary.success === summary.total) {
            setBatchStatusMessage(`✅ 全部选课成功（${summary.success}/${summary.total}）`)
          } else if (summary.success > 0) {
            setBatchStatusMessage(`⚠️ 部分成功：${summary.success} 成功，${summary.failed} 失败`)
          } else {
            setBatchStatusMessage(`❌ 选课全部失败（${summary.failed} 门）`)
          }

          // 清除已成功的选课
          const successKeys = new Set(res.data.results.filter(r => r.success).map(r => `${r.course_code}_${r.seq_code}`))
          setSelectedKeys(prev => {
            const next = new Set(prev)
            for (const k of successKeys) next.delete(k)
            return next
          })
        }
      } else {
        setBatchStatusMessage(`❌ 批量选课请求失败: ${res.error || '未知错误'}`)
        setBatchResults([])
      }
    } catch (e: unknown) {
      setBatchStatusMessage(`❌ 批量选课出错: ${e instanceof Error ? e.message : '网络错误'}`)
    } finally {
      setBatchSelecting(false)
    }
  }, [selectedKeys, showingCourses])

  /** 批量选课 — 验证码重试 */
  const handleBatchCaptchaSubmit = useCallback(async () => {
    if (batchCaptchaPendingCourses.length === 0 || !batchCaptchaCode.trim()) return

    setBatchCaptchaSubmitting(true)
    setBatchCaptchaError(null)

    try {
      const res = await batchSelectCourses(
        batchCaptchaPendingCourses,
        batchCaptchaCode.trim(),
      )

      if (res.success && res.data) {
        const mergedResults = [...batchCaptchaPartialResults, ...res.data.results]
        const stillNeedCaptcha = res.data.results.filter(r => r.need_captcha)

        if (stillNeedCaptcha.length > 0) {
          // 仍然需要验证码 → 刷新验证码图片继续
          setBatchCaptchaPartialResults(mergedResults.filter(r => !r.need_captcha))
          setBatchCaptchaPendingCourses(stillNeedCaptcha.map(r => ({
            course_code: r.course_code,
            seq_code: r.seq_code,
          })))
          setBatchCaptchaCode('')
          setBatchCaptchaError('验证码错误或已过期，请重新输入')

          try {
            const capRes = await fetchSelectCaptcha()
            setBatchCaptchaUrl(capRes.success && capRes.data?.captcha ? capRes.data.captcha : null)
          } catch {
            setBatchCaptchaUrl(null)
          }
        } else {
          // 所有验证码问题已解决 → 显示最终结果
          setBatchCaptchaOpen(false)
          setBatchCaptchaUrl(null)
          setBatchCaptchaPendingCourses([])

          setBatchResults(mergedResults)
          const successCount = mergedResults.filter(r => r.success).length
          if (successCount === mergedResults.length) {
            setBatchStatusMessage(`✅ 全部选课成功（${successCount}/${mergedResults.length}）`)
          } else if (successCount > 0) {
            setBatchStatusMessage(`⚠️ 部分成功：${successCount} 成功，${mergedResults.length - successCount} 失败`)
          } else {
            setBatchStatusMessage(`❌ 选课全部失败（${mergedResults.length} 门）`)
          }

          // 清除已成功的选课
          const successKeys = new Set(mergedResults.filter(r => r.success).map(r => `${r.course_code}_${r.seq_code}`))
          setSelectedKeys(prev => {
            const next = new Set(prev)
            for (const k of successKeys) next.delete(k)
            return next
          })
        }
      } else {
        setBatchCaptchaError(res.error || '批量选课请求失败')
      }
    } catch (e: unknown) {
      setBatchCaptchaError(`批量选课出错: ${e instanceof Error ? e.message : '网络错误'}`)
    } finally {
      setBatchCaptchaSubmitting(false)
    }
  }, [batchCaptchaPendingCourses, batchCaptchaCode, batchCaptchaPartialResults])

  // ── 抢课 ──────────────────────────────────────────

  /** 计算默认开始时间（当前时间 + 10 秒） */
  const getDefaultStartTime = () => {
    const now = new Date()
    now.setSeconds(now.getSeconds() + 10)
    return now.toISOString().slice(0, 16)
  }

  /** 格式化剩余等待时间 */
  const formatCountdown = (startTimeStr: string): string => {
    try {
      // startTimeStr 是 "2026-07-08T12:00" 格式，补上 :00 和时区
      const target = new Date(startTimeStr + ':00+08:00')
      const now = new Date()
      const diff = Math.max(0, Math.floor((target.getTime() - now.getTime()) / 1000))
      if (diff <= 0) return '即将开始'
      if (diff < 60) return `${diff} 秒后`
      const m = Math.floor(diff / 60)
      const s = diff % 60
      return `${m} 分 ${s} 秒后`
    } catch {
      return '等待中'
    }
  }

  /** 打开抢课配置弹窗 */
  const handleOpenGrabDialog = () => {
    setGrabStartTime(getDefaultStartTime())
    setGrabFrequency(0.5)
    setGrabStartError(null)
    setGrabDialogOpen(true)
  }

  /** 开始抢课 */
  const handleStartGrab = async () => {
    if (selectedKeys.size === 0) return

    setGrabStarting(true)
    setGrabStartError(null)

    const coursesToGrab = showingCourses.filter(c =>
      selectedKeys.has(`${c.course_code}_${c.seq_code}`),
    )

    try {
      const res = await startGrab(
        coursesToGrab.map(c => ({ course_code: c.course_code, seq_code: c.seq_code })),
        grabStartTime + ':00',
        grabFrequency,
      )

      if (res.success && res.data) {
        setGrabDialogOpen(false)
        setGrabTaskId(res.data.task_id)
        // 立即开始轮询
        setGrabPolling(true)
      } else {
        setGrabStartError(res.error || '启动抢课失败')
      }
    } catch (e: unknown) {
      setGrabStartError(e instanceof Error ? e.message : '网络错误')
    } finally {
      setGrabStarting(false)
    }
  }

  /** 停止抢课 */
  const handleStopGrab = async () => {
    if (!grabTaskId) return
    try {
      await stopGrab(grabTaskId)
    } catch {
      // 忽略错误
    }
  }

  /** 提交抢课验证码 */
  const handleGrabCaptchaSubmit = async () => {
    if (!grabTaskId || !grabCaptchaCode.trim()) return
    setGrabCaptchaSubmitting(true)
    try {
      await submitGrabCaptcha(grabTaskId, grabCaptchaCode.trim())
      setGrabCaptchaCode('')
    } catch {
      // 忽略
    } finally {
      setGrabCaptchaSubmitting(false)
    }
  }

  /** 追加选中课程到现有抢课 */
  const handleAddToGrab = useCallback(async () => {
    if (selectedKeys.size === 0 || activeGrabTasks.length === 0) return
    setAddingToGrab(true)
    try {
      const coursesToAdd = showingCourses.filter(c =>
        selectedKeys.has(`${c.course_code}_${c.seq_code}`),
      )
      // 追加到第一个活跃任务
      const taskId = activeGrabTasks[0].task_id
      await addGrabCourses(
        taskId,
        coursesToAdd.map(c => ({ course_code: c.course_code, seq_code: c.seq_code })),
      )
      setSelectedKeys(new Set())
      // 重新打开抢课状态弹窗
      setGrabTaskId(taskId)
      setGrabPolling(true)
    } catch { /* 忽略 */ }
    setAddingToGrab(false)
  }, [selectedKeys, showingCourses, activeGrabTasks])

  /** 关闭抢课状态弹窗 */
  const handleCloseGrabStatus = async () => {
    // 如果卡在验证码状态，自动停止抢课（避免后台循环永久阻塞）
    if (grabTaskId && grabStatusData?.status === 'captcha') {
      try { await stopGrab(grabTaskId) } catch { /* 忽略 */ }
    }
    setGrabTaskId(null)
    setGrabStatusData(null)
    setGrabPolling(false)
    if (grabPollRef.current !== null) {
      clearInterval(grabPollRef.current)
      grabPollRef.current = null
    }
  }

  // ── 抢课状态轮询 ──
  useEffect(() => {
    if (!grabPolling || !grabTaskId) return

    const poll = async () => {
      try {
        const res = await getGrabStatus(grabTaskId!)
        if (res.success && res.data) {
          setGrabStatusData(res.data)
          // 如果任务已完成或已停止，停止轮询
          if (res.data.status === 'completed' || res.data.status === 'stopped') {
            setGrabPolling(false)
          }
        }
      } catch {
        // 轮询失败，等待下次
      }
    }

    // 立即执行一次
    poll()

    // 每 1.5 秒轮询一次
    const interval = window.setInterval(poll, 1500)
    grabPollRef.current = interval

    return () => {
      if (grabPollRef.current !== null) {
        clearInterval(grabPollRef.current)
        grabPollRef.current = null
      }
    }
  }, [grabPolling, grabTaskId])

  // ── 从 sessionStorage 恢复抢课弹窗（由 GrabTaskBar 跳转时写入） ──
  useEffect(() => {
    const grabId = sessionStorage.getItem('grabTaskId')
    if (grabId && !grabTaskId) {
      sessionStorage.removeItem('grabTaskId')
      setGrabTaskId(grabId)
      setGrabPolling(true)
    }
  }, [grabTaskId])

  // ── 通过 GrabTaskBar 的轮询同步活跃任务列表 ──
  // 每 5s 从 Layout 的自动轮询获取，这里监听 grabTaskId 变化触发一次性更新
  useEffect(() => {
    if (!grabTaskId) return
    listGrabTasks().then(res => {
      if (res.success && res.data) {
        setActiveGrabTasks(res.data.tasks.filter(t =>
          t.status === 'running' || t.status === 'waiting' || t.status === 'captcha',
        ))
      }
    }).catch(() => {})
  }, [grabTaskId])

  // ── 抢课状态快捷键 ──
  // 当抢课任务运行时，ESC 键关闭状态弹窗
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && grabTaskId) {
        handleCloseGrabStatus()
      }
    }
    window.addEventListener('keydown', handler)
    return () => window.removeEventListener('keydown', handler)
  }, [grabTaskId])

  // ── 是否有全量缓存数据（直接从 React Query 内存缓存判断，不依赖 state 过渡） ──
  const hasCacheData = !!(cachedCourses && cachedCourses.length > 0)

  // ── 加载状态 ──
  // 无缓存数据时才需要看 cacheLoaded（第一次请求或正在逐页拉取）
  const loading = !hasCacheData && (!cacheLoaded || (hasFilter && isFetching && showingCourses.length === 0))

  const selectedInPage = showingCourses.filter(c => scheduleIds.has(c.course_code)).length
  const conflictInPage = showingCourses.filter(
    c => !scheduleIds.has(c.course_code) && hasTimeConflict(c, scheduleData),
  ).length

  const closeSelectDialog = () => {
    if (selectingLoading) return
    setSelecting(null)
    setSelectError(null)
  }

  const refreshCaptcha = () => {
    setCaptchaLoading(true)
    fetchSelectCaptcha()
      .then(res => {
        if (res.success && res.data?.captcha) setCaptchaUrl(res.data.captcha)
      })
      .catch(() => {})
      .finally(() => setCaptchaLoading(false))
  }

  return (
    <div className="page courses-page">
      {/* ── 页头 ── */}
      <div className="page-head">
        <div>
          <p className="overline">课程目录</p>
          <h1>可选课程</h1>
          <p className="lede">
            {hasCacheData || hasFullCache || fullPhase === 'done'
              ? `共 ${(hasCacheData ? cachedCourses : fullState.courses).length} 门课程${displayResult.total !== (hasCacheData ? cachedCourses : fullState.courses).length ? `，筛选后 ${displayResult.total} 门` : ''}。可查看上课地点与剩余名额，加入模拟课表或直接选课。`
              : `当前显示 ${showingTotal} 门课程。可查看上课地点与剩余名额，加入模拟课表或直接选课。`}
          </p>
        </div>
        <div className="head-actions">
          {!hasCacheData && !hasFullCache && fullPhase === 'running' && (
            <span className="tag blue">
              同步人数中 {fullState.courses.length}{fullState.total > 0 ? `/${fullState.total}` : ''}
            </span>
          )}
          {(hasCacheData || hasFullCache) && (
            <span className="tag success">
              📦 缓存{cacheTimestamp ? ` · ${formatTTL(cacheTimestamp)}有效` : ''}
            </span>
          )}
          {cacheSource === 'page' && <span className="tag warning">页面缓存</span>}
          <button
            type="button"
            className="btn outline"
            onClick={handleFullRefresh}
            title="清除本地缓存，重新从教务系统获取全部课程"
          >
            <svg viewBox="0 0 24 24" className="icon" aria-hidden="true">
              <path d="M4 12a8 8 0 0 1 13.7-5.7L20 8.5" />
              <path d="M20 4v4.5h-4.5" />
              <path d="M20 12a8 8 0 0 1-13.7 5.7L4 15.5" />
              <path d="M4 20v-4.5h4.5" />
            </svg>
            全量同步
          </button>
        </div>
      </div>

      <FilterBar
        onFilterChange={handleFilterChange}
        departments={filterOptions?.departments}
        categories={filterOptions?.categories}
        categories2={filterOptions?.categories2}
        majors={majors}
        slots={filter.slots}
        onOpenSlotPicker={() => setSlotPickerOpen(true)}
      />

      {/* ── 列表工具栏 ── */}
      <div className="list-toolbar courses-toolbar">
        <span className="list-count">
          共 <strong>{showingTotal}</strong> 门 · 当前显示 {showingCourses.length} 门
          <span className="tag success">已选 {selectedInPage}</span>
          <span className="tag danger">冲突 {conflictInPage}</span>
          {filter.slots.length > 0 && <span className="tag blue">位置 {filter.slots.length} 格</span>}
          {cacheTimestamp > 0 && <span className="list-cache-time">缓存于 {formatTime(cacheTimestamp)}</span>}
        </span>
        <div className="toolbar-actions">
          {showingCourses.length > 0 && (
            <button type="button" className="text-btn" onClick={handleSelectAll}>
              {allSelected ? '取消全选' : '全选本页'}
            </button>
          )}
          <label className="select-field compact">
            <span>排序</span>
            <select value={sortBy} onChange={(e) => { setSortBy(e.target.value); setPage(1) }}>
              <option value="default">默认排序</option>
              <option value="probability_desc">选中概率 ↓</option>
              <option value="probability_asc">选中概率 ↑</option>
            </select>
          </label>

          <div className="prob-filter">
            <span>概率 {probMin}% ~ {probMax}%</span>
            <input
              type="range"
              min={0}
              max={100}
              step={5}
              value={probMin}
              aria-label="最低选中概率"
              onChange={(e) => {
                const value = Math.min(Number(e.target.value), probMax - 5)
                setProbMin(value)
                setPage(1)
              }}
            />
            <input
              type="range"
              min={0}
              max={100}
              step={5}
              value={probMax}
              aria-label="最高选中概率"
              onChange={(e) => {
                const value = Math.max(Number(e.target.value), probMin + 5)
                setProbMax(value)
                setPage(1)
              }}
            />
            {(probMin > 0 || probMax < 100) && (
              <button type="button" className="text-btn" onClick={() => { setProbMin(0); setProbMax(100); setPage(1) }}>
                清除
              </button>
            )}
          </div>

          <label className="switch">
            <input type="checkbox" checked={autoFetch} onChange={() => setAutoFetch(!autoFetch)} />
            <span>自动同步</span>
          </label>

          <button
            type="button"
            className="btn outline sm"
            onClick={handleRefreshEnrollments}
            disabled={refreshingEnroll || allCachedCourses.length === 0}
            title="刷新当前模式全部缓存课程的人数，不更新课程内容"
          >
            {refreshingEnroll
              ? `刷新中 ${refreshProgress?.processed ?? 0}/${refreshProgress?.total ?? allCachedCourses.length}`
              : lastRefreshTime ? `刷新人数（上次 ${lastRefreshTime}）` : '刷新人数'}
          </button>
        </div>
      </div>
      {refreshMessage && (
        <p className={`toolbar-hint${refreshMessage.startsWith('❌') ? ' danger-text' : ''}`}>{refreshMessage}</p>
      )}
      {!autoFetch && <p className="toolbar-hint">已暂停全量获取，仅显示当前页面数据。</p>}

      {/* ── 加入模拟课表的目标计划 ── */}
      <div className="plan-bar">
        <span className="plan-bar-label">模拟课表</span>
        {plans.length > 0 ? (
          <select
            className="plan-select"
            value={targetPlanId}
            onChange={(e) => { setTargetPlanId(e.target.value); setPlanNotice(null) }}
          >
            {plans.map(plan => (
              <option key={plan.id} value={plan.id}>
                {plan.name}（{plan.item_count} 门）
              </option>
            ))}
          </select>
        ) : (
          <span className="plan-bar-muted">暂无计划，请先到「模拟课表」页创建</span>
        )}
        <span className="plan-bar-hint">在课程卡点「＋ 模拟课表」加入；满员/限制课程会先提示，可强制加入。</span>
        {planNotice && (
          <span className={`plan-notice${planNotice.startsWith('❌') ? ' error' : ''}`}>{planNotice}</span>
        )}
      </div>

      {/* ── 选课成功提示 ── */}
      {selectSuccess && (
        <div className="banner success">
          <span>✅ {selectSuccess}</span>
          <button type="button" className="icon-btn" onClick={() => setSelectSuccess(null)} aria-label="关闭">✕</button>
        </div>
      )}

      {/* ── 加载骨架 ── */}
      {loading && (
        <div className="course-grid">
          {[1, 2, 3, 4, 5, 6].map(i => <SkeletonCard key={i} />)}
        </div>
      )}

      {error && <div className="empty-state danger-text">课程数据加载失败，请稍后重试</div>}

      {!loading && !error && showingCourses.length === 0 && (
        <div className="empty-state">
          {!hasCacheData && fullPhase === 'running' && fullState.courses.length === 0
            ? '正在加载课程数据…'
            : '没有符合当前筛选条件的课程，试试重置筛选。'}
        </div>
      )}

      {/* ── 课程卡片网格 ── */}
      {!loading && showingCourses.length > 0 && (
        <>
          <div className="course-grid">
            {showingCourses.map(course => {
              const courseKey = `${course.course_code}_${course.seq_code}`
              const isSelected = scheduleIds.has(course.course_code)
              const isConflict = !isSelected && hasTimeConflict(course, scheduleData)
              const resolvedRating = ratingMap.get(
                ratingResolveKey(course.course_code, course.seq_code),
              )
              return (
                <CourseCard
                  key={courseKey}
                  course={course}
                  isSelected={isSelected}
                  isConflict={isConflict}
                  onSelect={() => handleSelectCourse(course)}
                  schedule={scheduleData}
                  keyword={filter.keyword}
                  checked={selectedKeys.has(courseKey)}
                  onToggle={() => toggleSelected(course)}
                  onAddToPlan={() => handleAddToPlan(course)}
                  onOpenDetail={() => setDetailCourse(course)}
                  courseRating={resolvedRating?.course ?? null}
                  teacherRating={resolvedRating?.teacher ?? null}
                  onOpenTeacherRating={
                    ratingsEnabled
                      ? (key) => setRatingTarget({ kind: 'teacher', key })
                      : undefined
                  }
                />
              )
            })}
          </div>

          {showingTotalPages > 1 && (
            <div className="pager">
              <button
                type="button"
                className="btn ghost sm"
                onClick={() => setPage(p => Math.max(1, p - 1))}
                disabled={page <= 1}
              >
                上一页
              </button>
              <span className="pager-info">第 <strong>{page}</strong> / {showingTotalPages} 页</span>
              <button
                type="button"
                className="btn ghost sm"
                onClick={() => setPage(p => Math.min(showingTotalPages, p + 1))}
                disabled={page >= showingTotalPages}
              >
                下一页
              </button>
            </div>
          )}
        </>
      )}

      {/* ── 共享课程详情抽屉 ── */}
      <CourseDetailDrawer
        course={detailCourse}
        open={detailCourse !== null}
        onClose={() => setDetailCourse(null)}
        isSelected={detailCourse ? scheduleIds.has(detailCourse.course_code) : false}
        isConflict={detailCourse ? !scheduleIds.has(detailCourse.course_code) && hasTimeConflict(detailCourse, scheduleData) : false}
        onSelect={() => {
          const course = detailCourse
          setDetailCourse(null)
          if (course) handleSelectCourse(course)
        }}
        onAddToPlan={() => {
          const course = detailCourse
          setDetailCourse(null)
          if (course) void handleAddToPlan(course)
        }}
        rating={
          detailCourse
            ? ratingMap.get(
                ratingResolveKey(detailCourse.course_code, detailCourse.seq_code),
              )
            : undefined
        }
      />

      {/* ── 教师评价抽屉（课程卡教师名入口） ── */}
      <RatingDrawer
        key={ratingTarget ? `${ratingTarget.kind}|${ratingTarget.key}` : 'closed'}
        target={ratingTarget}
        enabled={ratingsEnabled}
        onClose={() => setRatingTarget(null)}
        onNavigate={next => setRatingTarget(next)}
      />

      {/* ── 浮动底栏：已选课程数 + 一键选课 + 一键抢课 ── */}
      {selectedKeys.size > 0 && (
        <div className="selection-bar">
          <span className="selection-count">已选 <strong>{selectedKeys.size}</strong> 门课程</span>
          <button type="button" className="btn ghost sm" onClick={() => setSelectedKeys(new Set())}>
            取消选择
          </button>
          <button
            type="button"
            className="btn primary"
            onClick={handleBatchSelect}
            disabled={batchSelecting || selectedKeys.size === 0}
          >
            {batchSelecting ? <><span className="spinner" /> 提交中…</> : '一键选课'}
          </button>
          <button
            type="button"
            className="btn warn"
            onClick={handleOpenGrabDialog}
            disabled={batchSelecting || selectedKeys.size === 0}
            title="在指定时间按指定频率自动重试选课"
          >
            ⏰ 一键抢课
          </button>
          {activeGrabTasks.length > 0 && (
            <button
              type="button"
              className="btn outline sm"
              onClick={handleAddToGrab}
              disabled={addingToGrab || selectedKeys.size === 0}
              title={`追加到 ${activeGrabTasks[0].task_id}`}
            >
              {addingToGrab ? '追加中…' : '📋 追加到抢课'}
            </button>
          )}
        </div>
      )}

      {/* ── 课程位置筛选弹窗 ── */}
      <SlotPicker
        open={slotPickerOpen}
        slots={filter.slots}
        schedule={scheduleData}
        onApply={(slots) => handleFilterChange({ ...filter, slots })}
        onClose={() => setSlotPickerOpen(false)}
      />

      {/* ── 选课确认弹窗 ── */}
      {selecting && (
        <>
          <div className="modal-scrim open" onClick={closeSelectDialog} aria-hidden="true" />
          <div className="modal open" role="dialog" aria-modal="true" aria-label="确认选课">
            <div className="modal-head">
              <div>
                <p className="overline">确认选课</p>
                <h2>{selecting.replace('_', ' · ')}</h2>
              </div>
              <button type="button" className="icon-btn" onClick={closeSelectDialog} aria-label="关闭">✕</button>
            </div>
            <div className="modal-body">
              <p className="dialog-note">
                {captchaRequired ? '该课程需要验证码，请输入后重试。' : '点击确认提交选课，结果以教务系统返回为准。'}
              </p>

              {selectError && <div className="form-feedback error">❌ {selectError}</div>}
              {selectingLoading && <div className="form-feedback">⏳ 正在提交选课请求…</div>}

              {captchaRequired && (
                <div className="captcha-block">
                  {captchaLoading && <p className="dialog-note">加载验证码…</p>}
                  {captchaUrl && (
                    <div className="captcha-row">
                      <img
                        className="captcha-img"
                        src={captchaUrl}
                        alt="验证码"
                        title="点击刷新验证码"
                        onClick={refreshCaptcha}
                      />
                      <input
                        className="input captcha-input"
                        value={inputCode}
                        onChange={(e) => setInputCode(e.target.value)}
                        placeholder="输入验证码"
                        disabled={selectingLoading}
                        onKeyDown={(e) => e.key === 'Enter' && handleConfirmSelect()}
                      />
                    </div>
                  )}
                </div>
              )}
            </div>
            <div className="modal-foot">
              <button type="button" className="btn outline" onClick={closeSelectDialog} disabled={selectingLoading}>
                取消
              </button>
              <button type="button" className="btn primary" onClick={handleConfirmSelect} disabled={selectingLoading}>
                {selectingLoading ? '提交中…' : '确认选课'}
              </button>
            </div>
          </div>
        </>
      )}

      {/* ── 批量选课结果弹窗 ── */}
      {batchResults !== null && (
        <>
          <div className="modal-scrim open" aria-hidden="true" />
          <div className="modal open" role="dialog" aria-modal="true" aria-label="批量选课结果">
            <div className="modal-head">
              <div>
                <p className="overline">批量选课</p>
                <h2>选课结果</h2>
              </div>
              <button
                type="button"
                className="icon-btn"
                aria-label="关闭"
                onClick={() => { setBatchResults(null); setBatchStatusMessage(null) }}
              >✕</button>
            </div>
            <div className="modal-body">
              {batchStatusMessage && (
                <div className={`banner${batchStatusMessage.includes('✅') ? ' success' : batchStatusMessage.includes('❌') ? ' error' : ' warning'}`}>
                  <span>{batchStatusMessage}</span>
                </div>
              )}
              <ul className="result-list">
                {batchResults.map((result, index) => (
                  <li
                    key={`${result.course_code}-${result.seq_code}-${index}`}
                    className={`result-row${result.success ? ' success' : result.need_captcha ? ' warn' : ' error'}`}
                  >
                    <span className="result-code">
                      <strong>{result.course_code}</strong>
                      <span className="muted">_{result.seq_code}</span>
                    </span>
                    <span className="result-msg">
                      {result.success ? '✅ 成功' : result.need_captcha ? `🔒 ${result.message}` : `❌ ${result.message.slice(0, 40)}`}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
            <div className="modal-foot">
              <button
                type="button"
                className="btn primary"
                onClick={() => { setBatchResults(null); setBatchStatusMessage(null) }}
              >
                关闭
              </button>
            </div>
          </div>
        </>
      )}

      {/* ── 批量选课验证码弹窗 ── */}
      {batchCaptchaOpen && (
        <>
          <div className="modal-scrim open" aria-hidden="true" />
          <div className="modal open" role="dialog" aria-modal="true" aria-label="批量选课验证码">
            <div className="modal-head">
              <div>
                <p className="overline">批量选课</p>
                <h2>需要验证码</h2>
              </div>
              <button
                type="button"
                className="icon-btn"
                aria-label="关闭"
                onClick={() => { setBatchCaptchaOpen(false); setBatchCaptchaUrl(null); setBatchCaptchaPendingCourses([]) }}
              >✕</button>
            </div>
            <div className="modal-body">
              <p className="dialog-note">以下 {batchCaptchaPendingCourses.length} 门课程需要验证码，输入后重试。</p>
              <ul className="captcha-pending-list">
                {batchCaptchaPendingCourses.map((course, index) => (
                  <li key={`${course.course_code}-${course.seq_code}-${index}`} className="captcha-pending">
                    🔒 {course.course_code}_{course.seq_code}
                  </li>
                ))}
              </ul>

              {batchCaptchaUrl ? (
                <div className="captcha-row">
                  <img className="captcha-img" src={batchCaptchaUrl} alt="验证码" />
                  <input
                    className="input captcha-input"
                    value={batchCaptchaCode}
                    onChange={(e) => setBatchCaptchaCode(e.target.value)}
                    placeholder="输入验证码"
                    disabled={batchCaptchaSubmitting}
                    onKeyDown={(e) => e.key === 'Enter' && handleBatchCaptchaSubmit()}
                    autoFocus
                    maxLength={6}
                  />
                </div>
              ) : (
                <p className="dialog-note">正在加载验证码…</p>
              )}

              {batchCaptchaError && <div className="form-feedback error">❌ {batchCaptchaError}</div>}
            </div>
            <div className="modal-foot">
              <button
                type="button"
                className="btn outline"
                onClick={() => { setBatchCaptchaOpen(false); setBatchCaptchaUrl(null); setBatchCaptchaPendingCourses([]) }}
                disabled={batchCaptchaSubmitting}
              >
                取消
              </button>
              <button
                type="button"
                className="btn primary"
                onClick={handleBatchCaptchaSubmit}
                disabled={batchCaptchaSubmitting || !batchCaptchaCode.trim()}
              >
                {batchCaptchaSubmitting ? '提交中…' : '提交验证码'}
              </button>
            </div>
          </div>
        </>
      )}

      {/* ── 抢课配置弹窗 ── */}
      {grabDialogOpen && (
        <>
          <div className="modal-scrim open" aria-hidden="true" />
          <div className="modal open" role="dialog" aria-modal="true" aria-label="一键抢课">
            <div className="modal-head">
              <div>
                <p className="overline">一键抢课</p>
                <h2>抢课设置</h2>
                <p className="dialog-note">共 {selectedKeys.size} 门课程 · 在指定时间自动开始抢课</p>
              </div>
              <button type="button" className="icon-btn" aria-label="关闭" onClick={() => setGrabDialogOpen(false)}>✕</button>
            </div>
            <div className="modal-body">
              <div className="form-stack">
                <label className="field">
                  <span>开始时间</span>
                  <input
                    className="input"
                    type="datetime-local"
                    value={grabStartTime}
                    onChange={(e) => setGrabStartTime(e.target.value)}
                  />
                </label>
                <p className="form-hint">当前时间：{new Date().toLocaleTimeString()} · 现在 +10 秒为默认。</p>

                <label className="field">
                  <span>最大频率</span>
                  <div className="range-row">
                    <input
                      type="range"
                      min={0.1}
                      max={5}
                      step={0.1}
                      value={grabFrequency}
                      onChange={(e) => setGrabFrequency(Number(e.target.value))}
                    />
                    <strong>{grabFrequency.toFixed(1)} 次/秒</strong>
                  </div>
                </label>
                <p className="form-hint">每 {(1 / grabFrequency).toFixed(1)} 秒重试一次 · 仅在失败后等待，成功不占用。</p>
              </div>

              {grabStartError && <div className="form-feedback error">❌ {grabStartError}</div>}
            </div>
            <div className="modal-foot">
              <button type="button" className="btn outline" onClick={() => setGrabDialogOpen(false)} disabled={grabStarting}>
                取消
              </button>
              <button
                type="button"
                className="btn warn"
                onClick={handleStartGrab}
                disabled={grabStarting || selectedKeys.size === 0}
              >
                {grabStarting ? '启动中…' : '🚀 开始抢课'}
              </button>
            </div>
          </div>
        </>
      )}

      {/* ── 抢课状态弹窗 ── */}
      {grabTaskId !== null && grabStatusData !== null && (
        <>
          <div className="modal-scrim open" aria-hidden="true" />
          <div className="modal open" role="dialog" aria-modal="true" aria-label="抢课进度">
            <div className="modal-head">
              <div>
                <p className="overline">抢课进度</p>
                <h2>任务 {grabTaskId}</h2>
                <div className="tag-row">
                  {grabStatusData.status === 'waiting' && <span className="tag warning">等待开始</span>}
                  {grabStatusData.status === 'running' && <span className="tag blue">运行中</span>}
                  {grabStatusData.status === 'completed' && <span className="tag success">已完成</span>}
                  {grabStatusData.status === 'stopped' && <span className="tag danger">已停止</span>}
                  {grabStatusData.status === 'captcha' && <span className="tag warning">待验证码</span>}
                </div>
              </div>
              <button type="button" className="icon-btn" aria-label="关闭" onClick={handleCloseGrabStatus}>✕</button>
            </div>
            <div className="modal-body">
              <div className="stat-row">
                <StatBadge label="总课程" value={grabStatusData.total} />
                <StatBadge label="✅ 成功" value={grabStatusData.success} tone="success" />
                <StatBadge label="❌ 失败" value={grabStatusData.failed} tone="danger" />
                <StatBadge label="🔒 阻塞" value={grabStatusData.blocked} tone="warn" />
                <StatBadge label="⏳ 等待" value={grabStatusData.pending} tone="info" />
              </div>

              {grabStatusData.status === 'waiting' && (
                <div className="banner warning">{formatCountdown(grabStartTime)} 开始抢课</div>
              )}

              {grabStatusData.status === 'captcha' && grabStatusData.captcha_image && (
                <div className="captcha-panel">
                  <p className="captcha-panel-title">
                    🔒 抢课需要验证码
                    <span>（关闭弹窗将自动停止抢课）</span>
                  </p>
                  <div className="captcha-row">
                    <img
                      className="captcha-img"
                      src={grabStatusData.captcha_image}
                      alt="验证码"
                      title="关闭弹窗后重新开始可获取新验证码"
                    />
                    <input
                      className="input captcha-input"
                      value={grabCaptchaCode}
                      onChange={(e) => setGrabCaptchaCode(e.target.value)}
                      placeholder="输入验证码"
                      disabled={grabCaptchaSubmitting}
                      onKeyDown={(e) => e.key === 'Enter' && handleGrabCaptchaSubmit()}
                      autoFocus
                    />
                    <button
                      type="button"
                      className="btn warn sm"
                      onClick={handleGrabCaptchaSubmit}
                      disabled={grabCaptchaSubmitting || !grabCaptchaCode.trim()}
                    >
                      {grabCaptchaSubmitting ? '提交中…' : '提交验证码'}
                    </button>
                  </div>
                  <p className="form-hint">验证码错误时会自动刷新新图片，请重新输入。</p>
                </div>
              )}

              <ul className="result-list">
                {grabStatusData.courses.map((course, index) => (
                  <li
                    key={`${course.course_code}-${course.seq_code}-${index}`}
                    className={`result-row${course.status === 'success' ? ' success' : course.status === 'failed' ? ' error' : course.status === 'blocked' ? ' warn' : ''}`}
                  >
                    <div className="result-code">
                      <span>
                        {course.status === 'pending' && '⏳'}
                        {course.status === 'success' && '✅'}
                        {course.status === 'failed' && '❌'}
                        {course.status === 'blocked' && '🔒'}
                      </span>
                      <strong>{course.course_code}</strong>
                      <span className="muted">_{course.seq_code}</span>
                      {course.attempts > 1 && <span className="muted">（×{course.attempts}）</span>}
                    </div>
                    <span className="result-msg">
                      {course.status === 'pending' && '等待中'}
                      {course.status === 'success' && '成功'}
                      {course.status === 'failed' && (course.message || '失败')}
                      {course.status === 'blocked' && '需验证码'}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
            <div className="modal-foot">
              {(grabStatusData.status === 'running' || grabStatusData.status === 'waiting' || grabStatusData.status === 'captcha') && (
                <button type="button" className="btn ghost danger" onClick={handleStopGrab}>⏹ 停止抢课</button>
              )}
              <button type="button" className="btn primary" onClick={handleCloseGrabStatus}>关闭</button>
            </div>
          </div>
        </>
      )}
    </div>
  )
}

/** 统计徽章组件 */
function StatBadge({
  label,
  value,
  tone = 'default',
}: {
  label: string
  value: number
  tone?: 'default' | 'success' | 'danger' | 'warn' | 'info'
}) {
  return (
    <div className={`stat-badge ${tone}`}>
      <span>{label}</span>
      <strong>{value}</strong>
    </div>
  )
}

function SkeletonCard() {
  return (
    <div className="skeleton-card">
      <div className="skeleton-line" style={{ width: '60%' }} />
      <div className="skeleton-line" style={{ width: '40%' }} />
      <div className="skeleton-line" style={{ width: '80%' }} />
      <div className="skeleton-line" style={{ width: '50%' }} />
    </div>
  )
}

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
import { fetchCourses, refreshEnrollments, fetchMajors, ApiError, type CourseInfo, type SingleSelectResult } from '../api/client'
import { setFullCache, clearFullCache, clearPageCache, CACHE_TTL } from '../utils/courseCache'
import { usePlans, useAddPlanItem } from '../hooks/usePlans'
import CourseCard from '../components/CourseCard'
import FilterBar, { type FilterValues } from '../components/FilterBar'
import { submitSelectCourse, fetchSelectCaptcha, batchSelectCourses, startGrab, getGrabStatus, stopGrab, submitGrabCaptcha, listGrabTasks, addGrabCourses, type GrabStatusData } from '../api/client'
import type { ScheduleCourse } from '../api/client'

// ── 工具函数 ──────────────────────────────────────────────────

/** 检查课程是否与已有课表存在时间段重叠冲突 */
function hasTimeConflict(course: CourseInfo, schedule: ScheduleCourse[]): boolean {
  return schedule.some(sc =>
    course.time_slots.some(ts1 =>
      sc.time_slots.some(ts2 => {
        if (ts1.weekday !== ts2.weekday) return false
        const ts1End = ts1.start_period + ts1.duration
        const ts2End = ts2.start_period + ts2.duration
        return !(ts1End <= ts2.start_period || ts2End <= ts1.start_period)
      }),
    ),
  )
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

/** 计算选中概率 */
function calcProbability(c: CourseInfo): number {
  if (c.capacity <= 0) return 0
  if (c.selection_mode?.includes('直选')) return c.remaining > 0 ? 1 : 0
  const ratio = c.remaining / c.capacity
  return Math.max(0, Math.min(1, ratio))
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
  })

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
      return fetchCourses({ mode: filter.mode, page: fullPage, page_size: 50, skip_enrollments: true, my_major: filter.myMajor || undefined })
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
      return {
        items: fullState.courses.length > 0 ? fullState.courses : [],
        total: fullState.total || 0,
      }
    }

    // 优先级 4：旧 API 流程（有筛选时走后端分页）
    if (hasFilter) {
      return {
        items: coursesRes?.data?.items || [],
        total: coursesRes?.data?.total || 0,
      }
    }

    // 优先级 5：逐页拉取中的部分结果（仅限无缓存 + 未完成时）
    if (fullState.courses.length > 0) {
      const schedule = scheduleData
      let list = [...fullState.courses]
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

  const scheduleIds = new Set(
    (scheduleRes?.data || []).map(c => c.course_code),
  )

  // ── 全选状态（计算属性） ──
  const selectableCourses = showingCourses.filter(c => {
    const isFull = c.remaining <= 0
    const isConflict = scheduleIds.has(c.course_code)
    return !isFull && !isConflict
  })
  const allSelected = selectableCourses.length > 0 &&
    selectableCourses.every(c => selectedKeys.has(`${c.course_code}_${c.seq_code}`))

  // ── 刷新选课人数 ──
  const handleRefreshEnrollments = useCallback(async () => {
    if (showingCourses.length === 0 || refreshingEnroll) return

    setRefreshingEnroll(true)
    try {
      const res = await refreshEnrollments(
        showingCourses.map(c => ({ course_code: c.course_code, seq_code: c.seq_code })),
      )
      if (res.success && res.data?.updates) {
        const updateMap = new Map<string, number>()
        for (const u of res.data.updates) {
          updateMap.set(`${u.course_code}_${u.seq_code}`, u.enrolled)
        }

        // 更新 fullState 中的 enrolled
        setFullState(prev => {
          const updated = prev.courses.map(c => {
            const key = `${c.course_code}_${c.seq_code}`
            const newEnrolled = updateMap.get(key)
            if (newEnrolled !== undefined) {
              return { ...c, enrolled: newEnrolled }
            }
            return c
          })
          return { ...prev, courses: updated }
        })

        // 如果有全量缓存，更新缓存中的数据
        if (hasCacheData || cacheSource === 'full' || fullPhase === 'done') {
          const updatedCourses = fullState.courses.map(c => {
            const key = `${c.course_code}_${c.seq_code}`
            const newEnrolled = updateMap.get(key)
            if (newEnrolled !== undefined) {
              return { ...c, enrolled: newEnrolled }
            }
            return c
          })
          setFullCache(filter.mode, updatedCourses)
        }

        setLastRefreshTime(new Date().toLocaleTimeString())
      }
    } catch (e) {
      console.error('刷新选课人数失败:', e)
    } finally {
      setRefreshingEnroll(false)
    }
  }, [showingCourses, refreshingEnroll, cacheSource, fullPhase, fullState.courses, filter.mode])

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
        const isConflict = scheduleIds.has(c.course_code)
        if (!isFull && !isConflict) {
          keys.add(`${c.course_code}_${c.seq_code}`)
        }
      }
      setSelectedKeys(keys)
    }
  }, [allSelected, showingCourses, scheduleIds])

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

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      {/* ── 标题栏 ── */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
          <h2 style={{ margin: 0, fontSize: 22 }}>可选课程</h2>
          <span style={{ fontSize: 13, color: '#888' }}>
            {hasCacheData || hasFullCache || fullPhase === 'done'
              ? `共 ${(hasCacheData ? cachedCourses : fullState.courses).length} 门课程${displayResult.total !== (hasCacheData ? cachedCourses : fullState.courses).length ? `（筛选后 ${displayResult.total} 门）` : ''}`
              : `共 ${showingTotal} 门课程`
            }
          </span>
          {/* 全选复选框 — 仅当有课程时显示 */}
          {showingCourses.length > 0 && (
            <label style={{
              display: 'flex', alignItems: 'center', gap: 4,
              fontSize: 13, cursor: 'pointer', userSelect: 'none',
              color: '#555', marginLeft: 8,
            }}>
              <input
                type="checkbox"
                checked={allSelected}
                onChange={handleSelectAll}
                style={{ width: 16, height: 16, cursor: 'pointer', accentColor: '#1a73e8' }}
              />
              <span>全选</span>
            </label>
          )}
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          {/* 全量获取进度 */}
          {!hasCacheData && !hasFullCache && fullPhase === 'running' && (
            <span style={{ fontSize: 12, color: '#1976d2', background: '#e3f2fd', padding: '2px 8px', borderRadius: 4 }}>
              同步中 {fullState.courses.length}{fullState.total > 0 ? `/${fullState.total}` : ''}
            </span>
          )}
          {/* 缓存状态标签 */}
          {(hasCacheData || hasFullCache) && (
            <>
              <span className="cache-badge" style={{
                fontSize: 12, color: '#2e7d32', background: '#e8f5e9',
                padding: '2px 8px', borderRadius: 4,
              }}>
                📦 缓存 • {cacheTimestamp ? formatTTL(cacheTimestamp) + '有效' : ''}
              </span>
              {cacheTimestamp > 0 && (
                <span style={{ fontSize: 11, color: '#999' }}>
                  ({formatTime(cacheTimestamp)})
                </span>
              )}
            </>
          )}
          {cacheSource === 'page' && (
            <span style={{ fontSize: 12, color: '#f57c00', background: '#fff3e0', padding: '2px 8px', borderRadius: 4 }}>
              页面缓存
            </span>
          )}
        </div>
      </div>

      {/* ── 操作栏：自动同步开关 / 刷新 / 刷新人数 ── */}
      <div style={{
        display: 'flex',
        justifyContent: 'space-between',
        alignItems: 'center',
        padding: '8px 12px',
        background: '#fafafa',
        borderRadius: 8,
        border: '1px solid #eee',
      }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
          {/* 自动同步开关 */}
          <label style={{
            display: 'flex', alignItems: 'center', gap: 6,
            fontSize: 13, cursor: 'pointer', userSelect: 'none',
          }}>
            <div
              onClick={() => setAutoFetch(!autoFetch)}
              style={{
                width: 36, height: 20, borderRadius: 10,
                background: autoFetch ? '#1a73e8' : '#ccc',
                position: 'relative', cursor: 'pointer',
                transition: 'background 0.2s',
              }}
            >
              <div style={{
                width: 16, height: 16, borderRadius: 8,
                background: '#fff', position: 'absolute',
                top: 2, left: autoFetch ? 18 : 2,
                transition: 'left 0.2s',
                boxShadow: '0 1px 2px rgba(0,0,0,0.2)',
              }} />
            </div>
            <span>自动同步{autoFetch ? '（后台拉取全量）' : ''}</span>
          </label>
          {!autoFetch && (
            <span style={{ fontSize: 11, color: '#e65100' }}>
              已暂停全量获取，仅显示当前页面数据
            </span>
          )}
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          {/* 缓存信息 */}
          {cacheTimestamp > 0 && (
            <span style={{ fontSize: 11, color: '#999' }}>
              缓存于 {formatTime(cacheTimestamp)}
            </span>
          )}

          {/* 刷新人数 */}
          <button
            onClick={handleRefreshEnrollments}
            disabled={refreshingEnroll || showingCourses.length === 0}
            title="仅更新选课人数，不更新课程内容"
            style={{
              padding: '6px 14px',
              border: '1px solid #ddd',
              borderRadius: 4,
              background: refreshingEnroll ? '#f0f0f0' : '#fff',
              color: refreshingEnroll ? '#aaa' : '#555',
              cursor: refreshingEnroll ? 'default' : 'pointer',
              fontSize: 13, whiteSpace: 'nowrap',
            }}
          >
            {refreshingEnroll ? '⏳ 刷新中...' : lastRefreshTime ? `🔄 人数（上次: ${lastRefreshTime}）` : '🔄 刷新人数'}
          </button>

          {/* 刷新 */}
          <button
            onClick={handleFullRefresh}
            title="清除本地缓存，重新从教务系统获取全部课程"
            style={{
              padding: '6px 14px',
              border: '1px solid #ddd',
              borderRadius: 4,
              background: '#fff',
              color: '#555',
              cursor: 'pointer',
              fontSize: 13, whiteSpace: 'nowrap',
            }}
          >
            🔄 刷新课程
          </button>
        </div>
      </div>

      <FilterBar
        onFilterChange={handleFilterChange}
        departments={filterOptions?.departments}
        categories={filterOptions?.categories}
        categories2={filterOptions?.categories2}
        majors={majors}
      />

      {/* 加入模拟课表的目标计划 */}
      <div style={{
        display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap',
        padding: '8px 12px', background: '#faf5ff', border: '1px solid #e1bee7',
        borderRadius: 8, fontSize: 13,
      }}>
        <span style={{ color: '#6a1b9a', fontWeight: 600 }}>模拟课表</span>
        {plans.length > 0 ? (
          <select
            value={targetPlanId}
            onChange={e => { setTargetPlanId(e.target.value); setPlanNotice(null) }}
            style={{ padding: '4px 8px', borderRadius: 4, border: '1px solid #ce93d8' }}
          >
            {plans.map(plan => (
              <option key={plan.id} value={plan.id}>
                {plan.name}（{plan.item_count} 门）
              </option>
            ))}
          </select>
        ) : (
          <span style={{ color: '#888' }}>暂无计划，请先到「模拟课表」页创建</span>
        )}
        <span style={{ color: '#888' }}>在课程卡点「＋模拟课表」加入；满员/限制课程会先提示，可强制加入。</span>
        {planNotice && (
          <span style={{ color: planNotice.startsWith('❌') ? '#c62828' : '#2e7d32' }}>
            {planNotice}
          </span>
        )}
      </div>

      {/* 选课成功提示 */}
      {selectSuccess && (
        <div style={{
          background: '#e8f5e9', color: '#2e7d32',
          padding: '10px 16px', borderRadius: 8, fontSize: 14,
          display: 'flex', justifyContent: 'space-between', alignItems: 'center',
        }}>
          <span>✅ {selectSuccess}</span>
          <button onClick={() => setSelectSuccess(null)} style={{ border: 'none', background: 'none', cursor: 'pointer', color: '#2e7d32', fontSize: 16 }}>✕</button>
        </div>
      )}

      {/* 选课弹窗 */}
      {selecting && (
        <div style={{
          position: 'fixed', top: 0, left: 0, right: 0, bottom: 0,
          background: 'rgba(0,0,0,0.4)', display: 'flex',
          alignItems: 'center', justifyContent: 'center', zIndex: 100,
        }}>
          <div style={{
            background: '#fff', borderRadius: 12, padding: 24,
            minWidth: 360, maxWidth: 420, boxShadow: '0 4px 24px rgba(0,0,0,0.15)',
          }}>
            <h3 style={{ margin: '0 0 16px 0' }}>确认选课</h3>
            <p style={{ fontSize: 14, color: '#444', marginBottom: 16 }}>
              确认要选课程 <strong>{selecting}</strong> ？
            </p>
            <p style={{ fontSize: 12, color: '#888', marginBottom: 16 }}>
              {captchaRequired ? '请输入验证码后重试' : '点击确认提交选课'}
            </p>

            {selectError && (
              <div style={{
                color: '#c62828', fontSize: 13, marginBottom: 12,
                background: '#ffebee', padding: '8px 12px', borderRadius: 4,
              }}>
                ❌ {selectError}
              </div>
            )}

            {selectingLoading && (
              <div style={{
                fontSize: 13, color: '#1976d2', marginBottom: 12,
                background: '#e3f2fd', padding: '8px 12px', borderRadius: 4,
              }}>
                ⏳ 正在提交选课请求...
              </div>
            )}

            {/* 需要验证码时才展示 */}
            {captchaRequired && (
              <div style={{ marginBottom: 16 }}>
                {captchaLoading && (
                  <div style={{ fontSize: 12, color: '#888', marginBottom: 8 }}>
                    加载验证码...
                  </div>
                )}
                {captchaUrl && (
                  <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                    <img
                      src={captchaUrl}
                      alt="验证码"
                      style={{
                        height: 36, borderRadius: 4, border: '1px solid #ddd',
                        cursor: 'pointer',
                      }}
                      onClick={() => {
                        setCaptchaLoading(true)
                        fetchSelectCaptcha().then(res => {
                          if (res.success && res.data?.captcha) setCaptchaUrl(res.data.captcha)
                        }).catch(() => {}).finally(() => setCaptchaLoading(false))
                      }}
                      title="点击刷新验证码"
                    />
                    <input
                      value={inputCode}
                      onChange={e => setInputCode(e.target.value)}
                      placeholder="输入验证码"
                      disabled={selectingLoading}
                      style={{
                        flex: 1, padding: '8px 10px', border: '1px solid #ddd',
                        borderRadius: 4, fontSize: 14, outline: 'none',
                        ...(selectingLoading ? { background: '#f5f5f5', color: '#aaa' } : {}),
                      }}
                      onKeyDown={e => e.key === 'Enter' && handleConfirmSelect()}
                    />
                  </div>
                )}
              </div>
            )}

            <div style={{ display: 'flex', gap: 10, justifyContent: 'flex-end' }}>
              <button
                onClick={() => { setSelecting(null); setSelectError(null) }}
                disabled={selectingLoading}
                style={{
                  padding: '8px 20px', border: '1px solid #ddd',
                  borderRadius: 4, background: selectingLoading ? '#f5f5f5' : '#fff',
                  cursor: selectingLoading ? 'default' : 'pointer',
                  fontSize: 14, color: selectingLoading ? '#aaa' : '#333',
                }}
              >
                取消
              </button>
              <button
                onClick={handleConfirmSelect}
                disabled={selectingLoading}
                style={{
                  padding: '8px 20px', border: 'none',
                  borderRadius: 4, background: selectingLoading ? '#90caf9' : '#1a73e8',
                  color: '#fff', cursor: selectingLoading ? 'default' : 'pointer',
                  fontSize: 14, fontWeight: 600,
                }}
              >
                {selectingLoading ? '提交中...' : '确认选课'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 排序和概率筛选行 */}
      <div style={{
        display: 'flex', justifyContent: 'space-between', alignItems: 'center',
        gap: 12, flexWrap: 'wrap',
      }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <label style={{ fontSize: 13, color: '#555', whiteSpace: 'nowrap' }}>排序:</label>
          <select
            value={sortBy}
            onChange={(e) => { setSortBy(e.target.value); setPage(1) }}
            style={{
              padding: '6px 10px', border: '1px solid #ddd', borderRadius: 4,
              fontSize: 13, background: '#fff',
            }}
          >
            <option value="default">默认排序</option>
            <option value="probability_desc">选中概率 ↓（高→低）</option>
            <option value="probability_asc">选中概率 ↑（低→高）</option>
          </select>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flex: 1, maxWidth: 360 }}>
          <span style={{ fontSize: 13, color: '#555', whiteSpace: 'nowrap' }}>
            概率: {probMin}% ~ {probMax}%
          </span>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, flex: 1 }}>
            <input
              type="range"
              min={0}
              max={100}
              step={5}
              value={probMin}
              onChange={(e) => {
                const v = Math.min(Number(e.target.value), probMax - 5)
                setProbMin(v)
                setPage(1)
              }}
              style={{ flex: 1, height: 4, accentColor: '#1a73e8' }}
            />
            <input
              type="range"
              min={0}
              max={100}
              step={5}
              value={probMax}
              onChange={(e) => {
                const v = Math.max(Number(e.target.value), probMin + 5)
                setProbMax(v)
                setPage(1)
              }}
              style={{ flex: 1, height: 4, accentColor: '#1a73e8' }}
            />
          </div>
          {(probMin > 0 || probMax < 100) && (
            <button
              onClick={() => { setProbMin(0); setProbMax(100); setPage(1) }}
              style={{
                border: 'none', background: '#f0f0f0', borderRadius: 4,
                padding: '4px 8px', fontSize: 11, cursor: 'pointer', color: '#666',
              }}
            >
              清除
            </button>
          )}
        </div>
      </div>

      {/* 加载骨架屏 */}
      {loading && (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(320px, 1fr))', gap: 12 }}>
          {[1, 2, 3, 4, 5, 6].map(i => (
            <SkeletonCard key={i} />
          ))}
        </div>
      )}

      {/* 错误 */}
      {error && (
        <div style={{ textAlign: 'center', padding: 48, color: '#c62828' }}>
          课程数据加载失败，请稍后重试
        </div>
      )}

      {/* 空状态 */}
      {!loading && !error && showingCourses.length === 0 && (
        <div style={{ textAlign: 'center', padding: 48, color: '#888' }}>
          {!hasCacheData && fullPhase === 'running' && fullState.courses.length === 0
            ? '正在加载课程数据...'
            : '暂无符合条件的课程'}
        </div>
      )}

      {/* 课程卡片 */}
      {!loading && showingCourses.length > 0 && (
        <>
          <div style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fill, minmax(340px, 1fr))',
            gap: 12,
          }}>
            {showingCourses.map(course => {
              const courseKey = `${course.course_code}_${course.seq_code}`
              return (
                <CourseCard
                  key={courseKey}
                  course={course}
                  isConflict={scheduleIds.has(course.course_code)}
                  onSelect={() => handleSelectCourse(course)}
                  schedule={scheduleRes?.data}
                  keyword={filter.keyword}
                  checked={selectedKeys.has(courseKey)}
                  onToggle={() => toggleSelected(course)}
                  onAddToPlan={() => handleAddToPlan(course)}
                />
              )
            })}
          </div>

          {/* 分页 */}
          {showingTotalPages > 1 && (
            <div style={{
              display: 'flex', justifyContent: 'center', alignItems: 'center',
              gap: 16, padding: '12px 0',
            }}>
              <button
                onClick={() => setPage(p => Math.max(1, p - 1))}
                disabled={page <= 1}
                style={{
                  padding: '6px 16px', border: '1px solid #ddd', borderRadius: 4,
                  background: page <= 1 ? '#f0f0f0' : '#fff',
                  color: page <= 1 ? '#aaa' : '#333',
                  cursor: page <= 1 ? 'default' : 'pointer', fontSize: 14,
                }}
              >
                上一页
              </button>
              <span style={{ fontSize: 14, color: '#555' }}>
                第 {page} / {showingTotalPages} 页
              </span>
              <button
                onClick={() => setPage(p => Math.min(showingTotalPages, p + 1))}
                disabled={page >= showingTotalPages}
                style={{
                  padding: '6px 16px', border: '1px solid #ddd', borderRadius: 4,
                  background: page >= showingTotalPages ? '#f0f0f0' : '#fff',
                  color: page >= showingTotalPages ? '#aaa' : '#333',
                  cursor: page >= showingTotalPages ? 'default' : 'pointer', fontSize: 14,
                }}
              >
                下一页
              </button>
            </div>
          )}
        </>
      )}

      {/* ── 浮动底栏：已选课程数 + 一键选课 + 一键抢课 ── */}
      {selectedKeys.size > 0 && (
        <div style={{
          position: 'fixed',
          bottom: 0,
          left: 0,
          right: 0,
          padding: '12px 24px',
          background: '#fff',
          borderTop: '1px solid #e0e0e0',
          boxShadow: '0 -2px 12px rgba(0,0,0,0.1)',
          display: 'flex',
          justifyContent: 'center',
          alignItems: 'center',
          zIndex: 200,
          gap: 16,
        }}>
          <span style={{ fontSize: 14, color: '#444' }}>
            已选 <strong style={{ color: '#1a73e8', fontSize: 16 }}>{selectedKeys.size}</strong> 门课程
          </span>
          <button
            onClick={() => { setSelectedKeys(new Set()) }}
            style={{
              padding: '6px 14px',
              border: '1px solid #ddd',
              borderRadius: 4,
              background: '#fff',
              cursor: 'pointer',
              fontSize: 13,
              color: '#666',
            }}
          >
            取消选择
          </button>
          <button
            onClick={handleBatchSelect}
            disabled={batchSelecting || selectedKeys.size === 0}
            style={{
              padding: '10px 28px',
              border: 'none',
              borderRadius: 6,
              background: batchSelecting ? '#90caf9' : '#1a73e8',
              color: '#fff',
              cursor: batchSelecting ? 'default' : 'pointer',
              fontSize: 15,
              fontWeight: 600,
              display: 'flex',
              alignItems: 'center',
              gap: 8,
            }}
          >
            {batchSelecting ? (
              <>
                <span style={{
                  display: 'inline-block', width: 16, height: 16,
                  border: '2px solid rgba(255,255,255,0.3)',
                  borderTopColor: '#fff', borderRadius: '50%',
                  animation: 'spin 0.8s linear infinite',
                }} />
                提交中...
              </>
            ) : (
              '一键选课'
            )}
          </button>

          {/* ── 一键抢课按钮 ── */}
          <button
            onClick={handleOpenGrabDialog}
            disabled={batchSelecting || selectedKeys.size === 0}
            title="在指定时间按指定频率自动重试选课"
            style={{
              padding: '10px 28px',
              border: 'none',
              borderRadius: 6,
              background: batchSelecting ? '#f5f5f5' : '#e65100',
              color: batchSelecting ? '#aaa' : '#fff',
              cursor: batchSelecting ? 'default' : 'pointer',
              fontSize: 15,
              fontWeight: 600,
              display: 'flex',
              alignItems: 'center',
              gap: 8,
            }}
          >
            ⏰ 一键抢课
          </button>

          {/* ── 追加到抢课（有活跃抢课任务时显示） ── */}
          {activeGrabTasks.length > 0 && (
            <button
              onClick={handleAddToGrab}
              disabled={addingToGrab || selectedKeys.size === 0}
              title={`追加到 ${activeGrabTasks[0].task_id}`}
              style={{
                padding: '8px 18px',
                border: '1px solid #ff9800',
                borderRadius: 6,
                background: addingToGrab ? '#fff3e0' : '#fff8e1',
                color: addingToGrab ? '#aaa' : '#e65100',
                cursor: addingToGrab || selectedKeys.size === 0 ? 'default' : 'pointer',
                fontSize: 13,
                fontWeight: 500,
                whiteSpace: 'nowrap',
              }}
            >
              {addingToGrab ? '追加中...' : '📋 追加到抢课'}
            </button>
          )}

        </div>
      )}

      {/* ── 批量选课结果弹窗 ── */}
      {batchResults !== null && (
        <div style={{
          position: 'fixed', top: 0, left: 0, right: 0, bottom: 0,
          background: 'rgba(0,0,0,0.4)', display: 'flex',
          alignItems: 'center', justifyContent: 'center', zIndex: 300,
        }}>
          <div style={{
            background: '#fff', borderRadius: 12, padding: 24,
            minWidth: 400, maxWidth: 520, maxHeight: '70vh',
            boxShadow: '0 4px 24px rgba(0,0,0,0.15)',
            display: 'flex', flexDirection: 'column',
          }}>
            <h3 style={{ margin: '0 0 8px 0' }}>批量选课结果</h3>
            {batchStatusMessage && (
              <div style={{
                fontSize: 14, color: '#444', marginBottom: 16,
                padding: '8px 12px', borderRadius: 4,
                background: batchStatusMessage.includes('✅') ? '#e8f5e9'
                  : batchStatusMessage.includes('❌') ? '#ffebee'
                    : '#fff3e0',
              }}>
                {batchStatusMessage}
              </div>
            )}

            {/* 结果列表 */}
            <div style={{
              flex: 1, overflowY: 'auto', marginBottom: 16,
              display: 'flex', flexDirection: 'column', gap: 6,
            }}>
              {batchResults.map((r, i) => (
                <div key={i} style={{
                  display: 'flex', justifyContent: 'space-between', alignItems: 'center',
                  padding: '6px 10px', borderRadius: 4, fontSize: 13,
                  background: r.success ? '#f1f8e9'
                    : r.need_captcha ? '#fff8e1'
                      : '#fce4ec',
                }}>
                  <span>
                    <span style={{ fontWeight: 600 }}>{r.course_code}</span>
                    <span style={{ color: '#888' }}>_{r.seq_code}</span>
                  </span>
                  <span style={{
                    color: r.success ? '#2e7d32'
                      : r.need_captcha ? '#f57c00'
                        : '#c62828',
                    fontWeight: 500,
                  }}>
                    {r.success ? '✅ 成功' : r.need_captcha ? `🔒 ${r.message}` : `❌ ${r.message.slice(0, 40)}`}
                  </span>
                </div>
              ))}
            </div>

            <div style={{ display: 'flex', gap: 10, justifyContent: 'flex-end' }}>
              <button
                onClick={() => {
                  setBatchResults(null)
                  setBatchStatusMessage(null)
                }}
                style={{
                  padding: '8px 20px', border: 'none', borderRadius: 4,
                  background: '#1a73e8', color: '#fff', cursor: 'pointer',
                  fontSize: 14, fontWeight: 600,
                }}
              >
                关闭
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ── 批量选课验证码弹窗 ── */}
      {batchCaptchaOpen && (
        <div style={{
          position: 'fixed', top: 0, left: 0, right: 0, bottom: 0,
          background: 'rgba(0,0,0,0.4)', display: 'flex',
          alignItems: 'center', justifyContent: 'center', zIndex: 350,
        }}>
          <div style={{
            background: '#fff', borderRadius: 12, padding: 24,
            minWidth: 380, maxWidth: 460,
            boxShadow: '0 4px 24px rgba(0,0,0,0.15)',
          }}>
            <h3 style={{ margin: '0 0 4px 0' }}>🔒 批量选课 — 需要验证码</h3>
            <p style={{ fontSize: 13, color: '#888', marginBottom: 16 }}>
              以下 {batchCaptchaPendingCourses.length} 门课程需要验证码，输入后重试
            </p>

            {/* 待验证码课程列表 */}
            <div style={{
              display: 'flex', flexDirection: 'column', gap: 4,
              marginBottom: 16, maxHeight: 120, overflowY: 'auto',
            }}>
              {batchCaptchaPendingCourses.map((c, i) => (
                <div key={i} style={{
                  padding: '4px 8px', fontSize: 12, borderRadius: 4,
                  background: '#fff3e0', color: '#e65100',
                }}>
                  🔒 {c.course_code}_{c.seq_code}
                </div>
              ))}
            </div>

            {/* 验证码图片 + 输入框 */}
            <div style={{ marginBottom: 16 }}>
              {batchCaptchaUrl ? (
                <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 12 }}>
                  <img
                    src={batchCaptchaUrl}
                    alt="验证码"
                    style={{
                      height: 36, borderRadius: 4, border: '1px solid #ddd',
                    }}
                  />
                  <span style={{ fontSize: 11, color: '#999' }}>
                    验证码错误时自动刷新
                  </span>
                </div>
              ) : (
                <div style={{ fontSize: 12, color: '#888', marginBottom: 12 }}>
                  正在加载验证码...
                </div>
              )}
              <input
                value={batchCaptchaCode}
                onChange={e => setBatchCaptchaCode(e.target.value)}
                placeholder="输入验证码"
                disabled={batchCaptchaSubmitting}
                style={{
                  width: '100%', padding: '10px 12px',
                  border: '1px solid #ddd', borderRadius: 4, fontSize: 16,
                  outline: 'none', boxSizing: 'border-box',
                  letterSpacing: 4, textTransform: 'uppercase',
                  ...(batchCaptchaSubmitting ? { background: '#f5f5f5', color: '#aaa' } : {}),
                }}
                onKeyDown={e => e.key === 'Enter' && handleBatchCaptchaSubmit()}
                autoFocus
                maxLength={6}
              />
            </div>

            {batchCaptchaError && (
              <div style={{
                color: '#c62828', fontSize: 13, marginBottom: 12,
                background: '#ffebee', padding: '8px 12px', borderRadius: 4,
              }}>
                ❌ {batchCaptchaError}
              </div>
            )}

            <div style={{ display: 'flex', gap: 10, justifyContent: 'flex-end' }}>
              <button
                onClick={() => { setBatchCaptchaOpen(false); setBatchCaptchaUrl(null); setBatchCaptchaPendingCourses([]) }}
                disabled={batchCaptchaSubmitting}
                style={{
                  padding: '8px 20px', border: '1px solid #ddd', borderRadius: 4,
                  background: batchCaptchaSubmitting ? '#f5f5f5' : '#fff',
                  cursor: batchCaptchaSubmitting ? 'default' : 'pointer', fontSize: 14,
                  color: batchCaptchaSubmitting ? '#aaa' : '#333',
                }}
              >
                取消
              </button>
              <button
                onClick={handleBatchCaptchaSubmit}
                disabled={batchCaptchaSubmitting || !batchCaptchaCode.trim()}
                style={{
                  padding: '8px 20px', border: 'none', borderRadius: 4,
                  background: batchCaptchaSubmitting ? '#90caf9' : '#1a73e8',
                  color: '#fff', cursor: batchCaptchaSubmitting ? 'default' : 'pointer',
                  fontSize: 14, fontWeight: 600,
                  display: 'flex', alignItems: 'center', gap: 6,
                }}
              >
                {batchCaptchaSubmitting ? (
                  <>
                    <span style={{
                      display: 'inline-block', width: 14, height: 14,
                      border: '2px solid rgba(255,255,255,0.3)',
                      borderTopColor: '#fff', borderRadius: '50%',
                      animation: 'spin 0.8s linear infinite',
                    }} />
                    提交中...
                  </>
                ) : (
                  '提交验证码'
                )}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ── 抢课配置弹窗 ── */}
      {grabDialogOpen && (
        <div style={{
          position: 'fixed', top: 0, left: 0, right: 0, bottom: 0,
          background: 'rgba(0,0,0,0.4)', display: 'flex',
          alignItems: 'center', justifyContent: 'center', zIndex: 400,
        }}>
          <div style={{
            background: '#fff', borderRadius: 12, padding: 24,
            minWidth: 380, maxWidth: 440,
            boxShadow: '0 4px 24px rgba(0,0,0,0.15)',
          }}>
            <h3 style={{ margin: '0 0 4px 0' }}>⏰ 一键抢课</h3>
            <p style={{ fontSize: 13, color: '#888', marginBottom: 20 }}>
              共 {selectedKeys.size} 门课程 · 在指定时间自动开始抢课
            </p>

            {/* 开始时间 */}
            <div style={{ marginBottom: 16 }}>
              <label style={{ fontSize: 14, color: '#444', display: 'block', marginBottom: 6, fontWeight: 500 }}>
                开始时间
              </label>
              <input
                type="datetime-local"
                value={grabStartTime}
                onChange={e => setGrabStartTime(e.target.value)}
                style={{
                  width: '100%', padding: '10px 12px',
                  border: '1px solid #ddd', borderRadius: 4, fontSize: 14,
                  outline: 'none', boxSizing: 'border-box',
                }}
              />
              <span style={{ fontSize: 12, color: '#999', marginTop: 4, display: 'block' }}>
                当前时间: {new Date().toLocaleTimeString()} · 现在 +10 秒为默认
              </span>
            </div>

            {/* 最大频率 */}
            <div style={{ marginBottom: 16 }}>
              <label style={{ fontSize: 14, color: '#444', display: 'block', marginBottom: 6, fontWeight: 500 }}>
                最大频率
              </label>
              <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                <input
                  type="range"
                  min={0.1}
                  max={5}
                  step={0.1}
                  value={grabFrequency}
                  onChange={e => setGrabFrequency(Number(e.target.value))}
                  style={{ flex: 1, height: 4, accentColor: '#e65100' }}
                />
                <span style={{
                  fontSize: 14, fontWeight: 600, color: '#e65100',
                  minWidth: 70, textAlign: 'right',
                }}>
                  {grabFrequency.toFixed(1)} 次/秒
                </span>
              </div>
              <span style={{ fontSize: 12, color: '#999', marginTop: 4, display: 'block' }}>
                每 {(1 / grabFrequency).toFixed(1)} 秒重试一次 · 仅在失败后等待，成功不占用
              </span>
            </div>

            {grabStartError && (
              <div style={{
                color: '#c62828', fontSize: 13, marginBottom: 12,
                background: '#ffebee', padding: '8px 12px', borderRadius: 4,
              }}>
                ❌ {grabStartError}
              </div>
            )}

            <div style={{ display: 'flex', gap: 10, justifyContent: 'flex-end' }}>
              <button
                onClick={() => setGrabDialogOpen(false)}
                disabled={grabStarting}
                style={{
                  padding: '8px 20px', border: '1px solid #ddd', borderRadius: 4,
                  background: grabStarting ? '#f5f5f5' : '#fff',
                  cursor: grabStarting ? 'default' : 'pointer', fontSize: 14,
                  color: grabStarting ? '#aaa' : '#333',
                }}
              >
                取消
              </button>
              <button
                onClick={handleStartGrab}
                disabled={grabStarting || selectedKeys.size === 0}
                style={{
                  padding: '8px 20px', border: 'none', borderRadius: 4,
                  background: grabStarting ? '#ffb74d' : '#e65100',
                  color: '#fff', cursor: grabStarting ? 'default' : 'pointer',
                  fontSize: 14, fontWeight: 600,
                  display: 'flex', alignItems: 'center', gap: 6,
                }}
              >
                {grabStarting ? (
                  <>
                    <span style={{
                      display: 'inline-block', width: 14, height: 14,
                      border: '2px solid rgba(255,255,255,0.3)',
                      borderTopColor: '#fff', borderRadius: '50%',
                      animation: 'spin 0.8s linear infinite',
                    }} />
                    启动中...
                  </>
                ) : (
                  '🚀 开始抢课'
                )}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ── 抢课状态弹窗 ── */}
      {grabTaskId !== null && grabStatusData !== null && (
        <div style={{
          position: 'fixed', top: 0, left: 0, right: 0, bottom: 0,
          background: 'rgba(0,0,0,0.4)', display: 'flex',
          alignItems: 'center', justifyContent: 'center', zIndex: 400,
        }}>
          <div style={{
            background: '#fff', borderRadius: 12, padding: 24,
            minWidth: 420, maxWidth: 520, maxHeight: '80vh',
            boxShadow: '0 4px 24px rgba(0,0,0,0.15)',
            display: 'flex', flexDirection: 'column',
          }}>
            {/* 标题 */}
            <div style={{
              display: 'flex', justifyContent: 'space-between',
              alignItems: 'center', marginBottom: 16,
            }}>
              <h3 style={{ margin: 0, display: 'flex', alignItems: 'center', gap: 8 }}>
                ⏰ 抢课进度
                {grabStatusData.status === 'waiting' && (
                  <span style={{
                    fontSize: 12, background: '#fff3e0', color: '#e65100',
                    padding: '2px 8px', borderRadius: 4,
                  }}>
                    等待开始
                  </span>
                )}
                {grabStatusData.status === 'running' && (
                  <span style={{
                    fontSize: 12, background: '#e3f2fd', color: '#1976d2',
                    padding: '2px 8px', borderRadius: 4,
                  }}>
                    运行中
                  </span>
                )}
                {grabStatusData.status === 'completed' && (
                  <span style={{
                    fontSize: 12, background: '#e8f5e9', color: '#2e7d32',
                    padding: '2px 8px', borderRadius: 4,
                  }}>
                    已完成
                  </span>
                )}
                {grabStatusData.status === 'stopped' && (
                  <span style={{
                    fontSize: 12, background: '#fce4ec', color: '#c62828',
                    padding: '2px 8px', borderRadius: 4,
                  }}>
                    已停止
                  </span>
                )}
                {grabStatusData.status === 'captcha' && (
                  <span style={{
                    fontSize: 12, background: '#fff3e0', color: '#e65100',
                    padding: '2px 8px', borderRadius: 4,
                  }}>
                    待验证码
                  </span>
                )}
              </h3>
              <span style={{ fontSize: 12, color: '#999' }}>
                ID: {grabTaskId}
              </span>
            </div>

            {/* 统计概览 */}
            <div style={{
              display: 'flex', gap: 12, marginBottom: 16,
              flexWrap: 'wrap',
            }}>
              <StatBadge label="总课程" value={grabStatusData.total} color="#555" />
              <StatBadge label="✅ 成功" value={grabStatusData.success} color="#2e7d32" />
              <StatBadge label="❌ 失败" value={grabStatusData.failed} color="#c62828" />
              <StatBadge label="🔒 阻塞" value={grabStatusData.blocked} color="#e65100" />
              <StatBadge label="⏳ 等待" value={grabStatusData.pending} color="#1976d2" />
            </div>

            {/* 等待开始倒计时 */}
            {grabStatusData.status === 'waiting' && (
              <div style={{
                fontSize: 13, color: '#e65100', marginBottom: 12,
                background: '#fff3e0', padding: '8px 12px', borderRadius: 4,
                textAlign: 'center',
              }}>
                {formatCountdown(grabStartTime)} 开始抢课
              </div>
            )}

            {/* ⭐ 验证码输入 — 抢课被验证码阻塞时显示 */}
            {grabStatusData.status === 'captcha' && grabStatusData.captcha_image && (
              <div style={{
                marginBottom: 12, padding: '12px 14px',
                background: '#fff8e1', borderRadius: 8,
                border: '1px solid #ffe0b2',
              }}>
                <div style={{ fontSize: 13, fontWeight: 500, color: '#e65100', marginBottom: 10, display: 'flex', alignItems: 'center', gap: 6 }}>
                  <span>🔒 抢课需要验证码</span>
                  <span style={{ fontSize: 11, fontWeight: 400, color: '#999' }}>
                    （关闭弹窗将自动停止抢课）
                  </span>
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                  <img
                    src={grabStatusData.captcha_image}
                    alt="验证码"
                    style={{
                      height: 38, borderRadius: 4, border: '1px solid #ddd',
                      cursor: 'pointer',
                    }}
                    title="关闭弹窗后重新开始可获取新验证码"
                  />
                  <input
                    value={grabCaptchaCode}
                    onChange={e => setGrabCaptchaCode(e.target.value)}
                    placeholder="输入验证码"
                    disabled={grabCaptchaSubmitting}
                    style={{
                      flex: 1, padding: '8px 10px', border: '1px solid #ddd',
                      borderRadius: 4, fontSize: 14, outline: 'none',
                      ...(grabCaptchaSubmitting ? { background: '#f5f5f5', color: '#aaa' } : {}),
                    }}
                    onKeyDown={e => e.key === 'Enter' && handleGrabCaptchaSubmit()}
                    autoFocus
                  />
                  <button
                    onClick={handleGrabCaptchaSubmit}
                    disabled={grabCaptchaSubmitting || !grabCaptchaCode.trim()}
                    style={{
                      padding: '8px 18px', border: 'none', borderRadius: 4,
                      background: grabCaptchaSubmitting ? '#ffb74d' : '#e65100',
                      color: '#fff', cursor: grabCaptchaSubmitting ? 'default' : 'pointer',
                      fontSize: 13, fontWeight: 600, whiteSpace: 'nowrap',
                    }}
                  >
                    {grabCaptchaSubmitting ? '提交中...' : '提交验证码'}
                  </button>
                </div>
                <div style={{ fontSize: 11, color: '#999', marginTop: 6 }}>
                  验证码错误时会自动刷新新图片，请重新输入
                </div>
              </div>
            )}

            {/* 每门课程的状态列表 */}
            <div style={{
              flex: 1, overflowY: 'auto', marginBottom: 16,
              display: 'flex', flexDirection: 'column', gap: 4,
            }}>
              {grabStatusData.courses.map((c, i) => (
                <div key={i} style={{
                  display: 'flex', justifyContent: 'space-between',
                  alignItems: 'center', padding: '6px 10px',
                  borderRadius: 4, fontSize: 13,
                  background: c.status === 'success' ? '#f1f8e9'
                    : c.status === 'failed' ? '#fce4ec'
                      : c.status === 'blocked' ? '#fff3e0'
                        : '#f5f5f5',
                }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
                    {/* 状态图标 */}
                    <span>
                      {c.status === 'pending' && '⏳'}
                      {c.status === 'success' && '✅'}
                      {c.status === 'failed' && '❌'}
                      {c.status === 'blocked' && '🔒'}
                    </span>
                    <span style={{ fontWeight: 600, whiteSpace: 'nowrap' }}>
                      {c.course_code}
                    </span>
                    <span style={{ color: '#888' }}>
                      _{c.seq_code}
                    </span>
                    {c.attempts > 1 && (
                      <span style={{ fontSize: 11, color: '#999' }}>
                        (×{c.attempts})
                      </span>
                    )}
                  </div>
                  <span style={{
                    fontSize: 12, color: c.status === 'success' ? '#2e7d32'
                      : c.status === 'failed' ? '#c62828'
                        : c.status === 'blocked' ? '#e65100'
                          : '#888',
                    marginLeft: 8, textAlign: 'right',
                    maxWidth: 180, overflow: 'hidden',
                    textOverflow: 'ellipsis', whiteSpace: 'nowrap',
                  }}>
                    {c.status === 'pending' && '等待中'}
                    {c.status === 'success' && '成功'}
                    {c.status === 'failed' && (c.message || '失败')}
                    {c.status === 'blocked' && '需验证码'}
                  </span>
                </div>
              ))}
            </div>

            {/* 操作按钮 */}
            <div style={{ display: 'flex', gap: 10, justifyContent: 'flex-end' }}>
              {(grabStatusData.status === 'running' || grabStatusData.status === 'waiting' || grabStatusData.status === 'captcha') ? (
                <button
                  onClick={handleStopGrab}
                  style={{
                    padding: '8px 20px', border: '1px solid #e0e0e0',
                    borderRadius: 4, background: '#fff',
                    cursor: 'pointer', fontSize: 14, color: '#c62828',
                    fontWeight: 500,
                  }}
                >
                  ⏹ 停止抢课
                </button>
              ) : null}
              <button
                onClick={handleCloseGrabStatus}
                style={{
                  padding: '8px 20px', border: 'none', borderRadius: 4,
                  background: '#1a73e8', color: '#fff', cursor: 'pointer',
                  fontSize: 14, fontWeight: 600,
                }}
              >
                关闭
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 加载 spinner 动画 */}
      <style>{`
        @keyframes spin {
          to { transform: rotate(360deg); }
        }
      `}</style>
    </div>
  )
}

/** 统计徽章组件 */
function StatBadge({ label, value, color }: { label: string; value: number; color: string }) {
  return (
    <div style={{
      display: 'flex', alignItems: 'center', gap: 4,
      padding: '4px 10px', borderRadius: 6,
      background: '#f5f5f5', fontSize: 13,
    }}>
      <span style={{ color: '#888' }}>{label}</span>
      <span style={{ fontWeight: 700, color }}>{value}</span>
    </div>
  )
}

function SkeletonCard() {
  return (
    <div style={{
      border: '1px solid #e0e0e0',
      borderRadius: 8,
      padding: 16,
      background: '#fff',
    }}>
      <div style={{ height: 16, width: '60%', background: '#f0f0f0', borderRadius: 4, marginBottom: 8 }} />
      <div style={{ height: 12, width: '40%', background: '#f0f0f0', borderRadius: 4, marginBottom: 12 }} />
      <div style={{ height: 12, width: '80%', background: '#f0f0f0', borderRadius: 4, marginBottom: 4 }} />
      <div style={{ height: 12, width: '50%', background: '#f0f0f0', borderRadius: 4 }} />
    </div>
  )
}

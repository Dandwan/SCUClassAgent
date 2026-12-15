/**
 * 模拟课表与分析页
 *
 * 支持多张命名计划：查看/新建/重命名/删除/复制；
 * 复用 ScheduleGrid 渲染模拟课表并高亮冲突；
 * 页面内搜索课程加入计划，维护锁定/必选与移除；
 * 展示每日期望/P80/满课/自由时间数据与内联 SVG 周次压力折线。
 *
 * 文案标注：选中概率为「余量估算」，压力/满课为「自定义模型」。
 */

import { useEffect, useMemo, useRef, useState } from 'react'
import type { CSSProperties } from 'react'
import {
  useAddPlanItem,
  useCreatePlan,
  useDeletePlan,
  useDuplicatePlan,
  useEnsureDefaultPlan,
  usePatchPlanItem,
  usePlan,
  usePlanAnalysis,
  usePlanSettings,
  usePlanVersions,
  usePlans,
  useRemovePlanItem,
  useRenamePlan,
  useRestorePlanVersion,
  useUpdatePlanSettings,
} from '../hooks/usePlans'
import { useCourses } from '../hooks/useCourses'
import ScheduleGrid, { type GridCourse } from '../components/ScheduleGrid'
import { ApiError } from '../api/client'
import type {
  CourseInfo,
  DayAnalysis,
  PlanItem,
  PlanSettings,
  PlanVersionSummary,
  StressWeights,
  WeekPoint,
} from '../api/client'

const WEEKDAY_NAMES: Record<number, string> = {
  1: '周一', 2: '周二', 3: '周三', 4: '周四',
  5: '周五', 6: '周六', 7: '周日',
}

const SOURCE_LABELS: Record<PlanItem['source'], string> = {
  catalog: '可选课程',
  schedule: '真实课表',
  manual: '手动',
}

const SOURCE_COLORS: Record<PlanItem['source'], string> = {
  catalog: '#e3f2fd',
  schedule: '#e8f5e9',
  manual: '#fff3e0',
}

const WEIGHT_FIELDS: Array<{ key: keyof StressWeights; label: string }> = [
  { key: 'per_period', label: '每节课基础压力' },
  { key: 'early_penalty', label: '早课（1-2 节）惩罚' },
  { key: 'late_penalty', label: '晚课（9-12 节）惩罚' },
  { key: 'consecutive_penalty', label: '连续上课惩罚' },
  { key: 'campus_transfer_penalty', label: '换校区惩罚' },
]

// ── 样式 ─────────────────────────────────────────────────

const CARD: CSSProperties = {
  border: '1px solid #e0e0e0',
  borderRadius: 8,
  padding: 16,
  background: '#fff',
  display: 'flex',
  flexDirection: 'column',
  gap: 12,
}

const SECTION_TITLE: CSSProperties = { margin: 0, fontSize: 17 }

const MUTED: CSSProperties = { color: '#888', fontSize: 12, lineHeight: 1.5 }

const INPUT: CSSProperties = {
  padding: '6px 8px',
  border: '1px solid #ccc',
  borderRadius: 4,
  fontSize: 13,
}

const BUTTON: CSSProperties = {
  padding: '6px 14px',
  border: '1px solid #1a73e8',
  background: '#1a73e8',
  color: '#fff',
  borderRadius: 4,
  cursor: 'pointer',
  fontSize: 13,
}

const BUTTON_GHOST: CSSProperties = {
  ...BUTTON,
  background: '#fff',
  color: '#1a73e8',
}

const BUTTON_DANGER: CSSProperties = {
  ...BUTTON,
  background: '#fff',
  color: '#c62828',
  borderColor: '#e57373',
}

// ── 工具函数 ─────────────────────────────────────────────

function formatSlots(item: PlanItem): string {
  if (item.time_slots.length === 0) return '无上课时间'
  return item.time_slots
    .slice()
    .sort((a, b) => a.weekday - b.weekday || a.start_period - b.start_period)
    .map((slot) => {
      const day = WEEKDAY_NAMES[slot.weekday] ?? `周${slot.weekday}`
      const end = slot.start_period + slot.duration - 1
      return `${day} ${slot.start_period}-${end}节`
    })
    .join('、')
}

function percent(value: number): string {
  return `${Math.round(value * 100)}%`
}

function minutesText(value: number | null): string {
  return value === null ? '—' : `${value} 分钟`
}

function remainingText(item: PlanItem): string {
  if (item.capacity <= 0) return '—（课表来源）'
  return `${item.remaining} / ${item.capacity}`
}

function asNumber(value: string): number {
  const parsed = Number(value)
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : 0
}

// ── 子组件 ───────────────────────────────────────────────

function Metric({ label, value }: { label: string; value: string }) {
  return (
    <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, fontSize: 12 }}>
      <span style={{ color: '#888' }}>{label}</span>
      <span style={{ color: '#333', fontWeight: 500 }}>{value}</span>
    </div>
  )
}

function DayCard({ day }: { day: DayAnalysis }) {
  return (
    <div style={{
      border: '1px solid #eee',
      borderRadius: 6,
      padding: 10,
      background: '#fafafa',
      display: 'flex',
      flexDirection: 'column',
      gap: 4,
      minWidth: 190,
    }}>
      <div style={{ fontWeight: 600, fontSize: 14 }}>
        {WEEKDAY_NAMES[day.weekday] ?? `周${day.weekday}`}
      </div>
      <Metric label="期望课时 / P80" value={`${day.expected_periods.toFixed(1)} / ${day.periods_p80.toFixed(1)}`} />
      <Metric label="期望压力 / P80" value={`${day.expected_stress.toFixed(1)} / ${day.stress_p80.toFixed(1)}`} />
      <Metric label="满课概率（1-8 节）" value={percent(day.full_day_probability)} />
      <Metric label="午休窗口" value={minutesText(day.lunch_window_minutes)} />
      <Metric label="晚餐窗口" value={minutesText(day.dinner_window_minutes)} />
      <Metric label="过夜自由" value={minutesText(day.overnight_free_minutes)} />
      <Metric
        label="午觉充足概率"
        value={day.nap_sufficient_probability === null ? '—' : percent(day.nap_sufficient_probability)}
      />
    </div>
  )
}

/**
 * 内联 SVG 周次折线图。两条线（每日平均压力、整周总压力）各自独立归一化，
 * 避免量级差异导致小值不可见；不引入任何图表库。
 */
function WeekStressChart({ weeks }: { weeks: WeekPoint[] }) {
  if (weeks.length === 0) {
    return <div style={MUTED}>暂无可用于折线的周次数据。</div>
  }

  const width = 640
  const height = 220
  const padL = 44
  const padR = 16
  const padT = 16
  const padB = 32
  const innerW = width - padL - padR
  const innerH = height - padT - padB

  const maxDaily = Math.max(...weeks.map((w) => w.daily_avg_stress), 0.0001)
  const maxWeekly = Math.max(...weeks.map((w) => w.weekly_total_stress), 0.0001)

  const x = (index: number) =>
    padL + (weeks.length === 1 ? innerW / 2 : (innerW * index) / (weeks.length - 1))
  const yDaily = (value: number) => padT + innerH - (value / maxDaily) * innerH
  const yWeekly = (value: number) => padT + innerH - (value / maxWeekly) * innerH

  const line = (values: number[], project: (value: number) => number) =>
    values
      .map((value, index) => `${x(index).toFixed(1)},${project(value).toFixed(1)}`)
      .join(' ')

  const dailyLine = line(weeks.map((w) => w.daily_avg_stress), yDaily)
  const weeklyLine = line(weeks.map((w) => w.weekly_total_stress), yWeekly)
  const labelStep = Math.max(1, Math.ceil(weeks.length / 16))

  return (
    <div style={{ overflowX: 'auto' }}>
      <svg
        viewBox={`0 0 ${width} ${height}`}
        width="100%"
        style={{ minWidth: 480, display: 'block' }}
        role="img"
        aria-label="周次压力折线图"
      >
        {[0, 0.5, 1].map((ratio) => {
          const y = yDaily(maxDaily * ratio)
          return (
            <line
              key={ratio}
              x1={padL}
              x2={width - padR}
              y1={y}
              y2={y}
              stroke="#eee"
              strokeWidth={1}
            />
          )
        })}
        <polyline points={dailyLine} fill="none" stroke="#1a73e8" strokeWidth={2} />
        <polyline points={weeklyLine} fill="none" stroke="#e8710a" strokeWidth={2} />
        {weeks.map((point, index) => (
          <g key={point.week}>
            <circle cx={x(index)} cy={yDaily(point.daily_avg_stress)} r={2.5} fill="#1a73e8" />
            <circle cx={x(index)} cy={yWeekly(point.weekly_total_stress)} r={2.5} fill="#e8710a" />
            {(index % labelStep === 0 || index === weeks.length - 1) && (
              <text x={x(index)} y={height - 10} fontSize={10} textAnchor="middle" fill="#888">
                {point.week}
              </text>
            )}
          </g>
        ))}
      </svg>
      <div style={{ ...MUTED, display: 'flex', gap: 16, flexWrap: 'wrap' }}>
        <span><span style={{ color: '#1a73e8' }}>━</span> 每日平均压力</span>
        <span><span style={{ color: '#e8710a' }}>━</span> 整周总压力</span>
        <span>两条线各自独立归一化，横轴为周次。</span>
      </div>
    </div>
  )
}

// ── 页面 ─────────────────────────────────────────────────

export default function PlansPage() {
  const [selectedPlanId, setSelectedPlanId] = useState<string | null>(null)
  const [keyword, setKeyword] = useState('')
  const [searchTerm, setSearchTerm] = useState('')
  const [message, setMessage] = useState<{ kind: 'error' | 'info'; text: string } | null>(null)
  const [newPlanName, setNewPlanName] = useState('')
  const [newFromSchedule, setNewFromSchedule] = useState(false)
  const [renaming, setRenaming] = useState(false)
  const [renameValue, setRenameValue] = useState('')
  const [settingsDraft, setSettingsDraft] = useState<PlanSettings | null>(null)
  const ensuredRef = useRef(false)

  const plansQuery = usePlans()
  const plans = useMemo(() => plansQuery.data ?? [], [plansQuery.data])
  const planQuery = usePlan(selectedPlanId)
  const plan = planQuery.data
  const analysisQuery = usePlanAnalysis(selectedPlanId)
  const analysis = analysisQuery.data
  const versionsQuery = usePlanVersions(selectedPlanId)
  const versions = useMemo(() => versionsQuery.data ?? [], [versionsQuery.data])
  const settingsQuery = usePlanSettings()
  const settings = settingsQuery.data

  const ensureDefault = useEnsureDefaultPlan()
  const createPlanMutation = useCreatePlan()
  const renamePlanMutation = useRenamePlan()
  const deletePlanMutation = useDeletePlan()
  const duplicatePlanMutation = useDuplicatePlan()
  const addItemMutation = useAddPlanItem()
  const removeItemMutation = useRemovePlanItem()
  const patchItemMutation = usePatchPlanItem()
  const updateSettingsMutation = useUpdatePlanSettings()
  const restoreVersionMutation = useRestorePlanVersion()

  const showError = (error: unknown, fallback: string) => {
    setMessage({ kind: 'error', text: error instanceof Error ? error.message : fallback })
  }

  // 首次进入调用一次 ensure-default（幂等，失败不阻塞页面）
  const ensureDefaultMutate = ensureDefault.mutate
  useEffect(() => {
    if (ensuredRef.current) return
    ensuredRef.current = true
    ensureDefaultMutate(undefined, {
      onError: (error) => showError(error, '初始化模拟课表失败'),
    })
  }, [ensureDefaultMutate])

  // 计划列表变化时自动选择最近更新的计划；选中项被删除则回退到首个
  useEffect(() => {
    if (plans.length === 0) return
    if (!selectedPlanId || !plans.some((item) => item.id === selectedPlanId)) {
      setSelectedPlanId(plans[0].id)
    }
  }, [plans, selectedPlanId])

  // 后端设置首次加载后填充草稿
  useEffect(() => {
    if (settings && !settingsDraft) {
      setSettingsDraft(settings)
    }
  }, [settings, settingsDraft])

  // 关键词防抖
  useEffect(() => {
    const timer = setTimeout(() => setSearchTerm(keyword.trim()), 350)
    return () => clearTimeout(timer)
  }, [keyword])

  const searchQuery = useCourses(
    { mode: 'free', keyword: searchTerm, page_size: 20, skip_enrollments: true },
    { enabled: searchTerm.length >= 2 },
  )
  const searchResults = searchQuery.data?.data?.items ?? []

  const itemByKey = useMemo(() => {
    const map = new Map<string, PlanItem>()
    plan?.items.forEach((item) => map.set(`${item.course_code}/${item.seq_code}`, item))
    return map
  }, [plan])

  const conflictKeys = useMemo(() => {
    const keys = new Set<string>()
    analysis?.conflicts.forEach((conflict) => {
      keys.add(conflict.course_a)
      keys.add(conflict.course_b)
    })
    return keys
  }, [analysis])

  const courseMeta = (course: GridCourse) => {
    const item = itemByKey.get(`${course.course_code}/${course.seq_code ?? ''}`)
    if (!item) return undefined
    const tags = [SOURCE_LABELS[item.source]]
    if (item.locked) tags.push('锁定')
    if (item.required) tags.push('必选')
    return { tags, background: SOURCE_COLORS[item.source] }
  }

  // ── 计划操作 ──

  const handleCreatePlan = () => {
    const name = newPlanName.trim()
    if (!name) {
      setMessage({ kind: 'error', text: '请输入计划名称' })
      return
    }
    createPlanMutation.mutate(
      { name, fromSchedule: newFromSchedule },
      {
        onSuccess: (created) => {
          setNewPlanName('')
          setNewFromSchedule(false)
          setSelectedPlanId(created.id)
          setMessage({ kind: 'info', text: `已创建计划「${created.name}」` })
        },
        onError: (error) => showError(error, '新建模拟课表失败'),
      },
    )
  }

  const startRename = () => {
    if (!plan) return
    setRenameValue(plan.name)
    setRenaming(true)
  }

  const handleRename = () => {
    if (!plan) return
    const name = renameValue.trim()
    if (!name) {
      setMessage({ kind: 'error', text: '名称不能为空' })
      return
    }
    renamePlanMutation.mutate(
      { planId: plan.id, name },
      {
        onSuccess: () => {
          setRenaming(false)
          setMessage({ kind: 'info', text: '已重命名计划' })
        },
        onError: (error) => showError(error, '重命名失败'),
      },
    )
  }

  const handleDelete = () => {
    if (!plan) return
    if (!window.confirm(`确定删除计划「${plan.name}」？此操作不可撤销。`)) return
    deletePlanMutation.mutate(plan.id, {
      onSuccess: () => {
        setSelectedPlanId(null)
        setMessage({ kind: 'info', text: '已删除计划' })
      },
      onError: (error) => showError(error, '删除失败'),
    })
  }

  const handleDuplicate = () => {
    if (!plan) return
    duplicatePlanMutation.mutate(plan.id, {
      onSuccess: (copy) => {
        setSelectedPlanId(copy.id)
        setMessage({ kind: 'info', text: `已复制为「${copy.name}」` })
      },
      onError: (error) => showError(error, '复制失败'),
    })
  }

  // ── 课程项操作 ──

  const handleAddCourse = (course: CourseInfo, force = false) => {
    if (!selectedPlanId) {
      setMessage({ kind: 'error', text: '请先选择或新建计划' })
      return
    }
    addItemMutation.mutate(
      {
        planId: selectedPlanId,
        courseCode: course.course_code,
        seqCode: course.seq_code,
        force,
      },
      {
        onSuccess: () =>
          setMessage({
            kind: 'info',
            text: force ? `已强制加入「${course.name}」` : `已加入「${course.name}」`,
          }),
        onError: (error) => {
          const text = error instanceof Error ? error.message : '加入课程失败'
          const canForce =
            !force &&
            error instanceof ApiError &&
            error.status === 422 &&
            text.includes('不可选')
          if (canForce && window.confirm(`${text}\n\n是否强制加入？`)) {
            handleAddCourse(course, true)
            return
          }
          showError(error, '加入课程失败')
        },
      },
    )
  }

  const handleRemoveItem = (item: PlanItem) => {
    if (!selectedPlanId) return
    removeItemMutation.mutate(
      { planId: selectedPlanId, courseCode: item.course_code, seqCode: item.seq_code },
      {
        onSuccess: () => setMessage({ kind: 'info', text: `已移除「${item.name}」` }),
        onError: (error) => showError(error, '移除课程失败'),
      },
    )
  }

  const handleToggleItem = (item: PlanItem, field: 'locked' | 'required' | 'forced') => {
    if (!selectedPlanId) return
    patchItemMutation.mutate(
      {
        planId: selectedPlanId,
        courseCode: item.course_code,
        seqCode: item.seq_code,
        patch: { [field]: !item[field] },
      },
      {
        onError: (error) => showError(error, '更新课程状态失败'),
      },
    )
  }

  // ── 设置操作 ──

  const updatePeriod = (index: number, field: 'start' | 'end', value: string) => {
    setSettingsDraft((prev) => {
      if (!prev) return prev
      const periods = prev.periods.map((period, i) =>
        i === index ? { ...period, [field]: value } : period,
      )
      return { ...prev, periods }
    })
  }

  const updateWeight = (key: keyof StressWeights, value: string) => {
    setSettingsDraft((prev) =>
      prev ? { ...prev, stress_weights: { ...prev.stress_weights, [key]: asNumber(value) } } : prev,
    )
  }

  const handleSaveSettings = () => {
    if (!settingsDraft) return
    updateSettingsMutation.mutate(settingsDraft, {
      onSuccess: (saved) => {
        setSettingsDraft(saved)
        setMessage({ kind: 'info', text: '设置已保存，分析结果将按新参数重新计算' })
      },
      onError: (error) => showError(error, '保存设置失败'),
    })
  }

  // ── 版本历史 ──

  const handleRestoreVersion = (version: PlanVersionSummary) => {
    if (!selectedPlanId) return
    const when = new Date(version.created_at).toLocaleString()
    if (!window.confirm(`回滚到 ${when} 的版本？当前计划会被替换，回滚本身也会生成一条新版本。`)) {
      return
    }
    restoreVersionMutation.mutate(
      { planId: selectedPlanId, versionId: version.version_id },
      {
        onSuccess: () => setMessage({ kind: 'info', text: `已回滚到 ${when} 的版本` }),
        onError: (error) => showError(error, '回滚版本失败'),
      },
    )
  }

  // ── 渲染 ──

  const loading = plansQuery.isLoading
  const messageStyle: CSSProperties = message?.kind === 'error'
    ? { padding: '8px 12px', borderRadius: 6, background: '#fdecea', color: '#c62828', fontSize: 13 }
    : { padding: '8px 12px', borderRadius: 6, background: '#e8f5e9', color: '#2e7d32', fontSize: 13 }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
        <div>
          <h2 style={{ margin: 0, fontSize: 22 }}>模拟课表与分析</h2>
          <div style={MUTED}>维护多张模拟课表，预估选中概率、课时与每日压力。</div>
        </div>
        <span style={{ fontSize: 12, color: '#666', background: '#f5f5f5', borderRadius: 4, padding: '4px 8px' }}>
          数据按浏览器隔离 · 清除浏览器存储会失去旧计划
        </span>
      </div>

      {message && <div style={messageStyle}>{message.text}</div>}

      {/* 计划选择与操作 */}
      <div style={{ ...CARD, gap: 10 }}>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
          <select
            value={selectedPlanId ?? ''}
            onChange={(event) => setSelectedPlanId(event.target.value || null)}
            style={{ ...INPUT, minWidth: 240, flex: 1 }}
            disabled={loading || plans.length === 0}
          >
            {plans.length === 0 && <option value="">暂无计划</option>}
            {plans.map((summary) => (
              <option key={summary.id} value={summary.id}>
                {summary.name}（{summary.item_count} 门 / {summary.total_credit} 分）
              </option>
            ))}
          </select>
          <button style={BUTTON_GHOST} onClick={startRename} disabled={!plan || renaming}>
            重命名
          </button>
          <button style={BUTTON_GHOST} onClick={handleDuplicate} disabled={!plan || duplicatePlanMutation.isPending}>
            复制
          </button>
          <button style={BUTTON_DANGER} onClick={handleDelete} disabled={!plan || deletePlanMutation.isPending}>
            删除
          </button>
        </div>

        {renaming && plan && (
          <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
            <input
              value={renameValue}
              onChange={(event) => setRenameValue(event.target.value)}
              style={{ ...INPUT, flex: 1, minWidth: 200 }}
              placeholder="新的计划名称"
            />
            <button style={BUTTON} onClick={handleRename} disabled={renamePlanMutation.isPending}>
              保存名称
            </button>
            <button style={BUTTON_GHOST} onClick={() => setRenaming(false)}>
              取消
            </button>
          </div>
        )}

        <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
          <input
            value={newPlanName}
            onChange={(event) => setNewPlanName(event.target.value)}
            style={{ ...INPUT, flex: 1, minWidth: 200 }}
            placeholder="新计划名称"
          />
          <label style={{ display: 'flex', alignItems: 'center', gap: 4, fontSize: 13, color: '#555' }}>
            <input
              type="checkbox"
              checked={newFromSchedule}
              onChange={(event) => setNewFromSchedule(event.target.checked)}
            />
            用当前真实课表预置
          </label>
          <button style={BUTTON} onClick={handleCreatePlan} disabled={createPlanMutation.isPending}>
            新建计划
          </button>
        </div>
      </div>

      {/* 课表 */}
      <div style={CARD}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
          <h3 style={SECTION_TITLE}>模拟课表{plan ? ` · ${plan.name}` : ''}</h3>
          <div style={{ ...MUTED, display: 'flex', gap: 12, flexWrap: 'wrap' }}>
            <span><span style={{ color: '#2e7d32' }}>■</span> 真实课表</span>
            <span><span style={{ color: '#1a73e8' }}>■</span> 可选课程</span>
            <span><span style={{ color: '#e8710a' }}>■</span> 手动</span>
            <span><span style={{ color: '#c62828' }}>▢</span> 冲突</span>
          </div>
        </div>
        {planQuery.isLoading && <div style={MUTED}>加载计划中...</div>}
        {planQuery.error && (
          <div style={{ color: '#c62828', fontSize: 13 }}>
            {planQuery.error instanceof Error ? planQuery.error.message : '计划加载失败'}
          </div>
        )}
        {plan && plan.items.length === 0 && (
          <div style={{ padding: 32, textAlign: 'center', color: '#888', border: '1px dashed #ddd', borderRadius: 8 }}>
            当前计划为空，从下方搜索课程加入，或新建一张计划。
          </div>
        )}
        {plan && plan.items.length > 0 && (
          <ScheduleGrid courses={plan.items} conflictKeys={conflictKeys} courseMeta={courseMeta} />
        )}
        {!plan && !planQuery.isLoading && plans.length === 0 && (
          <div style={{ padding: 32, textAlign: 'center', color: '#888', border: '1px dashed #ddd', borderRadius: 8 }}>
            还没有任何模拟课表，请在下方新建计划。
          </div>
        )}
      </div>

      <div style={{ display: 'flex', gap: 16, flexWrap: 'wrap', alignItems: 'flex-start' }}>
        {/* 课程项 + 搜索 */}
        <div style={{ ...CARD, flex: '1 1 480px', minWidth: 320 }}>
          <h3 style={SECTION_TITLE}>课程项</h3>
          {plan && plan.items.length === 0 && <div style={MUTED}>暂无课程。</div>}
          {plan && plan.items.map((item) => (
            <div
              key={`${item.course_code}/${item.seq_code}`}
              style={{
                display: 'flex',
                gap: 10,
                alignItems: 'flex-start',
                padding: '8px 0',
                borderBottom: '1px solid #f0f0f0',
                flexWrap: 'wrap',
              }}
            >
              <div style={{ flex: '1 1 240px', minWidth: 200 }}>
                <div style={{ fontWeight: 600, fontSize: 14 }}>
                  {item.name || item.course_code}
                  <span style={{ marginLeft: 6, fontSize: 11, color: '#666', background: SOURCE_COLORS[item.source], borderRadius: 3, padding: '1px 5px' }}>
                    {SOURCE_LABELS[item.source]}
                  </span>
                  {item.weeks.length === 0 && (
                    <span style={{ marginLeft: 6, fontSize: 11, color: '#c62828' }}>周次未解析</span>
                  )}
                  {!item.selectable && (
                    <span style={{ marginLeft: 6, fontSize: 11, color: '#fff', background: '#c62828', borderRadius: 3, padding: '1px 5px' }}>
                      不可选
                    </span>
                  )}
                  {item.forced && (
                    <span style={{ marginLeft: 6, fontSize: 11, color: '#fff', background: '#6a1b9a', borderRadius: 3, padding: '1px 5px' }}>
                      强制
                    </span>
                  )}
                </div>
                <div style={MUTED}>
                  {item.teachers.length > 0 ? item.teachers.join('、') : '教师未知'} · {formatSlots(item)}
                </div>
                {item.select_reasons.length > 0 && (
                  <div style={{ fontSize: 11, color: '#b26a00', lineHeight: 1.4 }}>
                    {item.select_reasons.join('；')}
                  </div>
                )}
                <div style={MUTED}>
                  {item.campus} {item.classroom} · 学分 {item.credit} · 余量 {remainingText(item)}
                </div>
              </div>
              <label style={{ display: 'flex', alignItems: 'center', gap: 4, fontSize: 12, color: '#555' }}>
                <input
                  type="checkbox"
                  checked={item.locked}
                  onChange={() => handleToggleItem(item, 'locked')}
                  disabled={patchItemMutation.isPending}
                />
                锁定
              </label>
              <label style={{ display: 'flex', alignItems: 'center', gap: 4, fontSize: 12, color: '#555' }}>
                <input
                  type="checkbox"
                  checked={item.required}
                  onChange={() => handleToggleItem(item, 'required')}
                  disabled={patchItemMutation.isPending}
                />
                必选
              </label>
              {item.forced && (
                <button
                  style={BUTTON_GHOST}
                  onClick={() => handleToggleItem(item, 'forced')}
                  disabled={patchItemMutation.isPending}
                  title="取消强制加入，恢复按当前设置评估资格"
                >
                  取消强制
                </button>
              )}
              <button
                style={BUTTON_DANGER}
                onClick={() => handleRemoveItem(item)}
                disabled={removeItemMutation.isPending}
              >
                移除
              </button>
            </div>
          ))}

          <div style={{ borderTop: '1px solid #eee', paddingTop: 12, display: 'flex', flexDirection: 'column', gap: 8 }}>
            <h4 style={{ margin: 0, fontSize: 14 }}>搜索课程加入当前计划</h4>
            <input
              value={keyword}
              onChange={(event) => setKeyword(event.target.value)}
              style={INPUT}
              placeholder="课程名 / 课程号 / 教师（至少 2 个字符）"
            />
            {searchTerm.length < 2 && <div style={MUTED}>输入至少 2 个字符开始搜索。</div>}
            {searchTerm.length >= 2 && searchQuery.isFetching && <div style={MUTED}>搜索中...</div>}
            {searchTerm.length >= 2 && searchQuery.error && (
              <div style={{ color: '#c62828', fontSize: 12 }}>
                {searchQuery.error instanceof Error ? searchQuery.error.message : '课程搜索失败'}
              </div>
            )}
            {searchTerm.length >= 2 && !searchQuery.isFetching && searchResults.length === 0 && (
              <div style={MUTED}>没有匹配的课程（可能需要先登录教务或同步课程目录）。</div>
            )}
            {searchResults.slice(0, 10).map((course) => (
              <div
                key={`${course.course_code}/${course.seq_code}`}
                style={{ display: 'flex', gap: 10, alignItems: 'center', padding: '6px 0', borderBottom: '1px solid #f5f5f5', flexWrap: 'wrap' }}
              >
                <div style={{ flex: 1, minWidth: 200 }}>
                  <div style={{ fontSize: 13, fontWeight: 600 }}>{course.name}</div>
                  <div style={MUTED}>
                    {course.course_code}/{course.seq_code} · {course.teachers.join('、') || '教师未知'} · 余量 {course.remaining}/{course.capacity}
                  </div>
                </div>
                <button
                  style={BUTTON_GHOST}
                  onClick={() => handleAddCourse(course)}
                  disabled={!selectedPlanId || addItemMutation.isPending}
                >
                  加入
                </button>
              </div>
            ))}
          </div>
        </div>

        {/* 设置面板 */}
        <div style={{ ...CARD, flex: '1 1 300px', minWidth: 280 }}>
          <h3 style={SECTION_TITLE}>分析设置</h3>
          <div style={MUTED}>
            以下参数用于「自定义模型」的课时、压力与自由时间估算；保存后分析按新参数重算。
          </div>
          {!settingsDraft && !settingsQuery.error && <div style={MUTED}>加载设置中...</div>}
          {settingsQuery.error && (
            <div style={{ color: '#c62828', fontSize: 13 }}>
              {settingsQuery.error instanceof Error ? settingsQuery.error.message : '设置加载失败'}
            </div>
          )}
          {settingsDraft && (
            <>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12, color: '#555', flex: '1 1 160px' }}>
                  我的专业（用于资格判定）
                  <input
                    value={settingsDraft.my_major}
                    onChange={(event) =>
                      setSettingsDraft({ ...settingsDraft, my_major: event.target.value })
                    }
                    style={INPUT}
                    placeholder="如：计算机科学与技术"
                  />
                </label>
                <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12, color: '#555', flex: '1 1 120px' }}>
                  我的年级
                  <input
                    value={settingsDraft.my_grade}
                    onChange={(event) =>
                      setSettingsDraft({ ...settingsDraft, my_grade: event.target.value })
                    }
                    style={INPUT}
                    placeholder="如：2024"
                  />
                </label>
              </div>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12, color: '#555', flex: '1 1 120px' }}>
                  睡眠+洗漱（分钟）
                  <input
                    type="number"
                    min={0}
                    value={settingsDraft.sleep_wash_minutes}
                    onChange={(event) => {
                      const value = asNumber(event.target.value)
                      setSettingsDraft({ ...settingsDraft, sleep_wash_minutes: value })
                    }}
                    style={INPUT}
                  />
                </label>
                <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12, color: '#555', flex: '1 1 120px' }}>
                  午觉充足阈值（分钟）
                  <input
                    type="number"
                    min={0}
                    value={settingsDraft.nap_sufficient_minutes}
                    onChange={(event) => {
                      const value = asNumber(event.target.value)
                      setSettingsDraft({ ...settingsDraft, nap_sufficient_minutes: value })
                    }}
                    style={INPUT}
                  />
                </label>
              </div>

              <h4 style={{ margin: '4px 0 0', fontSize: 14 }}>12 节作息</h4>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                {settingsDraft.periods.map((period, index) => (
                  <div key={period.period} style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12 }}>
                    <span style={{ width: 44, color: '#666' }}>{period.period} 节</span>
                    <input
                      type="time"
                      value={period.start}
                      onChange={(event) => updatePeriod(index, 'start', event.target.value)}
                      style={{ ...INPUT, flex: 1 }}
                    />
                    <span style={{ color: '#999' }}>—</span>
                    <input
                      type="time"
                      value={period.end}
                      onChange={(event) => updatePeriod(index, 'end', event.target.value)}
                      style={{ ...INPUT, flex: 1 }}
                    />
                  </div>
                ))}
              </div>

              <h4 style={{ margin: '4px 0 0', fontSize: 14 }}>压力权重</h4>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                {WEIGHT_FIELDS.map((field) => (
                  <label key={field.key} style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12, color: '#555' }}>
                    <span style={{ flex: 1 }}>{field.label}</span>
                    <input
                      type="number"
                      min={0}
                      step={0.1}
                      value={settingsDraft.stress_weights[field.key]}
                      onChange={(event) => updateWeight(field.key, event.target.value)}
                      style={{ ...INPUT, width: 88 }}
                    />
                  </label>
                ))}
              </div>

              <div style={MUTED}>
                学期周数：{analysis ? `${analysis.weeks.length} 周` : '—'}（由课程周次自动推导，无法解析的课程按全学期计入）
              </div>

              <button style={BUTTON} onClick={handleSaveSettings} disabled={updateSettingsMutation.isPending}>
                保存设置
              </button>
            </>
          )}
        </div>
      </div>

      {/* 版本历史 */}
      <div style={CARD}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
          <h3 style={SECTION_TITLE}>版本历史</h3>
          <span style={MUTED}>每次计划变更自动生成版本，最多保留最近 50 版；回滚也会生成新版本。</span>
        </div>
        {!selectedPlanId && <div style={MUTED}>选择计划后显示版本历史。</div>}
        {selectedPlanId && versionsQuery.isLoading && <div style={MUTED}>加载版本历史中...</div>}
        {versionsQuery.error && (
          <div style={{ color: '#c62828', fontSize: 13 }}>
            {versionsQuery.error instanceof Error ? versionsQuery.error.message : '版本历史加载失败'}
          </div>
        )}
        {selectedPlanId && !versionsQuery.isLoading && !versionsQuery.error && versions.length === 0 && (
          <div style={MUTED}>暂无版本记录。</div>
        )}
        {versions.length > 0 && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 2, maxHeight: 320, overflowY: 'auto' }}>
            {versions.map((version) => (
              <div
                key={version.version_id}
                style={{
                  display: 'flex',
                  gap: 10,
                  alignItems: 'center',
                  flexWrap: 'wrap',
                  padding: '7px 0',
                  borderBottom: '1px solid #f2f2f2',
                  fontSize: 12,
                }}
              >
                <span style={{
                  fontSize: 11,
                  borderRadius: 3,
                  padding: '1px 6px',
                  background: version.source === 'ai' ? '#ede7f6' : '#e3f2fd',
                  color: version.source === 'ai' ? '#5e35b1' : '#0d47a1',
                }}>
                  {version.source === 'ai' ? 'AI' : '手动'}
                </span>
                <span style={{ color: '#333' }}>{new Date(version.created_at).toLocaleString()}</span>
                <span style={{ ...MUTED, flex: 1, minWidth: 120 }}>{version.label || '计划变更'}</span>
                <span style={MUTED}>{version.item_count} 门 / {version.total_credit} 分</span>
                <button
                  style={BUTTON_GHOST}
                  onClick={() => handleRestoreVersion(version)}
                  disabled={restoreVersionMutation.isPending}
                >
                  回滚
                </button>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* 分析数据 */}
      <div style={CARD}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
          <h3 style={SECTION_TITLE}>数据分析</h3>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <span style={{ fontSize: 11, color: '#7b5e00', background: '#fff8e1', borderRadius: 4, padding: '3px 8px' }}>
              余量估算：选中概率 = 剩余 / 容量，非真实中签率
            </span>
            <span style={{ fontSize: 11, color: '#1a4d8f', background: '#e3f2fd', borderRadius: 4, padding: '3px 8px' }}>
              自定义模型：压力与满课为可解释的自定义口径
            </span>
          </div>
        </div>

        {!selectedPlanId && <div style={MUTED}>选择计划后显示分析结果。</div>}
        {selectedPlanId && analysisQuery.isLoading && <div style={MUTED}>分析计算中...</div>}
        {analysisQuery.error && (
          <div style={{ color: '#c62828', fontSize: 13 }}>
            {analysisQuery.error instanceof Error ? analysisQuery.error.message : '分析失败'}
          </div>
        )}

        {analysis && (
          <>
            <div style={MUTED}>
              迭代 {analysis.iterations} 次 · 生成于 {new Date(analysis.generated_at).toLocaleString()} · 冲突 {analysis.conflicts.length} 处
            </div>

            {analysis.notes.length > 0 && (
              <div style={{ background: '#fff8e1', border: '1px solid #ffe082', borderRadius: 6, padding: '8px 12px' }}>
                <div style={{ fontSize: 12, fontWeight: 600, color: '#7b5e00', marginBottom: 4 }}>降级与数据说明</div>
                <ul style={{ margin: 0, paddingLeft: 18, color: '#7b5e00', fontSize: 12 }}>
                  {analysis.notes.map((note) => <li key={note}>{note}</li>)}
                </ul>
              </div>
            )}

            {analysis.items.length > 0 && (
              <div>
                <h4 style={{ margin: '4px 0 8px', fontSize: 14 }}>逐门资格与选中概率（余量估算）</h4>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                  {analysis.items.map((item) => (
                    <div
                      key={`${item.course_code}/${item.seq_code}`}
                      style={{ display: 'flex', gap: 8, alignItems: 'baseline', flexWrap: 'wrap', fontSize: 12 }}
                    >
                      <span style={{ fontWeight: 600 }}>{item.name || item.course_code}</span>
                      <span style={{ color: '#666' }}>{Math.round(item.probability * 100)}%</span>
                      {!item.selectable && (
                        <span style={{ color: '#fff', background: '#c62828', borderRadius: 3, padding: '0 5px' }}>不可选</span>
                      )}
                      {item.forced && (
                        <span style={{ color: '#fff', background: '#6a1b9a', borderRadius: 3, padding: '0 5px' }}>强制</span>
                      )}
                      {item.reasons.length > 0 && (
                        <span style={{ color: '#b26a00' }}>{item.reasons.join('；')}</span>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            )}

            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: 10 }}>
              {analysis.days.map((day) => <DayCard key={day.weekday} day={day} />)}
            </div>

            <div>
              <h4 style={{ margin: '4px 0 8px', fontSize: 14 }}>周次压力折线</h4>
              <WeekStressChart weeks={analysis.weeks} />
            </div>
          </>
        )}
      </div>
    </div>
  )
}

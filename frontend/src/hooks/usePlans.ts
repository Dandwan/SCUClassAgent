/**
 * 模拟课表（计划）数据 Hook
 *
 * 封装计划列表/详情/分析/设置的 React Query 查询与 mutation。
 * mutation 成功后失效相关 query，让列表、详情与分析数值同步刷新。
 * 风格沿用 useCourses.ts。
 */

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  addPlanItem,
  bootstrapConstantPlan,
  cleanupTemporaryPlans,
  createPlan,
  deletePlan,
  dismissConstantBootstrap,
  dismissConstantUpdate,
  duplicatePlan,
  ensureDefaultPlan,
  fetchConstantPlanStatus,
  fetchConstantPlanSummary,
  fetchPlan,
  fetchPlanAnalysis,
  fetchPlanSeries,
  fetchPlanSettings,
  fetchPlanVersions,
  fetchPlans,
  patchPlanItem,
  removePlanItem,
  renamePlan,
  restorePlanVersion,
  syncConstantPlan,
  updatePlanKind,
  updatePlanSettings,
  type ConstantPlanStatus,
  type EditablePlanKind,
  type PlanSettings,
} from '../api/client'

type Envelope<T> = { success: boolean; data?: T; error?: string }

function unwrap<T>(res: Envelope<T>, fallback: string): T {
  if (!res.success || res.data === undefined || res.data === null) {
    throw new Error(res.error || fallback)
  }
  return res.data
}

/** 统一失效所有模拟课表相关查询。 */
function useInvalidatePlanQueries() {
  const queryClient = useQueryClient()
  return () => {
    queryClient.invalidateQueries({ queryKey: ['plans'] })
    queryClient.invalidateQueries({ queryKey: ['plan'] })
    queryClient.invalidateQueries({ queryKey: ['planAnalysis'] })
    queryClient.invalidateQueries({ queryKey: ['planSeries'] })
    queryClient.invalidateQueries({ queryKey: ['planSettings'] })
    queryClient.invalidateQueries({ queryKey: ['planVersions'] })
    queryClient.invalidateQueries({ queryKey: ['planConstant'] })
    queryClient.invalidateQueries({ queryKey: ['planConstantStatus'] })
  }
}

/** 恒定状态查询失败（含未登录）时的安全空值，避免页面崩溃。 */
const EMPTY_CONSTANT_STATUS: ConstantPlanStatus = {
  exists: false,
  needs_bootstrap: false,
  schedule_available: false,
  missing_from_schedule: [],
  dismissed: false,
}

// ── 查询 ─────────────────────────────────────────────────

export function usePlans() {
  return useQuery({
    queryKey: ['plans'],
    queryFn: async () => unwrap(await fetchPlans(), '获取模拟课表列表失败'),
    retry: 1,
  })
}

export function usePlan(planId: string | null) {
  return useQuery({
    queryKey: ['plan', planId],
    queryFn: async () => unwrap(await fetchPlan(planId as string), '获取模拟课表失败'),
    enabled: Boolean(planId),
    retry: 1,
  })
}

export function usePlanAnalysis(planId: string | null) {
  return useQuery({
    queryKey: ['planAnalysis', planId],
    queryFn: async () => unwrap(await fetchPlanAnalysis(planId as string), '获取课表分析失败'),
    enabled: Boolean(planId),
    retry: 1,
  })
}

export function usePlanSeries(planId: string | null) {
  return useQuery({
    queryKey: ['planSeries', planId],
    queryFn: async () => unwrap(await fetchPlanSeries(planId as string), '获取计划周序列失败'),
    enabled: Boolean(planId),
    retry: 1,
  })
}

export function usePlanSettings() {
  return useQuery({
    queryKey: ['planSettings'],
    queryFn: async () => unwrap(await fetchPlanSettings(), '获取模拟课表设置失败'),
    retry: 1,
  })
}

export function usePlanVersions(planId: string | null) {
  return useQuery({
    queryKey: ['planVersions', planId],
    queryFn: async () => unwrap(await fetchPlanVersions(planId as string), '获取版本历史失败'),
    enabled: Boolean(planId),
    retry: 1,
  })
}

/**
 * 恒定课表摘要（任务 011 s3）。
 *
 * 不存在恒定课表时后端返回 `data: null`；未登录或请求失败时同样降级为
 * `null`，不触发全局 401 跳转，也不让页面崩溃。
 */
export function useConstantPlanSummary(enabled = true) {
  return useQuery({
    queryKey: ['planConstant'],
    queryFn: async () => {
      try {
        const res = await fetchConstantPlanSummary()
        if (!res.success) return null
        return res.data ?? null
      } catch {
        return null
      }
    },
    enabled,
    retry: false,
  })
}

/**
 * 恒定课表状态（任务 011 s3）。
 *
 * 查询失败或未登录时返回空状态（`schedule_available=false`），
 * 让 UI 优雅降级而不是抛错。
 */
export function useConstantPlanStatus(enabled = true) {
  return useQuery({
    queryKey: ['planConstantStatus'],
    queryFn: async () => {
      try {
        const res = await fetchConstantPlanStatus()
        if (!res.success || !res.data) return EMPTY_CONSTANT_STATUS
        return res.data
      } catch {
        return EMPTY_CONSTANT_STATUS
      }
    },
    enabled,
    retry: false,
  })
}

// ── Mutation ─────────────────────────────────────────────

export function useEnsureDefaultPlan() {
  const invalidate = useInvalidatePlanQueries()
  return useMutation({
    mutationFn: async () => unwrap(await ensureDefaultPlan(), '初始化模拟课表失败'),
    onSuccess: () => invalidate(),
  })
}

export function useCreatePlan() {
  const invalidate = useInvalidatePlanQueries()
  return useMutation({
    mutationFn: async (vars: { name: string; fromSchedule?: boolean }) =>
      unwrap(await createPlan(vars.name, vars.fromSchedule), '新建模拟课表失败'),
    onSuccess: () => invalidate(),
  })
}

export function useRenamePlan() {
  const invalidate = useInvalidatePlanQueries()
  return useMutation({
    mutationFn: async (vars: { planId: string; name: string }) =>
      unwrap(await renamePlan(vars.planId, vars.name), '重命名失败'),
    onSuccess: () => invalidate(),
  })
}

export function useDeletePlan() {
  const invalidate = useInvalidatePlanQueries()
  return useMutation({
    mutationFn: async (planId: string) => unwrap(await deletePlan(planId), '删除失败'),
    onSuccess: () => invalidate(),
  })
}

export function useDuplicatePlan() {
  const invalidate = useInvalidatePlanQueries()
  return useMutation({
    mutationFn: async (planId: string) => unwrap(await duplicatePlan(planId), '复制失败'),
    onSuccess: () => invalidate(),
  })
}

export function useAddPlanItem() {
  const invalidate = useInvalidatePlanQueries()
  return useMutation({
    mutationFn: async (vars: {
      planId: string
      courseCode: string
      seqCode: string
      force?: boolean
    }) =>
      unwrap(
        await addPlanItem(
          vars.planId,
          vars.courseCode,
          vars.seqCode,
          vars.force ?? false,
        ),
        '加入课程失败',
      ),
    onSuccess: () => invalidate(),
  })
}

export function useRemovePlanItem() {
  const invalidate = useInvalidatePlanQueries()
  return useMutation({
    mutationFn: async (vars: { planId: string; courseCode: string; seqCode: string }) =>
      unwrap(
        await removePlanItem(vars.planId, vars.courseCode, vars.seqCode),
        '移除课程失败',
      ),
    onSuccess: () => invalidate(),
  })
}

export function usePatchPlanItem() {
  const invalidate = useInvalidatePlanQueries()
  return useMutation({
    mutationFn: async (vars: {
      planId: string
      courseCode: string
      seqCode: string
      patch: { locked?: boolean; required?: boolean; forced?: boolean; prefab?: boolean }
    }) =>
      unwrap(
        await patchPlanItem(vars.planId, vars.courseCode, vars.seqCode, vars.patch),
        '更新课程状态失败',
      ),
    onSuccess: () => invalidate(),
  })
}

export function useUpdatePlanSettings() {
  const invalidate = useInvalidatePlanQueries()
  return useMutation({
    mutationFn: async (value: PlanSettings) =>
      unwrap(await updatePlanSettings(value), '保存设置失败'),
    onSuccess: () => invalidate(),
  })
}

export function useRestorePlanVersion() {
  const invalidate = useInvalidatePlanQueries()
  return useMutation({
    mutationFn: async (vars: { planId: string; versionId: string }) =>
      unwrap(await restorePlanVersion(vars.planId, vars.versionId), '回滚版本失败'),
    onSuccess: () => invalidate(),
  })
}

// ── 恒定课表 / 临时清理 / 类型修改（任务 011 s3）──────────────

/** 以当前教务已选课程建立恒定课表（幂等）。 */
export function useBootstrapConstantPlan() {
  const invalidate = useInvalidatePlanQueries()
  return useMutation({
    mutationFn: async () =>
      unwrap(await bootstrapConstantPlan(), '建立恒定课表失败'),
    onSuccess: () => invalidate(),
  })
}

/** 本进程内忽略「教务课表缺少恒定课程」的更新询问。 */
export function useDismissConstantUpdate() {
  const invalidate = useInvalidatePlanQueries()
  return useMutation({
    mutationFn: async () =>
      unwrap(await dismissConstantUpdate(), '忽略更新失败'),
    onSuccess: () => invalidate(),
  })
}

/** 本进程内忽略「以教务课表建立恒定课表」的引导询问。 */
export function useDismissConstantBootstrap() {
  const invalidate = useInvalidatePlanQueries()
  return useMutation({
    mutationFn: async () =>
      unwrap(await dismissConstantBootstrap(), '忽略建立引导失败'),
    onSuccess: () => invalidate(),
  })
}

/** 恒定课表只减不增同步。 */
export function useSyncConstantPlan() {
  const invalidate = useInvalidatePlanQueries()
  return useMutation({
    mutationFn: async () =>
      unwrap(await syncConstantPlan(), '同步恒定课表失败'),
    onSuccess: () => invalidate(),
  })
}

/** 一键清理全部临时课表；仅删除 `kind=temporary`。 */
export function useCleanupTemporaryPlans() {
  const invalidate = useInvalidatePlanQueries()
  return useMutation({
    mutationFn: async () =>
      unwrap(await cleanupTemporaryPlans(), '清理临时课表失败'),
    onSuccess: () => invalidate(),
  })
}

/** 修改方案类型（仅临时 ⇄ 候选）。 */
export function useUpdatePlanKind() {
  const invalidate = useInvalidatePlanQueries()
  return useMutation({
    mutationFn: async (vars: { planId: string; kind: EditablePlanKind }) =>
      unwrap(await updatePlanKind(vars.planId, vars.kind), '修改方案类型失败'),
    onSuccess: () => invalidate(),
  })
}

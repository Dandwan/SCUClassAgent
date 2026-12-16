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
  createPlan,
  deletePlan,
  duplicatePlan,
  ensureDefaultPlan,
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
  updatePlanSettings,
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
  }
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
    mutationFn: async (vars: { name: string; fromSchedule: boolean }) =>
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

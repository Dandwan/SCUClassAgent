/**
 * 一键选课前端编排（任务 007 s5）
 *
 * 只负责「用户确认后」的真实提交流程：调用只读预检，随后按顺序逐门复用
 * 既有 `/api/courses/select-batch`，每门单独请求以避开 15 秒超时，门与门之间
 * 随机等待 3 至 8 秒。
 *
 * 安全约束：
 * - 不注册为 AI 工具，也不会自动启动；必须由用户在页面二次确认后显式调用 start。
 * - 只提交预检返回的 candidates；skipped / failed 永不进入提交队列。
 * - 运行中禁止重复启动；取消只停止后续提交，已完成结果保留。
 * - 需要验证码时暂停队列，只重试当前课程；用户取消验证码即停止后续提交。
 * - 网络异常停止队列并保留已完成结果；每门结果都进入统一结果清单。
 */

import { useCallback, useEffect, useRef, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import {
  batchSelectCourses,
  fetchPlanSelectPreflight,
  fetchSelectCaptcha,
  type SelectPreflightItem,
  type SelectPreflightResult,
} from '../api/client'

const MIN_INTERVAL_MS = 3000
const MAX_INTERVAL_MS = 8000

export interface OneClickSelectResult {
  course_code: string
  seq_code: string
  name: string
  status: 'success' | 'failed'
  message: string
}

export interface OneClickCaptchaState {
  item: SelectPreflightItem
  image: string | null
}

function randomInterval(): number {
  return MIN_INTERVAL_MS + Math.round(Math.random() * (MAX_INTERVAL_MS - MIN_INTERVAL_MS))
}

function toResult(
  item: SelectPreflightItem,
  success: boolean,
  message: string,
): OneClickSelectResult {
  return {
    course_code: item.course_code,
    seq_code: item.seq_code,
    name: item.name,
    status: success ? 'success' : 'failed',
    message,
  }
}

export function useOneClickSelect() {
  const queryClient = useQueryClient()

  const [preflight, setPreflight] = useState<SelectPreflightResult | null>(null)
  const [preflightLoading, setPreflightLoading] = useState(false)
  const [preflightError, setPreflightError] = useState<string | null>(null)

  const [isRunning, setIsRunning] = useState(false)
  const [cancelRequested, setCancelRequested] = useState(false)
  const [finished, setFinished] = useState(false)
  const [networkError, setNetworkError] = useState(false)
  const [currentItem, setCurrentItem] = useState<SelectPreflightItem | null>(null)
  const [results, setResults] = useState<OneClickSelectResult[]>([])

  const [captcha, setCaptcha] = useState<OneClickCaptchaState | null>(null)
  const [captchaLoading, setCaptchaLoading] = useState(false)
  const [captchaSubmitting, setCaptchaSubmitting] = useState(false)
  const [captchaError, setCaptchaError] = useState<string | null>(null)

  const runningRef = useRef(false)
  const cancelRef = useRef(false)
  const captchaResolverRef = useRef<((code: string | null) => void) | null>(null)
  const sleepResolverRef = useRef<(() => void) | null>(null)

  /** 只读预检；成功返回清单，失败返回 null 并写入 preflightError。 */
  const runPreflight = useCallback(async (planId: string) => {
    setPreflightLoading(true)
    setPreflightError(null)
    try {
      const res = await fetchPlanSelectPreflight(planId)
      if (!res.success || !res.data) {
        throw new Error(res.error || '预检失败')
      }
      setPreflight(res.data)
      return res.data
    } catch (error) {
      setPreflight(null)
      setPreflightError(error instanceof Error ? error.message : '预检失败')
      return null
    } finally {
      setPreflightLoading(false)
    }
  }, [])

  const invalidateAfterSelect = useCallback(() => {
    for (const key of ['schedule', 'plans', 'plan', 'planAnalysis', 'planVersions']) {
      queryClient.invalidateQueries({ queryKey: [key] })
    }
  }, [queryClient])

  /** 用户取消：停止后续提交，唤醒验证码与随机等待，不撤销已完成的提交。 */
  const cancel = useCallback(() => {
    cancelRef.current = true
    setCancelRequested(true)
    const captchaResolver = captchaResolverRef.current
    captchaResolverRef.current = null
    captchaResolver?.(null)
    const sleepResolver = sleepResolverRef.current
    sleepResolverRef.current = null
    sleepResolver?.()
    setCaptcha(null)
    setCaptchaError(null)
  }, [])

  /** 提交验证码：只唤醒当前课程的验证码等待，由队列重试该门。 */
  const submitCaptcha = useCallback((code: string) => {
    const trimmed = code.trim()
    if (!trimmed) return
    const resolver = captchaResolverRef.current
    if (!resolver) return
    captchaResolverRef.current = null
    setCaptcha(null)
    setCaptchaError(null)
    setCaptchaSubmitting(true)
    resolver(trimmed)
  }, [])

  /** 取消验证码输入：等同停止后续提交，并兼容验证码图片尚在加载的情况。 */
  const cancelCaptcha = useCallback(() => {
    cancelRef.current = true
    setCancelRequested(true)
    const resolver = captchaResolverRef.current
    captchaResolverRef.current = null
    setCaptcha(null)
    setCaptchaError(null)
    setCaptchaSubmitting(false)
    resolver?.(null)
  }, [])

  /** 清空预检与结果；运行中不打断队列。 */
  const reset = useCallback(() => {
    if (runningRef.current) return
    setPreflight(null)
    setPreflightError(null)
    setResults([])
    setFinished(false)
    setNetworkError(false)
    setCurrentItem(null)
    setCaptcha(null)
    setCaptchaError(null)
  }, [])

  const start = useCallback(
    async (candidates: SelectPreflightItem[]) => {
      if (runningRef.current || candidates.length === 0) return

      runningRef.current = true
      cancelRef.current = false
      setCancelRequested(false)
      setIsRunning(true)
      setFinished(false)
      setNetworkError(false)
      setResults([])
      setCurrentItem(null)
      setCaptcha(null)
      setCaptchaError(null)
      setCaptchaSubmitting(false)
      setCaptchaLoading(false)

      const collected: OneClickSelectResult[] = []

      const sleep = (ms: number) =>
        new Promise<void>((resolve) => {
          const timer = window.setTimeout(() => {
            sleepResolverRef.current = null
            resolve()
          }, ms)
          sleepResolverRef.current = () => {
            window.clearTimeout(timer)
            sleepResolverRef.current = null
            resolve()
          }
        })

      /** 拉取验证码图片并暂停，等待用户提交或取消。 */
      const promptCaptcha = async (
        item: SelectPreflightItem,
        message?: string,
      ): Promise<string | null> => {
        setCaptchaSubmitting(false)
        setCaptchaError(message ?? null)
        setCaptchaLoading(true)
        setCaptcha({ item, image: null })
        try {
          const res = await fetchSelectCaptcha()
          if (cancelRef.current) return null
          const image = res.success && res.data?.captcha ? res.data.captcha : null
          setCaptcha({ item, image })
          if (!image) setCaptchaError('验证码图片加载失败，请取消后重新开始')
        } catch (error) {
          if (cancelRef.current) return null
          setCaptcha({ item, image: null })
          setCaptchaError(error instanceof Error ? error.message : '验证码图片加载失败')
        } finally {
          setCaptchaLoading(false)
        }
        if (cancelRef.current) return null
        return new Promise<string | null>((resolve) => {
          captchaResolverRef.current = resolve
        })
      }

      try {
        for (let index = 0; index < candidates.length; index += 1) {
          if (cancelRef.current) break
          const item = candidates[index]
          setCurrentItem(item)

          let outcome: OneClickSelectResult | null = null
          let stopQueue = false
          let captchaAttempts = 0

          try {
            let res = await batchSelectCourses([
              { course_code: item.course_code, seq_code: item.seq_code },
            ])

            for (;;) {
              const first = res.success ? res.data?.results?.[0] : undefined
              if (!first) {
                throw new Error(res.error || '选课请求失败')
              }

              if (first.need_captcha) {
                if (cancelRef.current) {
                  outcome = toResult(item, false, '已取消，未提交验证码')
                  stopQueue = true
                  break
                }
                captchaAttempts += 1
                const code = await promptCaptcha(
                  item,
                  captchaAttempts > 1 ? '验证码错误或已过期，请重新输入' : undefined,
                )
                if (code === null) {
                  outcome = toResult(item, false, '已取消验证码输入，该门未提交')
                  stopQueue = true
                  break
                }
                if (cancelRef.current) {
                  stopQueue = true
                  break
                }
                res = await batchSelectCourses(
                  [{ course_code: item.course_code, seq_code: item.seq_code }],
                  code,
                )
                continue
              }

              outcome = toResult(item, first.success, first.message || '未知结果')
              break
            }
          } catch (error) {
            outcome = toResult(
              item,
              false,
              error instanceof Error ? error.message : '网络异常，提交失败',
            )
            stopQueue = true
            setNetworkError(true)
          }

          setCaptchaSubmitting(false)
          if (outcome) {
            collected.push(outcome)
            setResults([...collected])
          }
          if (stopQueue || cancelRef.current) break

          setCurrentItem(null)
          if (index < candidates.length - 1) {
            await sleep(randomInterval())
          }
        }
      } finally {
        setResults([...collected])
        setIsRunning(false)
        setFinished(true)
        setCurrentItem(null)
        setCaptcha(null)
        setCaptchaError(null)
        setCaptchaSubmitting(false)
        setCaptchaLoading(false)
        runningRef.current = false
        invalidateAfterSelect()
      }
    },
    [invalidateAfterSelect],
  )

  // 组件卸载时停止队列，避免后台继续提交。
  useEffect(() => {
    return () => {
      cancelRef.current = true
      const captchaResolver = captchaResolverRef.current
      captchaResolverRef.current = null
      captchaResolver?.(null)
      const sleepResolver = sleepResolverRef.current
      sleepResolverRef.current = null
      sleepResolver?.()
    }
  }, [])

  return {
    preflight,
    preflightLoading,
    preflightError,
    isRunning,
    cancelRequested,
    finished,
    networkError,
    currentItem,
    results,
    captcha,
    captchaLoading,
    captchaSubmitting,
    captchaError,
    runPreflight,
    start,
    cancel,
    submitCaptcha,
    cancelCaptcha,
    reset,
  }
}

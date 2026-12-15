/**
 * AI 上游设置与对话 Hook（任务 006 s5）
 *
 * - 上游设置：列表 query 与 CRUD/启用/测试连接 mutation。
 * - 对话：用 reducer 维护 SSE 流状态（start/delta/tool_call/tool_result/
 *   ask_user/done/error），消息与工具卡按发生顺序排入同一时间线。
 * - API Key 只随请求体提交，绝不在前端持久层或 state 中保存。
 */

import { useCallback, useReducer, useRef } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  activateAiProvider,
  answerAiQuestion,
  createAiProvider,
  deleteAiProvider,
  fetchAiProviders,
  resetAiConversation,
  streamAiChat,
  testAiProvider,
  updateAiProvider,
  type AiAskUserData,
  type AiProviderTestRequest,
  type AiStartData,
  type AiToolResultData,
  type AskUserAnswer,
} from '../api/client'

type Envelope<T> = { success: boolean; data?: T; error?: string }

function unwrap<T>(res: Envelope<T>, fallback: string): T {
  if (!res.success || res.data === undefined || res.data === null) {
    throw new Error(res.error || fallback)
  }
  return res.data
}

// ── 上游设置 ─────────────────────────────────────────────

export function useAiProviders() {
  return useQuery({
    queryKey: ['aiProviders'],
    queryFn: async () => unwrap(await fetchAiProviders(), '获取 AI 上游失败'),
    retry: 1,
  })
}

function useInvalidateProviders() {
  const queryClient = useQueryClient()
  return useCallback(() => {
    queryClient.invalidateQueries({ queryKey: ['aiProviders'] })
  }, [queryClient])
}

export function useCreateAiProvider() {
  const invalidate = useInvalidateProviders()
  return useMutation({
    mutationFn: async (body: { name: string; base_url: string; model: string; api_key?: string }) =>
      unwrap(await createAiProvider(body), '新建 AI 上游失败'),
    onSuccess: () => invalidate(),
  })
}

export function useUpdateAiProvider() {
  const invalidate = useInvalidateProviders()
  return useMutation({
    mutationFn: async (vars: {
      providerId: string
      body: { name?: string; base_url?: string; model?: string; api_key?: string }
    }) => unwrap(await updateAiProvider(vars.providerId, vars.body), '更新 AI 上游失败'),
    onSuccess: () => invalidate(),
  })
}

export function useDeleteAiProvider() {
  const invalidate = useInvalidateProviders()
  return useMutation({
    mutationFn: async (providerId: string) =>
      unwrap(await deleteAiProvider(providerId), '删除 AI 上游失败'),
    onSuccess: () => invalidate(),
  })
}

export function useActivateAiProvider() {
  const invalidate = useInvalidateProviders()
  return useMutation({
    mutationFn: async (providerId: string) =>
      unwrap(await activateAiProvider(providerId), '启用 AI 上游失败'),
    onSuccess: () => invalidate(),
  })
}

export function useTestAiProvider() {
  return useMutation({
    mutationFn: async (body: AiProviderTestRequest) =>
      unwrap(await testAiProvider(body), '测试连接失败'),
  })
}

// ── 对话状态机 ────────────────────────────────────────────

export interface AiChatMessageItem {
  kind: 'message'
  id: string
  role: 'user' | 'assistant'
  content: string
}

export type AiToolStatus = 'running' | 'done'

export interface AiToolItem {
  kind: 'tool'
  id: string
  name: string
  args: unknown
  result: unknown
  status: AiToolStatus
}

export type AiTimelineItem = AiChatMessageItem | AiToolItem

export interface AiChatState {
  seq: number
  conversationId: string | null
  provider: string | null
  model: string | null
  activePlanId: string | null
  timeline: AiTimelineItem[]
  streamId: string | null
  pending: AiAskUserData | null
  streaming: boolean
  error: string | null
}

const INITIAL_STATE: AiChatState = {
  seq: 0,
  conversationId: null,
  provider: null,
  model: null,
  activePlanId: null,
  timeline: [],
  streamId: null,
  pending: null,
  streaming: false,
  error: null,
}

type ChatAction =
  | { type: 'user'; text: string }
  | { type: 'answer_started'; text: string }
  | { type: 'event'; name: string; data: unknown }
  | { type: 'local_error'; message: string }
  | { type: 'stream_ended' }
  | { type: 'reset' }

function extractPlanId(result: unknown): string | null {
  if (!result || typeof result !== 'object') return null
  const value = (result as Record<string, unknown>).plan_id
  return typeof value === 'string' && value ? value : null
}

function appendDelta(state: AiChatState, content: string): AiChatState {
  if (!content) return state
  if (state.streamId) {
    return {
      ...state,
      timeline: state.timeline.map((item) =>
        item.kind === 'message' && item.id === state.streamId
          ? { ...item, content: item.content + content }
          : item,
      ),
    }
  }
  const id = `a${state.seq}`
  return {
    ...state,
    seq: state.seq + 1,
    streamId: id,
    timeline: [
      ...state.timeline,
      { kind: 'message', id, role: 'assistant', content },
    ],
  }
}

function handleEvent(state: AiChatState, name: string, data: unknown): AiChatState {
  switch (name) {
    case 'start': {
      const start = data as AiStartData
      return {
        ...state,
        conversationId: start?.conversation_id || state.conversationId,
        provider: start?.provider || state.provider,
        model: start?.model || state.model,
        activePlanId: start?.active_plan_id ?? state.activePlanId,
        streaming: true,
        error: null,
      }
    }
    case 'delta': {
      const delta = data as { content?: string }
      return appendDelta(state, typeof delta?.content === 'string' ? delta.content : '')
    }
    case 'tool_call': {
      const call = data as { id?: string; name?: string; arguments?: unknown }
      if (!call?.id || !call.name) return state
      // ask_user 用专门的问答卡片呈现，不重复生成工具卡。
      if (call.name === 'ask_user') return { ...state, streamId: null }
      return {
        ...state,
        streamId: null,
        timeline: [
          ...state.timeline,
          {
            kind: 'tool',
            id: call.id,
            name: call.name,
            args: call.arguments,
            result: undefined,
            status: 'running',
          },
        ],
      }
    }
    case 'tool_result': {
      const result = data as AiToolResultData
      if (!result?.id) return state
      if (result.name === 'ask_user') return { ...state, streamId: null }
      const planId =
        result.name?.startsWith('plan_') ? extractPlanId(result.result) : null
      // 删除当前计划后后端会清空 active_plan_id，前端同步置空。
      const activePlanId =
        result.name === 'plan_delete' && planId === state.activePlanId
          ? null
          : planId ?? state.activePlanId
      return {
        ...state,
        streamId: null,
        activePlanId,
        timeline: state.timeline.map((item) =>
          item.kind === 'tool' && item.id === result.id
            ? { ...item, result: result.result, status: 'done' }
            : item,
        ),
      }
    }
    case 'ask_user': {
      const question = data as AiAskUserData
      if (!question?.tool_call_id) return state
      return {
        ...state,
        pending: question,
        streaming: false,
        streamId: null,
      }
    }
    case 'done':
      return { ...state, streaming: false, streamId: null, pending: null }
    case 'error': {
      const error = data as { message?: string }
      return {
        ...state,
        streaming: false,
        streamId: null,
        error: error?.message || 'AI 对话失败',
      }
    }
    default:
      return state
  }
}

function reducer(state: AiChatState, action: ChatAction): AiChatState {
  switch (action.type) {
    case 'user':
      return {
        ...state,
        seq: state.seq + 1,
        streaming: true,
        error: null,
        timeline: [
          ...state.timeline,
          { kind: 'message', id: `u${state.seq}`, role: 'user', content: action.text },
        ],
      }
    case 'answer_started':
      return {
        ...state,
        seq: state.seq + 1,
        streaming: true,
        error: null,
        pending: null,
        streamId: null,
        timeline: [
          ...state.timeline,
          { kind: 'message', id: `u${state.seq}`, role: 'user', content: action.text },
        ],
      }
    case 'event':
      return handleEvent(state, action.name, action.data)
    case 'local_error':
      return { ...state, streaming: false, error: action.message }
    case 'stream_ended':
      return state.streaming ? { ...state, streaming: false, streamId: null } : state
    case 'reset':
      return INITIAL_STATE
    default:
      return state
  }
}

export function useAiChat() {
  const [state, dispatch] = useReducer(reducer, INITIAL_STATE)
  const queryClient = useQueryClient()
  const abortRef = useRef<AbortController | null>(null)
  const busyRef = useRef(false)
  const conversationRef = useRef<string | null>(null)

  const invalidatePlanData = useCallback(() => {
    queryClient.invalidateQueries({ queryKey: ['plans'] })
    queryClient.invalidateQueries({ queryKey: ['plan'] })
    queryClient.invalidateQueries({ queryKey: ['planAnalysis'] })
    queryClient.invalidateQueries({ queryKey: ['planVersions'] })
  }, [queryClient])

  const handleEvent = useCallback(
    (name: string, data: unknown) => {
      if (name === 'start') {
        const start = data as AiStartData
        if (start?.conversation_id) conversationRef.current = start.conversation_id
      } else if (name === 'tool_result') {
        const result = data as AiToolResultData
        if (typeof result?.name === 'string' && result.name.startsWith('plan_')) {
          invalidatePlanData()
        }
      }
      dispatch({ type: 'event', name, data })
    },
    [invalidatePlanData],
  )

  const runStream = useCallback(async (task: Promise<void>) => {
    try {
      await task
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') return
      dispatch({
        type: 'local_error',
        message: error instanceof Error ? error.message : 'AI 对话失败',
      })
    } finally {
      busyRef.current = false
      abortRef.current = null
      dispatch({ type: 'stream_ended' })
    }
  }, [])

  const send = useCallback(
    (text: string) => {
      const message = text.trim()
      if (!message || busyRef.current) return
      busyRef.current = true
      dispatch({ type: 'user', text: message })
      const controller = new AbortController()
      abortRef.current = controller
      void runStream(
        streamAiChat(
          { conversation_id: conversationRef.current ?? undefined, message },
          handleEvent,
          controller.signal,
        ),
      )
    },
    [handleEvent, runStream],
  )

  const answer = useCallback(
    (value: AskUserAnswer, displayText: string) => {
      const conversationId = conversationRef.current
      if (!conversationId || busyRef.current) return
      busyRef.current = true
      dispatch({ type: 'answer_started', text: displayText })
      const controller = new AbortController()
      abortRef.current = controller
      void runStream(
        answerAiQuestion(conversationId, value, handleEvent, controller.signal),
      )
    },
    [handleEvent, runStream],
  )

  const stop = useCallback(() => {
    abortRef.current?.abort()
  }, [])

  const reset = useCallback(async () => {
    const conversationId = conversationRef.current
    abortRef.current?.abort()
    if (conversationId) {
      try {
        await resetAiConversation(conversationId)
      } catch {
        // 会话可能已被服务端清理，重置本地状态即可。
      }
    }
    conversationRef.current = null
    busyRef.current = false
    dispatch({ type: 'reset' })
  }, [])

  return { state, send, answer, reset, stop }
}

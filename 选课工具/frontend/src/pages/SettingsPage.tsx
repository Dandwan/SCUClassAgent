/**
 * AI 上游设置页（任务 006 s5）
 *
 * - 管理多个 OpenAI 兼容上游（名称、base_url、模型、API Key）。
 * - 可新增/编辑/删除/启用其一，并做最小 chat/tools 连接测试。
 * - API Key 保存后只显示「已保存」，绝不回显；前端不持久化 Key。
 */

import { useMemo, useState } from 'react'
import type { CSSProperties, FormEvent } from 'react'
import { Link } from 'react-router-dom'
import {
  useActivateAiProvider,
  useAiProviders,
  useCreateAiProvider,
  useDeleteAiProvider,
  useTestAiProvider,
  useUpdateAiProvider,
} from '../hooks/useAi'
import type { AiProvider, AiProviderTestResult } from '../api/client'

const CARD: CSSProperties = {
  border: '1px solid #e0e0e0',
  borderRadius: 8,
  padding: 16,
  background: '#fff',
  display: 'flex',
  flexDirection: 'column',
  gap: 10,
}

const INPUT: CSSProperties = {
  padding: '6px 8px',
  border: '1px solid #ccc',
  borderRadius: 4,
  fontSize: 13,
  width: '100%',
  boxSizing: 'border-box',
}

const LABEL: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: 4,
  fontSize: 12,
  color: '#555',
  flex: '1 1 200px',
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

const MUTED: CSSProperties = { color: '#888', fontSize: 12, lineHeight: 1.5 }

const BADGE: CSSProperties = {
  display: 'inline-block',
  fontSize: 11,
  borderRadius: 3,
  padding: '1px 6px',
  marginRight: 6,
}

interface FormState {
  name: string
  base_url: string
  model: string
  api_key: string
}

const EMPTY_FORM: FormState = { name: '', base_url: '', model: '', api_key: '' }

function TestResultLine({
  result,
  loading,
}: {
  result?: AiProviderTestResult
  loading: boolean
}) {
  if (loading) return <span style={{ fontSize: 12, color: '#e8710a' }}>测试中…</span>
  if (!result) return null
  const ok = result.ok && result.supports_tools
  const color = ok ? '#2e7d32' : result.ok ? '#b26a00' : '#c62828'
  return (
    <span style={{ fontSize: 12, color }}>
      {result.message}
      {result.latency_ms ? `（${result.latency_ms} ms）` : ''}
    </span>
  )
}

export default function SettingsPage() {
  const providersQuery = useAiProviders()
  const providers = useMemo(() => providersQuery.data ?? [], [providersQuery.data])
  const createMutation = useCreateAiProvider()
  const updateMutation = useUpdateAiProvider()
  const deleteMutation = useDeleteAiProvider()
  const activateMutation = useActivateAiProvider()
  const testMutation = useTestAiProvider()

  const [form, setForm] = useState<FormState>(EMPTY_FORM)
  const [editingId, setEditingId] = useState<string | null>(null)
  const [message, setMessage] = useState<{ kind: 'error' | 'info'; text: string } | null>(null)
  const [testResults, setTestResults] = useState<Record<string, AiProviderTestResult>>({})
  const [testingId, setTestingId] = useState<string | null>(null)

  const editing = editingId ? providers.find((item) => item.id === editingId) ?? null : null
  const busy =
    createMutation.isPending ||
    updateMutation.isPending ||
    deleteMutation.isPending ||
    activateMutation.isPending

  const showError = (error: unknown, fallback: string) => {
    setMessage({ kind: 'error', text: error instanceof Error ? error.message : fallback })
  }

  const startCreate = () => {
    setEditingId(null)
    setForm(EMPTY_FORM)
  }

  const startEdit = (provider: AiProvider) => {
    setEditingId(provider.id)
    setForm({
      name: provider.name,
      base_url: provider.base_url,
      model: provider.model,
      api_key: '',
    })
    setMessage(null)
  }

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault()
    const name = form.name.trim()
    const baseUrl = form.base_url.trim()
    const model = form.model.trim()
    const apiKey = form.api_key.trim()
    if (!name || !baseUrl || !model) {
      setMessage({ kind: 'error', text: '名称、base_url 与模型不能为空' })
      return
    }
    try {
      if (editingId) {
        await updateMutation.mutateAsync({
          providerId: editingId,
          body: {
            name,
            base_url: baseUrl,
            model,
            ...(apiKey ? { api_key: apiKey } : {}),
          },
        })
      } else {
        await createMutation.mutateAsync({
          name,
          base_url: baseUrl,
          model,
          ...(apiKey ? { api_key: apiKey } : {}),
        })
      }
      setForm(EMPTY_FORM)
      setEditingId(null)
      setMessage({
        kind: 'info',
        text: editingId ? '已更新上游配置（Key 输入框已清空，不再回显）' : '已保存上游配置',
      })
    } catch (error) {
      showError(error, '保存 AI 上游失败')
    }
  }

  const handleDelete = async (provider: AiProvider) => {
    if (!window.confirm(`确定删除上游「${provider.name}」？`)) return
    try {
      await deleteMutation.mutateAsync(provider.id)
      setTestResults((prev) => {
        const next = { ...prev }
        delete next[provider.id]
        return next
      })
      if (editingId === provider.id) {
        setEditingId(null)
        setForm(EMPTY_FORM)
      }
      setMessage({ kind: 'info', text: `已删除「${provider.name}」` })
    } catch (error) {
      showError(error, '删除 AI 上游失败')
    }
  }

  const handleActivate = async (provider: AiProvider) => {
    try {
      await activateMutation.mutateAsync(provider.id)
      setMessage({ kind: 'info', text: `已启用「${provider.name}」` })
    } catch (error) {
      showError(error, '启用 AI 上游失败')
    }
  }

  const handleTest = async (provider: AiProvider) => {
    setTestingId(provider.id)
    setMessage(null)
    try {
      const result = await testMutation.mutateAsync({ provider_id: provider.id })
      setTestResults((prev) => ({ ...prev, [provider.id]: result }))
    } catch (error) {
      showError(error, '测试连接失败')
    } finally {
      setTestingId(null)
    }
  }

  const messageStyle: CSSProperties = message?.kind === 'error'
    ? { padding: '8px 12px', borderRadius: 6, background: '#fdecea', color: '#c62828', fontSize: 13 }
    : { padding: '8px 12px', borderRadius: 6, background: '#e8f5e9', color: '#2e7d32', fontSize: 13 }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
        <div>
          <h2 style={{ margin: 0, fontSize: 22 }}>AI 上游设置</h2>
          <div style={MUTED}>管理 OpenAI 兼容上游；同一时间只启用一个，供 AI 选课助手使用。</div>
        </div>
        <Link to="/plans" style={{ fontSize: 13, color: '#1a73e8' }}>← 返回模拟课表</Link>
      </div>

      {message && <div style={messageStyle}>{message.text}</div>}

      <div style={{ ...CARD, background: '#fff8e1', borderColor: '#ffe082' }}>
        <div style={{ fontSize: 13, fontWeight: 600, color: '#7b5e00' }}>密钥安全说明</div>
        <div style={{ fontSize: 12, color: '#7b5e00', lineHeight: 1.6 }}>
          API Key 由后端使用本机主密钥加密后保存在项目外的配置目录，页面与接口都不会回显明文。
          测试用 Key 不应写入代码、文档或提交历史。AI 仅调用原生 tools；不支持 tools 的上游会在测试与对话时明确报错。
        </div>
      </div>

      {/* 上游列表 */}
      <div style={CARD}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
          <h3 style={{ margin: 0, fontSize: 17 }}>已配置上游</h3>
          <button type="button" style={BUTTON_GHOST} onClick={startCreate} disabled={busy}>
            新增上游
          </button>
        </div>

        {providersQuery.isLoading && <div style={MUTED}>加载中…</div>}
        {providersQuery.error && (
          <div style={{ color: '#c62828', fontSize: 13 }}>
            {providersQuery.error instanceof Error ? providersQuery.error.message : '加载上游失败'}
          </div>
        )}
        {!providersQuery.isLoading && providers.length === 0 && (
          <div style={{ ...MUTED, padding: '16px 0' }}>还没有配置任何上游，请在下方新增。</div>
        )}

        {providers.map((provider) => (
          <div
            key={provider.id}
            style={{
              border: '1px solid #eee',
              borderRadius: 6,
              padding: 12,
              display: 'flex',
              flexDirection: 'column',
              gap: 6,
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <span style={{ fontWeight: 600, fontSize: 14 }}>{provider.name}</span>
              {provider.enabled && (
                <span style={{ ...BADGE, background: '#e8f5e9', color: '#2e7d32' }}>已启用</span>
              )}
              <span style={{ ...BADGE, background: provider.has_api_key ? '#e3f2fd' : '#f5f5f5', color: provider.has_api_key ? '#0d47a1' : '#888' }}>
                {provider.has_api_key ? 'Key 已保存' : '未保存 Key'}
              </span>
              <div style={{ marginLeft: 'auto', display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                {!provider.enabled && (
                  <button type="button" style={BUTTON_GHOST} onClick={() => handleActivate(provider)} disabled={busy}>
                    启用
                  </button>
                )}
                <button type="button" style={BUTTON_GHOST} onClick={() => startEdit(provider)} disabled={busy}>
                  编辑
                </button>
                <button
                  type="button"
                  style={BUTTON_GHOST}
                  onClick={() => handleTest(provider)}
                  disabled={testingId !== null || !provider.has_api_key}
                  title={provider.has_api_key ? '做一次最小 chat/tools 探测' : '请先保存 API Key'}
                >
                  测试连接
                </button>
                <button type="button" style={BUTTON_DANGER} onClick={() => handleDelete(provider)} disabled={busy}>
                  删除
                </button>
              </div>
            </div>
            <div style={MUTED}>
              模型 {provider.model} · {provider.base_url}
            </div>
            <TestResultLine result={testResults[provider.id]} loading={testingId === provider.id} />
          </div>
        ))}
      </div>

      {/* 新增 / 编辑表单 */}
      <form style={CARD} onSubmit={handleSubmit}>
        <h3 style={{ margin: 0, fontSize: 17 }}>{editing ? `编辑「${editing.name}」` : '新增上游'}</h3>
        <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
          <label style={LABEL}>
            名称
            <input
              style={INPUT}
              value={form.name}
              onChange={(event) => setForm({ ...form, name: event.target.value })}
              placeholder="如：DeepSeek"
            />
          </label>
          <label style={LABEL}>
            Base URL
            <input
              style={INPUT}
              value={form.base_url}
              onChange={(event) => setForm({ ...form, base_url: event.target.value })}
              placeholder="https://api.deepseek.com（不带 /chat/completions）"
            />
          </label>
          <label style={LABEL}>
            模型
            <input
              style={INPUT}
              value={form.model}
              onChange={(event) => setForm({ ...form, model: event.target.value })}
              placeholder="deepseek-chat"
            />
          </label>
        </div>
        <label style={LABEL}>
          API Key
          <input
            style={INPUT}
            type="password"
            autoComplete="off"
            value={form.api_key}
            onChange={(event) => setForm({ ...form, api_key: event.target.value })}
            placeholder={
              editing?.has_api_key
                ? '已保存 Key，留空则不修改'
                : '粘贴 API Key（保存后不再回显）'
            }
          />
        </label>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <button type="submit" style={BUTTON} disabled={busy}>
            {editing ? '保存修改' : '保存上游'}
          </button>
          {editing && (
            <button type="button" style={BUTTON_GHOST} onClick={startCreate} disabled={busy}>
              取消编辑
            </button>
          )}
        </div>
        <div style={MUTED}>
          Key 只会提交给本机后端加密保存；测试连接不会把 Key 写入日志或返回给页面。
        </div>
      </form>
    </div>
  )
}

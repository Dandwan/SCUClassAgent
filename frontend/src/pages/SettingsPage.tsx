/**
 * 设置页（任务 006 s5 / 任务 010 s6）
 *
 * 四个页签：
 * - AI 上游：保留多上游 CRUD、启用与最小 chat/tools 连接测试；Key 保存后只显示「已保存」。
 * - 模拟课表分析：编辑 12 节作息、换校区用时、睡眠+洗漱与午觉阈值；
 *   保存时以服务端最新设置为底，只覆盖本表单字段，避免覆盖基本要求。
 * - 评价数据：读取真实状态，支持 zip 导入、启用/停用、删除与错误提示；
 *   变更后失效评价相关查询，课程卡徽标与教师入口随之更新。
 * - 网络访问：局域网访问开关（默认关），切换同一端口的监听地址并提示风险。
 *
 * URL query `?tab=ai|plan|ratings|network` 可定位页签；点击页签时同步 URL。
 */

import { useEffect, useMemo, useRef, useState } from 'react'
import type { ChangeEvent, FormEvent } from 'react'
import { useSearchParams } from 'react-router-dom'
import {
  useActivateAiProvider,
  useAiProviders,
  useCreateAiProvider,
  useDeleteAiProvider,
  useTestAiProvider,
  useUpdateAiProvider,
} from '../hooks/useAi'
import { usePlanSettings, useUpdatePlanSettings } from '../hooks/usePlans'
import {
  useDeleteRatings,
  useImportRatings,
  useRatingsStatus,
  useToggleRatings,
} from '../hooks/useRatings'
import {
  clearLocalData,
  fetchNetworkSettings,
  fetchStorageInfo,
  openDataDir,
  updateNetworkSettings,
} from '../api/client'
import type {
  AiProvider,
  AiProviderTestResult,
  NetworkSettings,
  PeriodTime,
  PlanSettings,
  StorageInfo,
} from '../api/client'

// ── 页签 ───────────────────────────────────────────────────

type SettingsTab = 'ai' | 'plan' | 'ratings' | 'network' | 'data'

const SETTINGS_TABS: { id: SettingsTab; label: string }[] = [
  { id: 'ai', label: 'AI 上游' },
  { id: 'plan', label: '模拟课表分析' },
  { id: 'ratings', label: '评价数据' },
  { id: 'network', label: '网络访问' },
  { id: 'data', label: '本地数据' },
]

function isSettingsTab(value: string | null): value is SettingsTab {
  return (
    value === 'ai' ||
    value === 'plan' ||
    value === 'ratings' ||
    value === 'network' ||
    value === 'data'
  )
}

/** 可读错误文案，不暴露内部堆栈。 */
function errorText(error: unknown, fallback: string): string {
  return error instanceof Error && error.message ? error.message : fallback
}

// ── 分析设置默认值（与后端 config.py 的四川大学默认作息一致）────

const DEFAULT_PERIODS: PeriodTime[] = [
  { period: 1, start: '08:15', end: '09:00' },
  { period: 2, start: '09:10', end: '09:55' },
  { period: 3, start: '10:15', end: '11:00' },
  { period: 4, start: '11:10', end: '11:55' },
  { period: 5, start: '13:50', end: '14:35' },
  { period: 6, start: '14:45', end: '15:30' },
  { period: 7, start: '15:40', end: '16:25' },
  { period: 8, start: '16:45', end: '17:30' },
  { period: 9, start: '17:40', end: '18:25' },
  { period: 10, start: '19:20', end: '20:05' },
  { period: 11, start: '20:15', end: '21:00' },
  { period: 12, start: '21:10', end: '21:55' },
]

function toNumber(value: string, fallback = 0): number {
  const parsed = Number(value)
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback
}

function providerInitial(provider: AiProvider): string {
  const trimmed = provider.name.trim()
  return trimmed ? trimmed.charAt(0).toUpperCase() : 'AI'
}

function formatRatingsCount(value: number | null | undefined): string {
  return Number(value ?? 0).toLocaleString('zh-CN')
}

function formatRatingsDate(value: string | null | undefined): string {
  if (!value) return '未知'
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return value.slice(0, 10)
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${date.getFullYear()}-${month}-${day}`
}

// ── 页面 ───────────────────────────────────────────────────

export default function SettingsPage() {
  const [searchParams, setSearchParams] = useSearchParams()
  const tabParam = searchParams.get('tab')
  const activeTab: SettingsTab = isSettingsTab(tabParam) ? tabParam : 'ai'

  const selectTab = (tab: SettingsTab) => {
    if (tab === activeTab) return
    setSearchParams({ tab }, { replace: true })
  }

  return (
    <div className="settings-page">
      <div className="page-head">
        <div>
          <p className="overline">设置</p>
          <h1>设置</h1>
          <p className="lede">管理 AI 上游，以及模拟课表使用的作息与分析参数。</p>
        </div>
      </div>

      <div className="segmented settings-tabs" role="tablist" aria-label="设置页签">
        {SETTINGS_TABS.map((tab) => (
          <button
            key={tab.id}
            type="button"
            role="tab"
            aria-selected={activeTab === tab.id}
            className={activeTab === tab.id ? 'active' : undefined}
            onClick={() => selectTab(tab.id)}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {activeTab === 'ai' && <AiUpstreamPanel />}
      {activeTab === 'plan' && <PlanAnalysisPanel />}
      {activeTab === 'ratings' && <RatingsDataPanel />}
      {activeTab === 'network' && <NetworkPanel />}
      {activeTab === 'data' && <LocalDataPanel />}
    </div>
  )
}

// ── 网络访问页签（任务 012 s10）──────────────────────────────

type NetworkFeedback = { kind: 'success' | 'error'; text: string } | null

function NetworkPanel() {
  const [settings, setSettings] = useState<NetworkSettings | null>(null)
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [feedback, setFeedback] = useState<NetworkFeedback>(null)

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    fetchNetworkSettings()
      .then((value) => {
        if (!cancelled) setSettings(value)
      })
      .catch((error: unknown) => {
        if (!cancelled) {
          setFeedback({
            kind: 'error',
            text: `读取网络设置失败：${error instanceof Error ? error.message : '未知错误'}`,
          })
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [])

  const handleToggle = async (next: boolean) => {
    setSaving(true)
    setFeedback(null)
    try {
      const value = await updateNetworkSettings(next)
      setSettings(value)
      setFeedback({
        kind: 'success',
        text: value.lanAccess
          ? '已开启局域网访问，同一网段的设备可用当前主机地址访问；请确认网络环境可信。'
          : '已关闭局域网访问，仅本机可访问。',
      })
    } catch (error) {
      setFeedback({
        kind: 'error',
        text: `切换失败：${error instanceof Error ? error.message : '未知错误'}`,
      })
    } finally {
      setSaving(false)
    }
  }

  return (
    <section>
      <div className="section-head">
        <div>
          <h2>网络访问</h2>
          <p className="card-sub">控制 WebUI 是否允许同一网段的其它设备访问。</p>
        </div>
      </div>

      <section className="card">
        <div className="card-head">
          <div>
            <h2>允许局域网访问</h2>
            <p className="card-sub">
              默认仅监听本机（127.0.0.1）。开启后服务会改为监听 0.0.0.0，
              同一网段的设备可通过本机局域网 IP 访问。
            </p>
          </div>
          <label className="switch">
            <input
              type="checkbox"
              checked={Boolean(settings?.lanAccess)}
              disabled={loading || saving}
              onChange={(event) => void handleToggle(event.target.checked)}
            />
            {saving ? '切换中…' : settings?.lanAccess ? '已开启' : '已关闭'}
          </label>
        </div>

        {loading && <div className="empty-state">读取网络设置中…</div>}

        {feedback && (
          <div className={`banner ${feedback.kind === 'error' ? 'error' : 'success'}`}>
            <span>{feedback.text}</span>
          </div>
        )}

        <div className="security-banner">
          <svg viewBox="0 0 24 24" className="icon" aria-hidden="true">
            <path d="M12 3l7 3v5c0 4.4-3 8.4-7 10-4-1.6-7-5.6-7-10V6z" />
            <path d="M9.5 12l1.8 1.8 3.4-3.6" />
          </svg>
          <div>
            <strong>仅在可信网络下开启</strong>
            <span>
              开启后同一网段内的设备可能访问登录页与已登录会话。切换会即时重绑端口；
              失败时自动回滚为原监听地址。
            </span>
          </div>
        </div>

        <p className="note">
          修改后服务监听地址会立即变化；若通过局域网地址访问，请刷新页面重新连接。
        </p>
      </section>
    </section>
  )
}

// ── 本地数据页签（任务 013 s2）────────────────────────────────

type DataFeedback = { kind: 'success' | 'error'; text: string } | null

/** 清空本地数据的范围说明；与实际数据目录内容保持一致。 */
const LOCAL_DATA_SCOPES = [
  '模拟课表与版本历史',
  '课程缓存',
  '教务登录会话',
  '已保存的账号凭据',
  'AI 上游配置与主密钥',
  '教师评价库',
  '应用设置（含局域网访问开关）',
]

function LocalDataPanel() {
  const [info, setInfo] = useState<StorageInfo | null>(null)
  const [loading, setLoading] = useState(true)
  const [opening, setOpening] = useState(false)
  const [clearing, setClearing] = useState(false)
  const [confirmOpen, setConfirmOpen] = useState(false)
  const [feedback, setFeedback] = useState<DataFeedback>(null)
  const [modalError, setModalError] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    fetchStorageInfo()
      .then((value) => {
        if (!cancelled) setInfo(value)
      })
      .catch((error: unknown) => {
        if (!cancelled) {
          setFeedback({
            kind: 'error',
            text: `读取本地数据目录失败：${errorText(error, '未知错误')}`,
          })
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [])

  const handleOpen = async () => {
    setOpening(true)
    setFeedback(null)
    try {
      await openDataDir()
      setFeedback({
        kind: 'success',
        text: '已调用系统文件管理器打开数据目录。',
      })
    } catch (error) {
      setFeedback({
        kind: 'error',
        text: `打开失败：${errorText(error, '未知错误')}`,
      })
    } finally {
      setOpening(false)
    }
  }

  const handleClear = async () => {
    setClearing(true)
    setModalError(null)
    try {
      await clearLocalData()
      setConfirmOpen(false)
      setFeedback({
        kind: 'success',
        text: '已清空本地数据，请重启应用以完成重置。',
      })
    } catch (error) {
      setModalError(errorText(error, '清空本地数据失败'))
    } finally {
      setClearing(false)
    }
  }

  const tagText = loading ? '读取中' : info ? '可用' : '读取失败'
  const tagClass = info ? 'tag success' : 'tag'

  return (
    <section>
      <div className="section-head">
        <div>
          <h2>本地数据</h2>
          <p className="card-sub">
            所有运行数据都保存在本机应用数据目录，不写入安装目录或项目目录。
          </p>
        </div>
      </div>

      <section className="card">
        <div className="card-head">
          <div>
            <h2>数据目录</h2>
            <p className="card-sub">
              模拟课表、会话、缓存、凭据、AI 配置与评价库都位于此目录。
            </p>
          </div>
          <span className={tagClass}>{tagText}</span>
        </div>

        {loading ? (
          <div className="empty-state">读取数据目录中…</div>
        ) : info ? (
          <code className="data-dir-path">{info.dataDir}</code>
        ) : null}

        {feedback && (
          <div className={`banner ${feedback.kind === 'error' ? 'error' : 'success'}`}>
            <span>{feedback.text}</span>
          </div>
        )}

        <div className="data-actions">
          <button
            type="button"
            className="btn tonal sm"
            disabled={loading || opening || !info}
            onClick={() => void handleOpen()}
          >
            {opening ? '打开中…' : '打开本地数据'}
          </button>
          <button
            type="button"
            className="btn danger sm"
            disabled={loading || clearing || !info}
            onClick={() => {
              setModalError(null)
              setConfirmOpen(true)
            }}
          >
            清空本地数据
          </button>
        </div>

        <p className="note">
          清空会删除数据目录下的全部条目并保留目录本身，操作不可撤销，完成后需要重启应用。
        </p>
      </section>

      {confirmOpen && (
        <>
          <div
            className="modal-scrim open"
            onClick={() => {
              if (!clearing) setConfirmOpen(false)
            }}
            aria-hidden="true"
          />
          <div
            className="modal open compact"
            role="dialog"
            aria-modal="true"
            aria-label="清空本地数据"
          >
            <div className="modal-head">
              <div>
                <p className="overline">不可撤销</p>
                <h2>清空本地数据</h2>
              </div>
              <button
                type="button"
                className="icon-btn"
                onClick={() => setConfirmOpen(false)}
                disabled={clearing}
                aria-label="关闭"
              >
                <svg viewBox="0 0 24 24" className="icon" aria-hidden="true">
                  <path d="M6 6l12 12M18 6L6 18" />
                </svg>
              </button>
            </div>
            <div className="modal-body">
              <div className="callout danger">
                将永久删除本机数据目录下的以下内容，无法恢复：
              </div>
              <ul className="data-clear-list">
                {LOCAL_DATA_SCOPES.map((scope) => (
                  <li key={scope}>{scope}</li>
                ))}
              </ul>
              <p className="note">
                清空后请重启应用；数据目录会保留并在下次使用时自动重建。
              </p>
              {modalError && <div className="callout danger">{modalError}</div>}
            </div>
            <div className="modal-foot">
              <button
                type="button"
                className="btn ghost"
                onClick={() => setConfirmOpen(false)}
                disabled={clearing}
              >
                取消
              </button>
              <button
                type="button"
                className="btn danger"
                onClick={() => void handleClear()}
                disabled={clearing}
              >
                {clearing ? '清空中…' : '确认清空'}
              </button>
            </div>
          </div>
        </>
      )}
    </section>
  )
}

// ── AI 上游页签 ────────────────────────────────────────────

interface ProviderFormState {
  name: string
  base_url: string
  model: string
  api_key: string
}

const EMPTY_PROVIDER_FORM: ProviderFormState = {
  name: '',
  base_url: '',
  model: '',
  api_key: '',
}

function AiUpstreamPanel() {
  const providersQuery = useAiProviders()
  const providers = useMemo(() => providersQuery.data ?? [], [providersQuery.data])
  const createMutation = useCreateAiProvider()
  const updateMutation = useUpdateAiProvider()
  const deleteMutation = useDeleteAiProvider()
  const activateMutation = useActivateAiProvider()
  const testMutation = useTestAiProvider()

  const [form, setForm] = useState<ProviderFormState>(EMPTY_PROVIDER_FORM)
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
    setForm(EMPTY_PROVIDER_FORM)
    setMessage(null)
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
      setForm(EMPTY_PROVIDER_FORM)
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
        setForm(EMPTY_PROVIDER_FORM)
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

  return (
    <section>
      <div className="section-head">
        <div>
          <h2>AI 上游</h2>
          <p className="card-sub">OpenAI 兼容上游。API Key 由后端加密保存在本机，页面不会回显。</p>
        </div>
        <button type="button" className="btn primary" onClick={startCreate} disabled={busy}>
          新增上游
        </button>
      </div>

      {message && (
        <div className={`banner ${message.kind === 'error' ? 'error' : 'success'}`}>
          <span>{message.text}</span>
        </div>
      )}

      <div className="security-banner">
        <svg viewBox="0 0 24 24" className="icon" aria-hidden="true">
          <path d="M12 3l7 3v5c0 4.4-3 8.4-7 10-4-1.6-7-5.6-7-10V6z" />
          <path d="M9.5 12l1.8 1.8 3.4-3.6" />
        </svg>
        <div>
          <strong>Key 只以密文落盘</strong>
          <span>
            后端使用本机主密钥加密，接口只返回“已保存”。请勿把测试 Key 提交到代码或文档。
          </span>
        </div>
      </div>

      <div className="provider-list">
        {providersQuery.isLoading && <div className="empty-state">加载上游配置中…</div>}
        {providersQuery.error && (
          <div className="callout danger">
            {providersQuery.error instanceof Error
              ? providersQuery.error.message
              : '加载上游失败'}
          </div>
        )}
        {!providersQuery.isLoading && !providersQuery.error && providers.length === 0 && (
          <div className="empty-state">还没有配置任何上游，请在下方新增。</div>
        )}

        {providers.map((provider) => {
          const result = testResults[provider.id]
          const resultOk = result ? result.ok && result.supports_tools : false
          return (
            <section
              key={provider.id}
              className={`card provider-card${provider.enabled ? ' active' : ''}`}
            >
              <div className="provider-head">
                <span className={`provider-logo${provider.enabled ? '' : ' gray'}`}>
                  {providerInitial(provider)}
                </span>
                <div className="provider-title">
                  <div className="provider-name">
                    {provider.name}
                    <span className={`tag ${provider.enabled ? 'success' : ''}`}>
                      {provider.enabled ? '已启用' : '未启用'}
                    </span>
                  </div>
                  <p className="card-sub">
                    {provider.base_url} · {provider.model}
                  </p>
                </div>
                <div className="provider-actions">
                  {!provider.enabled && (
                    <button
                      type="button"
                      className="btn ghost sm"
                      onClick={() => handleActivate(provider)}
                      disabled={busy}
                    >
                      启用
                    </button>
                  )}
                  <button
                    type="button"
                    className="btn ghost sm"
                    onClick={() => startEdit(provider)}
                    disabled={busy}
                  >
                    编辑
                  </button>
                  <button
                    type="button"
                    className="btn tonal sm"
                    onClick={() => handleTest(provider)}
                    disabled={testingId !== null || !provider.has_api_key}
                    title={
                      provider.has_api_key ? '做一次最小 chat/tools 探测' : '请先保存 API Key'
                    }
                  >
                    {testingId === provider.id ? '测试中…' : '测试连接'}
                  </button>
                  <button
                    type="button"
                    className="btn ghost sm danger"
                    onClick={() => handleDelete(provider)}
                    disabled={busy}
                  >
                    删除
                  </button>
                </div>
              </div>
              <div className="provider-meta">
                <span>API Key：{provider.has_api_key ? '已保存' : '未保存'}</span>
                {result ? (
                  <span className={resultOk ? 'success-text' : undefined}>
                    最近测试：{result.message}
                    {result.latency_ms ? ` · ${result.latency_ms} ms` : ''}
                    {result.supports_tools ? ' · 支持原生 tools' : ' · 不支持 tools'}
                  </span>
                ) : (
                  <span>最近测试：未测试</span>
                )}
              </div>
            </section>
          )
        })}
      </div>

      <form className="card provider-form" onSubmit={handleSubmit}>
        <div className="card-head">
          <div>
            <h2>{editing ? `编辑「${editing.name}」` : '添加新上游'}</h2>
            <p className="card-sub">支持 OpenAI 兼容的 chat/completions 与原生 tools</p>
          </div>
        </div>
        <div className="form-grid">
          <label className="field">
            <span>名称</span>
            <input
              value={form.name}
              onChange={(event) => setForm({ ...form, name: event.target.value })}
              placeholder="例如：DeepSeek"
            />
          </label>
          <label className="field">
            <span>Base URL</span>
            <input
              value={form.base_url}
              onChange={(event) => setForm({ ...form, base_url: event.target.value })}
              placeholder="https://api.deepseek.com（不带 /chat/completions）"
            />
          </label>
          <label className="field">
            <span>模型</span>
            <input
              value={form.model}
              onChange={(event) => setForm({ ...form, model: event.target.value })}
              placeholder="deepseek-chat"
            />
          </label>
          <label className="field">
            <span>API Key</span>
            <input
              type="password"
              autoComplete="new-password"
              value={form.api_key}
              onChange={(event) => setForm({ ...form, api_key: event.target.value })}
              placeholder={
                editing?.has_api_key ? '已保存 Key，留空则不修改' : '粘贴 API Key（保存后不再回显）'
              }
            />
          </label>
        </div>
        <div className="form-actions">
          {editing && (
            <button type="button" className="btn ghost" onClick={startCreate} disabled={busy}>
              取消编辑
            </button>
          )}
          <button type="submit" className="btn primary" disabled={busy}>
            {editing ? '保存修改' : '保存上游'}
          </button>
        </div>
        <p className="form-hint">
          Key 只会提交给本机后端加密保存；测试连接不会把 Key 写入日志或返回给页面。
        </p>
      </form>
    </section>
  )
}

// ── 模拟课表分析页签 ───────────────────────────────────────

type SettingsFeedback = { kind: 'success' | 'error'; text: string } | null

/**
 * 以服务端最新设置为底，仅覆盖本表单负责的字段。
 * 基本要求、压力权重等由其他面板维护，保持服务端最新值，避免两份表单互相覆盖。
 */
function mergeAnalysisSettings(base: PlanSettings, draft: PlanSettings): PlanSettings {
  return {
    ...base,
    periods: draft.periods,
    campus_transfer_minutes: draft.campus_transfer_minutes,
    sleep_wash_minutes: draft.sleep_wash_minutes,
    nap_sufficient_minutes: draft.nap_sufficient_minutes,
  }
}

function PlanAnalysisPanel() {
  const settingsQuery = usePlanSettings()
  const updateMutation = useUpdatePlanSettings()
  const [draft, setDraft] = useState<PlanSettings | null>(null)
  const [dirty, setDirty] = useState(false)
  const [feedback, setFeedback] = useState<SettingsFeedback>(null)
  const lastSyncedRef = useRef<PlanSettings | null>(null)

  // 设置加载完成或服务端值变化时同步草稿；用户正在编辑时不覆盖。
  useEffect(() => {
    const data = settingsQuery.data
    if (!data) return
    if (lastSyncedRef.current === data) return
    lastSyncedRef.current = data
    if (!dirty) setDraft(data)
  }, [settingsQuery.data, dirty])

  const markDirty = () => {
    setDirty(true)
    setFeedback(null)
  }

  const updatePeriod = (period: number, key: 'start' | 'end', value: string) => {
    setDraft((prev) =>
      prev
        ? {
            ...prev,
            periods: prev.periods.map((item) =>
              item.period === period ? { ...item, [key]: value } : item,
            ),
          }
        : prev,
    )
    markDirty()
  }

  const updateNumber = (
    key: 'campus_transfer_minutes' | 'sleep_wash_minutes' | 'nap_sufficient_minutes',
    value: string,
  ) => {
    setDraft((prev) => (prev ? { ...prev, [key]: toNumber(value) } : prev))
    markDirty()
  }

  const resetPeriods = () => {
    setDraft((prev) => (prev ? { ...prev, periods: DEFAULT_PERIODS.map((item) => ({ ...item })) } : prev))
    markDirty()
  }

  const cancelChanges = () => {
    if (settingsQuery.data) setDraft(settingsQuery.data)
    setDirty(false)
    setFeedback(null)
  }

  const handleSave = () => {
    if (!draft) return
    if (!settingsQuery.data) {
      setFeedback({ kind: 'error', text: '设置尚未加载完成，暂时无法保存。' })
      return
    }
    const payload = mergeAnalysisSettings(settingsQuery.data, draft)
    updateMutation.mutate(payload, {
      onSuccess: (saved) => {
        setDraft(saved)
        setDirty(false)
        setFeedback({ kind: 'success', text: '分析设置已保存' })
      },
      onError: (error) => {
        setFeedback({
          kind: 'error',
          text: `保存失败：${error instanceof Error ? error.message : '未知错误'}`,
        })
      },
    })
  }

  return (
    <section>
      <div className="section-head">
        <div>
          <h2>模拟课表分析</h2>
          <p className="card-sub">
            作息、换校区用时与时间窗口参数，供冲突检测、压力与周次分析使用。
          </p>
        </div>
      </div>

      {settingsQuery.isLoading && <div className="empty-state">加载分析设置中…</div>}
      {settingsQuery.error && (
        <div className="callout danger">
          {settingsQuery.error instanceof Error
            ? settingsQuery.error.message
            : '分析设置加载失败'}
        </div>
      )}

      {draft && (
        <section className="card">
          <div className="card-head">
            <div>
              <h2>12 节作息</h2>
              <p className="card-sub">四川大学默认作息，可按学期调整</p>
            </div>
            <button type="button" className="text-btn" onClick={resetPeriods}>
              恢复默认
            </button>
          </div>

          <div className="period-grid">
            {draft.periods.map((period) => (
              <div className="period-row" key={period.period}>
                <span>第 {period.period} 节</span>
                <input
                  type="time"
                  value={period.start}
                  aria-label={`第 ${period.period} 节开始时间`}
                  onChange={(event) => updatePeriod(period.period, 'start', event.target.value)}
                />
                <em>–</em>
                <input
                  type="time"
                  value={period.end}
                  aria-label={`第 ${period.period} 节结束时间`}
                  onChange={(event) => updatePeriod(period.period, 'end', event.target.value)}
                />
              </div>
            ))}
          </div>

          <div className="settings-row">
            <label className="field">
              <span>换校区用时（分钟）</span>
              <input
                type="number"
                min={0}
                max={120}
                value={draft.campus_transfer_minutes}
                onChange={(event) =>
                  updateNumber('campus_transfer_minutes', event.target.value)
                }
              />
            </label>
            <label className="field">
              <span>睡眠 + 洗漱（分钟）</span>
              <input
                type="number"
                min={0}
                max={720}
                value={draft.sleep_wash_minutes}
                onChange={(event) => updateNumber('sleep_wash_minutes', event.target.value)}
              />
            </label>
            <label className="field">
              <span>午觉充足阈值（分钟）</span>
              <input
                type="number"
                min={0}
                max={240}
                value={draft.nap_sufficient_minutes}
                onChange={(event) =>
                  updateNumber('nap_sufficient_minutes', event.target.value)
                }
              />
            </label>
          </div>

          <div className="form-actions">
            {feedback && (
              <span className={`form-feedback ${feedback.kind}`}>{feedback.text}</span>
            )}
            <button
              type="button"
              className="btn ghost"
              onClick={cancelChanges}
              disabled={!dirty || updateMutation.isPending}
            >
              取消
            </button>
            <button
              type="button"
              className="btn primary"
              onClick={handleSave}
              disabled={updateMutation.isPending || !settingsQuery.data}
            >
              {updateMutation.isPending ? '保存中…' : '保存分析设置'}
            </button>
          </div>
          <p className="note">
            保存只更新本页的作息与时间参数，不会覆盖 AI 侧栏中的基本要求。
          </p>
        </section>
      )}
    </section>
  )
}

// ── 评价数据页签 ───────────────────────────────────────────

type RatingsFeedback = { kind: 'success' | 'error'; text: string } | null

function RatingsDataPanel() {
  const statusQuery = useRatingsStatus()
  const importMutation = useImportRatings()
  const toggleMutation = useToggleRatings()
  const deleteMutation = useDeleteRatings()
  const fileRef = useRef<HTMLInputElement>(null)
  const [feedback, setFeedback] = useState<RatingsFeedback>(null)

  const status = statusQuery.data
  const dataPresent = Boolean(status?.data_present)
  const dataEnabled = Boolean(status?.enabled)
  const busy = importMutation.isPending || toggleMutation.isPending || deleteMutation.isPending

  const tagText = statusQuery.isError
    ? '读取失败'
    : statusQuery.isLoading
      ? '读取中'
      : !dataPresent
        ? '未导入'
        : dataEnabled
          ? '已启用'
          : '已停用'
  const tagClass = dataPresent ? (dataEnabled ? 'tag success' : 'tag warning') : 'tag'

  const pickFile = () => {
    if (busy) return
    setFeedback(null)
    fileRef.current?.click()
  }

  const handleFileChange = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0]
    // 允许再次选择同一个文件。
    event.target.value = ''
    if (!file) return
    if (!file.name.toLowerCase().endsWith('.zip')) {
      setFeedback({ kind: 'error', text: '仅支持 .zip 文件' })
      return
    }
    try {
      const next = await importMutation.mutateAsync(file)
      setFeedback({
        kind: 'success',
        text: `已导入评价数据（${formatRatingsCount(next.counts.teachers)} 位教师 · ${formatRatingsCount(next.counts.courses)} 门课程 · ${formatRatingsCount(next.counts.evaluations)} 条评价）`,
      })
    } catch (error) {
      setFeedback({
        kind: 'error',
        text: `导入失败：${error instanceof Error ? error.message : '未知错误'}`,
      })
    }
  }

  const handleToggle = async () => {
    if (!dataPresent) return
    setFeedback(null)
    try {
      const next = await toggleMutation.mutateAsync(!dataEnabled)
      setFeedback({
        kind: 'success',
        text: next.enabled ? '评价数据已启用' : '评价数据已停用',
      })
    } catch (error) {
      setFeedback({
        kind: 'error',
        text: `切换失败：${error instanceof Error ? error.message : '未知错误'}`,
      })
    }
  }

  const handleDelete = async () => {
    if (!dataPresent) return
    if (
      !window.confirm(
        '确定删除已导入的评价数据吗？删除后本机评价库、课程卡评分与教师入口会立即消失。',
      )
    ) {
      return
    }
    setFeedback(null)
    try {
      await deleteMutation.mutateAsync()
      setFeedback({ kind: 'success', text: '评价数据已删除' })
    } catch (error) {
      setFeedback({
        kind: 'error',
        text: `删除失败：${error instanceof Error ? error.message : '未知错误'}`,
      })
    }
  }

  return (
    <section>
      <div className="section-head">
        <div>
          <h2>评价数据</h2>
          <p className="card-sub">教师评分与评价库由用户自行导入与启用，不默认内置。</p>
        </div>
      </div>

      <section className="card ratings-settings">
        <div className="card-head">
          <div>
            <h2>本地评价库</h2>
            <p className="card-sub">
              导入后可在评价库页面检索，也会出现在课程卡片与教师详情中。
            </p>
          </div>
          <span className={tagClass}>{tagText}</span>
        </div>

        <div className="ratings-settings-stats">
          <div>
            <strong>{dataPresent ? formatRatingsCount(status?.counts.teachers) : '—'}</strong>
            <span>位教师</span>
          </div>
          <div>
            <strong>{dataPresent ? formatRatingsCount(status?.counts.courses) : '—'}</strong>
            <span>门课程</span>
          </div>
          <div>
            <strong>{dataPresent ? formatRatingsCount(status?.counts.evaluations) : '—'}</strong>
            <span>条评价</span>
          </div>
        </div>

        <p className="note">
          {statusQuery.isError
            ? '无法读取评价数据状态，请确认后端服务是否正常。'
            : statusQuery.isLoading
              ? '正在读取评价数据状态…'
              : dataPresent
                ? `数据生成于 ${formatRatingsDate(status?.generated_at)} · 导入于 ${formatRatingsDate(status?.imported_at)} · schema v${status?.schema_version ?? '—'}`
                : '尚未导入评价数据。选择一个 zip 后会校验 schema、sha256 与行数。'}
        </p>

        <div className="upload-zone">
          <svg viewBox="0 0 24 24" className="icon" aria-hidden="true">
            <path d="M12 16V4M7.5 8.5L12 4l4.5 4.5" />
            <path d="M4 15v4a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-4" />
          </svg>
          <div className="upload-text">
            <strong>导入评价数据 zip</strong>
            <span>仅接受 .zip；会校验 schema、sha256 与行数，数据只保存在本机。</span>
          </div>
          <button
            type="button"
            className="btn tonal sm"
            disabled={busy}
            onClick={pickFile}
          >
            {importMutation.isPending ? '导入中…' : '选择文件'}
          </button>
          <input
            ref={fileRef}
            type="file"
            accept=".zip,application/zip"
            hidden
            onChange={handleFileChange}
          />
        </div>

        {status?.error && (
          <p className="form-feedback error">评价数据状态异常：{status.error}</p>
        )}

        {feedback && (
          <div className={`banner ${feedback.kind === 'error' ? 'error' : 'success'}`}>
            <span>{feedback.text}</span>
          </div>
        )}

        <div className="ratings-actions">
          <button
            type="button"
            className="btn outline sm"
            disabled={!dataPresent || busy}
            onClick={() => void handleToggle()}
          >
            {toggleMutation.isPending
              ? '处理中…'
              : dataEnabled
                ? '停用'
                : '启用'}
          </button>
          <button
            type="button"
            className="btn ghost sm danger"
            disabled={!dataPresent || busy}
            onClick={() => void handleDelete()}
          >
            {deleteMutation.isPending ? '删除中…' : '删除数据'}
          </button>
        </div>
      </section>
    </section>
  )
}

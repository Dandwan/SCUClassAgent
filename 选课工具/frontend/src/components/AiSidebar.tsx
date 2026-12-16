/**
 * 全局 AI 侧边栏（任务 010 s1 重做）
 *
 * - 桌面端作为布局列参与挤压，≤900px 改为覆盖式抽屉（见 styles/layout.css）。
 * - 保留消息流、流式输出、工具卡、askUser、清空会话与停止流式。
 * - 发送按钮按真实状态切换：无启用上游 →「设置 API」跳转设置；
 *   基本要求未填写 →「填写基本信息」展开基本要求栏；就绪 →「发送」。
 * - 基本要求是否填写以 PlanSettings.my_major / my_grade / campus 均非空判定。
 */

import { useEffect, useMemo, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { useAiChat, useAiProviders, type AiTimelineItem } from '../hooks/useAi'
import { usePlanSettings, usePlans } from '../hooks/usePlans'
import type { AiAskUserData, AskUserAnswer } from '../api/client'
import BasicRequirementsForm from './BasicRequirementsForm'

const TOOL_LABELS: Record<string, string> = {
  search_courses: '搜索课程',
  get_course_detail: '课程详情',
  plan_list: '列出计划',
  plan_create: '新建计划',
  plan_duplicate: '复制计划',
  plan_rename: '重命名计划',
  plan_delete: '删除计划',
  plan_add_items: '加入课程',
  plan_remove_items: '移除课程',
  plan_replace_item: '替换课程',
  plan_patch_item: '修改课程标记',
  plan_get: '读取计划',
  plan_analyze: '分析计划',
  plan_metrics: '计划指标',
  plan_optimize: '优化计划',
  plan_list_versions: '版本列表',
  plan_restore_version: '回滚版本',
}

type SendMode = 'api' | 'info' | 'send'

function summarize(value: unknown, limit = 240): string {
  if (value === undefined) return ''
  let text: string
  try {
    text = typeof value === 'string' ? value : JSON.stringify(value)
  } catch {
    text = String(value)
  }
  if (text === undefined) return ''
  return text.length > limit ? `${text.slice(0, limit)}…` : text
}

function AskUserCard({
  question,
  disabled,
  onAnswer,
}: {
  question: AiAskUserData
  disabled: boolean
  onAnswer: (value: AskUserAnswer, displayText: string) => void
}) {
  const [selected, setSelected] = useState<string[]>([])
  const [text, setText] = useState('')
  const multiple = question.allow_multiple

  const toggle = (id: string) => {
    setSelected((prev) => {
      if (multiple) {
        return prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]
      }
      return prev[0] === id ? [] : [id]
    })
  }

  const selectedLabels = question.options
    .filter((option) => selected.includes(option.id))
    .map((option) => option.label)

  const submit = () => {
    const trimmed = text.trim()
    if (selected.length === 0 && !trimmed) return
    const parts: string[] = []
    if (selectedLabels.length > 0) parts.push(`选择：${selectedLabels.join('、')}`)
    if (trimmed) parts.push(trimmed)
    onAnswer(
      { option_ids: selected, text: trimmed, discuss: false },
      `已回答问题：${parts.join('；')}`,
    )
  }

  const discuss = () => {
    const trimmed = text.trim() || '我想先聊聊这一点，请先说说你的理解。'
    onAnswer(
      { option_ids: [], text: trimmed, discuss: true },
      `聊聊这一点：${trimmed}`,
    )
  }

  return (
    <div className="ask-card">
      <h4>AI 需要你的选择</h4>
      <div className="ask-question">{question.question}</div>
      {question.context && <div className="ask-context">{question.context}</div>}
      {question.options.map((option) => {
        const active = selected.includes(option.id)
        return (
          <button
            key={option.id}
            type="button"
            className={`ask-option${active ? ' selected' : ''}`}
            onClick={() => toggle(option.id)}
            aria-pressed={active}
          >
            <span className="ask-option-label">
              {multiple ? (active ? '☑ ' : '☐ ') : (active ? '● ' : '○ ')}
              {option.label || option.id}
            </span>
            {option.description && <em>{option.description}</em>}
          </button>
        )
      })}
      <textarea
        value={text}
        onChange={(event) => setText(event.target.value)}
        placeholder="也可以自由输入，或写下想深入讨论的一点"
        rows={2}
        className="ask-input"
      />
      <div className="ask-actions">
        <button
          type="button"
          className="btn primary sm"
          onClick={submit}
          disabled={disabled || (selected.length === 0 && !text.trim())}
        >
          提交回答
        </button>
        <button
          type="button"
          className="btn ghost sm"
          onClick={discuss}
          disabled={disabled || !text.trim()}
          title="关闭该问题，把这段文字作为普通消息继续讨论"
        >
          聊聊这一点
        </button>
      </div>
    </div>
  )
}

function ToolCard({ item }: { item: Extract<AiTimelineItem, { kind: 'tool' }> }) {
  const label = TOOL_LABELS[item.name] ?? item.name
  return (
    <div className="tool-card">
      <div className="tool-head">
        <span>{label}</span>
        <span className="tool-name">{item.name}</span>
        <span className={item.status === 'running' ? 'tag warning' : 'tag success'}>
          {item.status === 'running' ? '执行中' : '完成'}
        </span>
      </div>
      {item.args !== undefined && (
        <div className="tool-body">参数：{summarize(item.args)}</div>
      )}
      {item.status === 'running' ? (
        <div className="tool-body running">执行中…</div>
      ) : (
        <div className="tool-body">结果：{summarize(item.result, 360)}</div>
      )}
    </div>
  )
}

function renderInline(text: string): ReactNode {
  const parts = text.split(/(\*\*[^*]+\*\*)/g)
  return parts.map((part, index) =>
    part.startsWith('**') && part.endsWith('**') ? (
      <strong key={index}>{part.slice(2, -2)}</strong>
    ) : (
      <span key={index}>{part}</span>
    ),
  )
}

/** 轻量 Markdown：粗体、标题、列表、表格、代码块；不引入依赖。 */
function renderMarkdown(text: string): ReactNode {
  const lines = text.split('\n')
  const blocks: ReactNode[] = []
  let i = 0
  while (i < lines.length) {
    const line = lines[i]
    if (line.trim().startsWith('```')) {
      const code: string[] = []
      i += 1
      while (i < lines.length && !lines[i].trim().startsWith('```')) {
        code.push(lines[i])
        i += 1
      }
      i += 1
      blocks.push(
        <pre key={`code-${i}`}>{code.join('\n')}</pre>,
      )
      continue
    }
    if (line.trim().startsWith('|')) {
      const rows: string[][] = []
      while (i < lines.length && lines[i].trim().startsWith('|')) {
        const raw = lines[i].trim().replace(/^\|/, '').replace(/\|$/, '')
        const cells = raw.split('|').map((cell) => cell.trim())
        if (!/^:?-{2,}:?$/.test(cells[0] ?? '')) rows.push(cells)
        i += 1
      }
      if (rows.length > 0) {
        const [header, ...body] = rows
        blocks.push(
          <table key={`table-${i}`}>
            <thead>
              <tr>
                {header.map((cell, ci) => (
                  <th key={ci}>{renderInline(cell)}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {body.map((row, ri) => (
                <tr key={ri}>
                  {row.map((cell, ci) => (
                    <td key={ci}>{renderInline(cell)}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>,
        )
      }
      continue
    }
    if (/^#{1,6}\s/.test(line)) {
      blocks.push(
        <div key={i} className="md-heading">
          {renderInline(line.replace(/^#{1,6}\s/, ''))}
        </div>,
      )
    } else if (/^\s*[-*]\s/.test(line)) {
      blocks.push(
        <div key={i} className="md-list-item">
          <span>•</span>
          <span>{renderInline(line.replace(/^\s*[-*]\s/, ''))}</span>
        </div>,
      )
    } else if (line.trim() === '') {
      blocks.push(<div key={i} className="md-space" />)
    } else {
      blocks.push(<div key={i}>{renderInline(line)}</div>)
    }
    i += 1
  }
  return <>{blocks}</>
}

export default function AiSidebar({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { state, send, answer, reset, stop } = useAiChat()
  const providersQuery = useAiProviders()
  const plansQuery = usePlans()
  const settingsQuery = usePlanSettings()
  const navigate = useNavigate()
  const [draft, setDraft] = useState('')
  const [requirementsOpen, setRequirementsOpen] = useState(true)
  const [flash, setFlash] = useState(false)
  const requirementsRef = useRef<HTMLDivElement>(null)
  const endRef = useRef<HTMLDivElement>(null)

  const providers = providersQuery.data ?? []
  const activeProvider = providers.find((provider) => provider.enabled)
  const providersReady = Boolean(activeProvider)
  const unavailable =
    !providersQuery.isLoading &&
    !providersQuery.error &&
    (providers.length === 0 || !activeProvider)

  const settings = settingsQuery.data
  const infoReady = Boolean(
    settings &&
      (settings.my_major ?? '').trim() &&
      (settings.my_grade ?? '').trim() &&
      (settings.campus ?? '').trim(),
  )
  const readyToSend = providersReady && infoReady

  let sendMode: SendMode = 'send'
  if (!providersQuery.isLoading && !providersReady) sendMode = 'api'
  else if (!settingsQuery.isLoading && !infoReady) sendMode = 'info'

  const sendLabel = sendMode === 'api' ? '设置 API' : sendMode === 'info' ? '填写基本信息' : '发送'
  const inputBlocked = state.streaming || Boolean(state.pending) || !providersReady

  const activePlan = useMemo(
    () => plansQuery.data?.find((plan) => plan.id === state.activePlanId) ?? null,
    [plansQuery.data, state.activePlanId],
  )

  const summaryLabel =
    infoReady && settings
      ? `${settings.my_major} · ${settings.my_grade} · ${settings.campus}`
      : '未填写'
  const modelLabel = activeProvider
    ? `${activeProvider.model} · 仅操作模拟课表`
    : '未配置上游 · 仅操作模拟课表'

  useEffect(() => {
    if (!open) return
    endRef.current?.scrollIntoView({ block: 'end' })
  }, [open, state.timeline, state.pending, state.streaming])

  useEffect(() => {
    if (!flash) return
    const timer = window.setTimeout(() => setFlash(false), 1000)
    return () => window.clearTimeout(timer)
  }, [flash])

  const expandRequirements = () => {
    setRequirementsOpen(true)
    setFlash(true)
    window.setTimeout(() => {
      requirementsRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' })
    }, 40)
  }

  const goSettings = () => {
    navigate('/settings?tab=ai')
  }

  const submit = () => {
    const text = draft.trim()
    if (!text || !readyToSend || state.streaming || state.pending) return
    setDraft('')
    send(text)
  }

  const handleComposerButton = () => {
    if (sendMode === 'api') {
      goSettings()
      return
    }
    if (sendMode === 'info') {
      expandRequirements()
      return
    }
    submit()
  }

  const handleClear = () => {
    if (state.timeline.length > 0 && !window.confirm('确定清空当前 AI 会话？')) return
    void reset()
  }

  const composerDisabled =
    state.streaming ||
    (sendMode === 'send' && (!readyToSend || Boolean(state.pending) || !draft.trim()))

  return (
    <aside
      className={`ai-drawer${open ? ' open' : ''}`}
      aria-hidden={!open}
      aria-label="AI 选课助手"
    >
      <header className="ai-head">
        <div className="ai-title">
          <span className="ai-logo" aria-hidden="true">
            <svg viewBox="0 0 24 24" className="icon">
              <path d="M12 3.5l1.6 4.9 4.9 1.6-4.9 1.6L12 16.5l-1.6-4.9L5.5 10l4.9-1.6z" />
            </svg>
          </span>
          <div>
            <strong>AI 选课助手</strong>
            <span className="muted">{modelLabel}</span>
          </div>
        </div>
        <div className="ai-head-actions">
          <button type="button" className="btn ghost sm" onClick={handleClear}>
            清空
          </button>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="关闭侧边栏">
            ×
          </button>
        </div>
      </header>

      <div className="ai-body">
        {unavailable && (
          <div className="ai-setup-banner">
            <span>
              {providers.length === 0
                ? '尚未配置 AI 上游，发送前需要先完成设置。'
                : 'AI 上游尚未启用，请先在设置页启用一个。'}
            </span>
            <button type="button" className="text-btn" onClick={goSettings}>
              前往设置 →
            </button>
          </div>
        )}

        <div
          className={`requirements${flash ? ' flash' : ''}`}
          ref={requirementsRef}
        >
          <button
            type="button"
            className="requirements-summary"
            onClick={() => setRequirementsOpen((prev) => !prev)}
            aria-expanded={requirementsOpen}
          >
            <span>基本要求</span>
            <span className="muted req-summary-label">{summaryLabel}</span>
            <span className="muted">{requirementsOpen ? '收起 ▲' : '展开 ▼'}</span>
          </button>
          {requirementsOpen && (
            <div className="req-body">
              <BasicRequirementsForm />
            </div>
          )}
        </div>

        <div className="current-plan">
          <div>
            <span>AI 当前计划</span>
            <strong>
              {state.activePlanId
                ? activePlan?.name ?? `${state.activePlanId.slice(0, 8)}…`
                : '尚未选择'}
            </strong>
          </div>
          {state.activePlanId ? (
            <Link to="/plans" onClick={onClose} className="text-btn">
              查看 →
            </Link>
          ) : (
            <span className="muted current-plan-hint">AI 会在对话中创建或切换</span>
          )}
        </div>

        <div className="chat">
          {state.timeline.length === 0 && !unavailable && (
            <div className="ai-empty">
              直接描述你的选课需求，例如「帮我规划一张晚上没课、少早八的课表」。
            </div>
          )}

          {state.timeline.map((item) =>
            item.kind === 'message' ? (
              <div key={item.id} className={`msg ${item.role}`}>
                {item.role === 'assistant' ? renderMarkdown(item.content) : item.content}
              </div>
            ) : (
              <ToolCard key={item.id} item={item} />
            ),
          )}

          {state.pending && (
            <AskUserCard
              key={state.pending.tool_call_id}
              question={state.pending}
              disabled={state.streaming}
              onAnswer={answer}
            />
          )}

          {state.streaming && (
            <div className="ai-streaming">
              <span>AI 正在回复…</span>
              <button type="button" className="btn ghost sm" onClick={stop}>
                停止
              </button>
            </div>
          )}

          {state.error && <div className="ai-error">{state.error}</div>}

          <div ref={endRef} />
        </div>
      </div>

      <footer className="ai-foot">
        <div className="ai-composer">
          <textarea
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
                event.preventDefault()
                handleComposerButton()
              }
            }}
            placeholder={
              !providersReady
                ? '请先在设置页配置并启用上游'
                : state.pending
                  ? '请先回答上方的问题，或选择「聊聊这一点」'
                  : '描述你的选课需求（Enter 发送，Shift+Enter 换行）'
            }
            rows={2}
            disabled={inputBlocked}
          />
          <button
            type="button"
            className={`btn sm ${sendMode === 'send' ? 'primary' : 'tonal'}`}
            onClick={handleComposerButton}
            disabled={composerDisabled}
          >
            {sendLabel}
          </button>
        </div>
        <p className="ai-note">AI 不会执行真实选课，也不具备任何选课工具。</p>
      </footer>
    </aside>
  )
}

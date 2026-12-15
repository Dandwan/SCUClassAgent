/**
 * 全局 AI 侧边栏（任务 006 s5）
 *
 * 固定右侧抽屉，由 Layout 挂载并控制开合。
 * - 展示 AI 当前选择的计划（只读，可跳转 /plans）。
 * - 对话消息、流式输出、工具调用卡片与 askUser 卡片按时间线排列。
 * - askUser 支持多选/单选、自由输入与「聊聊这一点」。
 * - 未配置/未启用上游时提示跳转设置；支持清空会话。
 * - 不引入 UI 框架，沿用内联样式。
 */

import { useEffect, useMemo, useRef, useState } from 'react'
import type { CSSProperties, ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { useAiChat, useAiProviders, type AiTimelineItem } from '../hooks/useAi'
import { usePlans } from '../hooks/usePlans'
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

const DRAWER: CSSProperties = {
  position: 'fixed',
  top: 0,
  right: 0,
  height: '100vh',
  width: 'min(420px, 100vw)',
  background: '#fff',
  borderLeft: '1px solid #e0e0e0',
  boxShadow: '-2px 0 12px rgba(0,0,0,0.12)',
  display: 'flex',
  flexDirection: 'column',
  zIndex: 1100,
  transition: 'transform 0.2s ease, visibility 0.2s',
}

const HEADER: CSSProperties = {
  padding: '12px 16px',
  borderBottom: '1px solid #eee',
  display: 'flex',
  alignItems: 'center',
  gap: 8,
  background: '#1a73e8',
  color: '#fff',
}

const ICON_BUTTON: CSSProperties = {
  border: '1px solid rgba(255,255,255,0.4)',
  background: 'rgba(255,255,255,0.15)',
  color: '#fff',
  borderRadius: 4,
  cursor: 'pointer',
  fontSize: 12,
  padding: '4px 8px',
}

const MUTED: CSSProperties = { color: '#888', fontSize: 12, lineHeight: 1.5 }

const BUTTON: CSSProperties = {
  padding: '6px 12px',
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

const BUTTON_DISABLED: CSSProperties = {
  ...BUTTON,
  background: '#c5c5c5',
  borderColor: '#c5c5c5',
  cursor: 'not-allowed',
}

const CHIP: CSSProperties = {
  border: '1px solid #ccc',
  background: '#fafafa',
  color: '#333',
  borderRadius: 4,
  padding: '6px 10px',
  cursor: 'pointer',
  fontSize: 12,
  textAlign: 'left',
}

const CHIP_ACTIVE: CSSProperties = {
  ...CHIP,
  borderColor: '#1a73e8',
  background: '#e3f2fd',
  color: '#0d47a1',
}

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
    <div style={{
      border: '1px solid #ffe082',
      background: '#fffbea',
      borderRadius: 8,
      padding: 12,
      display: 'flex',
      flexDirection: 'column',
      gap: 8,
    }}>
      <div style={{ fontSize: 12, fontWeight: 600, color: '#7b5e00' }}>AI 需要你的选择</div>
      <div style={{ fontSize: 13, color: '#333', whiteSpace: 'pre-wrap' }}>{question.question}</div>
      {question.context && <div style={MUTED}>{question.context}</div>}
      {question.options.length > 0 && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          {question.options.map((option) => {
            const active = selected.includes(option.id)
            return (
              <button
                key={option.id}
                type="button"
                onClick={() => toggle(option.id)}
                style={active ? CHIP_ACTIVE : CHIP}
                aria-pressed={active}
              >
                <div style={{ fontWeight: 600 }}>
                  {multiple ? (active ? '☑ ' : '☐ ') : (active ? '● ' : '○ ')}
                  {option.label || option.id}
                </div>
                {option.description && (
                  <div style={{ color: '#666', fontSize: 11, marginTop: 2 }}>
                    {option.description}
                  </div>
                )}
              </button>
            )
          })}
        </div>
      )}
      <textarea
        value={text}
        onChange={(event) => setText(event.target.value)}
        placeholder="也可以自由输入，或写下想深入讨论的一点"
        rows={2}
        style={{
          width: '100%',
          boxSizing: 'border-box',
          padding: '6px 8px',
          border: '1px solid #ccc',
          borderRadius: 4,
          fontSize: 13,
          resize: 'vertical',
        }}
      />
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        <button
          type="button"
          style={disabled || (selected.length === 0 && !text.trim()) ? BUTTON_DISABLED : BUTTON}
          onClick={submit}
          disabled={disabled || (selected.length === 0 && !text.trim())}
        >
          提交回答
        </button>
        <button
          type="button"
          style={disabled || !text.trim() ? BUTTON_DISABLED : BUTTON_GHOST}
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
    <div style={{
      border: '1px solid #e0e0e0',
      borderRadius: 6,
      background: '#fafafa',
      padding: 10,
      display: 'flex',
      flexDirection: 'column',
      gap: 4,
    }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, fontWeight: 600, color: '#333' }}>
        <span style={{ color: item.status === 'running' ? '#e8710a' : '#2e7d32' }}>
          {item.status === 'running' ? '●' : '✓'}
        </span>
        <span>{label}</span>
        <span style={{ ...MUTED, marginLeft: 'auto' }}>{item.name}</span>
      </div>
      {item.args !== undefined && (
        <div style={{ fontSize: 11, color: '#666', wordBreak: 'break-all' }}>
          参数：{summarize(item.args)}
        </div>
      )}
      {item.status === 'running' ? (
        <div style={{ fontSize: 11, color: '#e8710a' }}>执行中…</div>
      ) : (
        <div style={{ fontSize: 11, color: '#555', wordBreak: 'break-all' }}>
          结果：{summarize(item.result, 360)}
        </div>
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
        <pre key={`code-${i}`} style={{ background: '#f8f9fa', padding: 6, borderRadius: 4, overflowX: 'auto', fontSize: 11 }}>
          {code.join('\n')}
        </pre>,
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
          <table key={`table-${i}`} style={{ borderCollapse: 'collapse', width: '100%', fontSize: 12, margin: '4px 0' }}>
            <thead>
              <tr>
                {header.map((cell, ci) => (
                  <th key={ci} style={{ border: '1px solid #dadce0', padding: '3px 6px', background: '#f8f9fa', textAlign: 'left' }}>
                    {renderInline(cell)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {body.map((row, ri) => (
                <tr key={ri}>
                  {row.map((cell, ci) => (
                    <td key={ci} style={{ border: '1px solid #e8eaed', padding: '3px 6px' }}>
                      {renderInline(cell)}
                    </td>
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
        <div key={i} style={{ fontWeight: 700, margin: '6px 0 2px' }}>
          {renderInline(line.replace(/^#{1,6}\s/, ''))}
        </div>,
      )
    } else if (/^\s*[-*]\s/.test(line)) {
      blocks.push(
        <div key={i} style={{ display: 'flex', gap: 6 }}>
          <span>•</span>
          <span>{renderInline(line.replace(/^\s*[-*]\s/, ''))}</span>
        </div>,
      )
    } else if (line.trim() === '') {
      blocks.push(<div key={i} style={{ height: 6 }} />)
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
  const [draft, setDraft] = useState('')
  const [requirementsOpen, setRequirementsOpen] = useState(true)
  const endRef = useRef<HTMLDivElement>(null)

  const providers = providersQuery.data ?? []
  const activeProvider = providers.find((provider) => provider.enabled)
  const noProvider = !providersQuery.isLoading && !providersQuery.error && providers.length === 0
  const noActive = !providersQuery.isLoading && providers.length > 0 && !activeProvider
  const unavailable = noProvider || noActive
  const inputBlocked = unavailable || state.streaming || Boolean(state.pending)

  const activePlan = useMemo(
    () => plansQuery.data?.find((plan) => plan.id === state.activePlanId) ?? null,
    [plansQuery.data, state.activePlanId],
  )

  useEffect(() => {
    if (!open) return
    endRef.current?.scrollIntoView({ block: 'end' })
  }, [open, state.timeline, state.pending, state.streaming])

  const submit = () => {
    const text = draft.trim()
    if (!text || state.streaming || unavailable || state.pending) return
    setDraft('')
    send(text)
  }

  const handleClear = () => {
    if (state.timeline.length > 0 && !window.confirm('确定清空当前 AI 会话？')) return
    void reset()
  }

  return (
    <aside
      style={{
        ...DRAWER,
        transform: open ? 'translateX(0)' : 'translateX(102%)',
        visibility: open ? 'visible' : 'hidden',
      }}
      aria-hidden={!open}
      aria-label="AI 选课助手"
    >
      <div style={HEADER}>
        <span style={{ fontWeight: 700, fontSize: 15 }}>🤖 AI 选课助手</span>
        {activeProvider && (
          <span style={{ fontSize: 11, opacity: 0.85 }}>{activeProvider.model}</span>
        )}
        <div style={{ marginLeft: 'auto', display: 'flex', gap: 6 }}>
          <button type="button" style={ICON_BUTTON} onClick={handleClear}>清空</button>
          <button type="button" style={ICON_BUTTON} onClick={onClose} aria-label="关闭侧边栏">
            关闭
          </button>
        </div>
      </div>

      <div style={{ borderBottom: '1px solid #eee', background: '#fff' }}>
        <button
          type="button"
          onClick={() => setRequirementsOpen((prev) => !prev)}
          aria-expanded={requirementsOpen}
          style={{
            width: '100%',
            display: 'flex',
            alignItems: 'center',
            gap: 8,
            padding: '8px 16px',
            border: 'none',
            background: '#f8f9fa',
            cursor: 'pointer',
            fontSize: 13,
            color: '#333',
            textAlign: 'left',
          }}
        >
          <span style={{ fontWeight: 600 }}>基本要求</span>
          <span style={{ ...MUTED, flex: 1 }}>专业、校区、学分目标与偏好</span>
          <span style={{ ...MUTED, fontSize: 12 }}>{requirementsOpen ? '收起 ▲' : '展开 ▼'}</span>
        </button>
        {requirementsOpen && (
          <div style={{ padding: '10px 16px 12px', maxHeight: '48vh', overflowY: 'auto' }}>
            <BasicRequirementsForm />
          </div>
        )}
      </div>

      <div style={{ padding: '8px 16px', borderBottom: '1px solid #eee', background: '#f8f9fa' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12, flexWrap: 'wrap' }}>
          <span style={{ color: '#666' }}>AI 当前计划：</span>
          {state.activePlanId ? (
            <>
              <span style={{ fontWeight: 600, color: '#0d47a1' }}>
                {activePlan?.name ?? `${state.activePlanId.slice(0, 8)}…`}
              </span>
              <Link to="/plans" onClick={onClose} style={{ color: '#1a73e8' }}>查看计划</Link>
            </>
          ) : (
            <span style={MUTED}>尚未选择（AI 会在对话中自行创建或切换）</span>
          )}
        </div>
        <div style={{ ...MUTED, marginTop: 2 }}>
          AI 只操作模拟课表，不会执行真实选课或抢课。
        </div>
      </div>

      <div style={{ flex: 1, overflowY: 'auto', padding: 16, display: 'flex', flexDirection: 'column', gap: 10 }}>
        {unavailable && (
          <div style={{
            border: '1px solid #ffcc80',
            background: '#fff8e1',
            borderRadius: 6,
            padding: 12,
            fontSize: 12,
            color: '#7b5e00',
            display: 'flex',
            flexDirection: 'column',
            gap: 6,
          }}>
            <span>
              {noProvider
                ? '还没有配置 AI 上游，无法开始对话。'
                : 'AI 上游尚未启用，请先在设置页启用一个。'}
            </span>
            <Link to="/settings" onClick={onClose} style={{ color: '#1a73e8', fontWeight: 600 }}>
              前往设置
            </Link>
          </div>
        )}

        {state.timeline.length === 0 && !unavailable && (
          <div style={{ ...MUTED, padding: '24px 8px', textAlign: 'center' }}>
            直接描述你的选课需求，例如「帮我规划一张晚上没课、少早八的课表」。
          </div>
        )}

        {state.timeline.map((item) =>
          item.kind === 'message' ? (
            <div
              key={item.id}
              style={{
                alignSelf: item.role === 'user' ? 'flex-end' : 'flex-start',
                maxWidth: '92%',
                background: item.role === 'user' ? '#1a73e8' : '#f1f3f4',
                color: item.role === 'user' ? '#fff' : '#222',
                borderRadius: 10,
                padding: '8px 12px',
                fontSize: 13,
                whiteSpace: item.role === 'user' ? 'pre-wrap' : undefined,
                wordBreak: 'break-word',
              }}
            >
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
          <div style={{ display: 'flex', gap: 8, alignItems: 'center', alignSelf: 'flex-start' }}>
            <span style={MUTED}>AI 正在回复…</span>
            <button
              type="button"
              onClick={stop}
              style={{
                border: '1px solid #dadce0',
                background: '#fff',
                borderRadius: 4,
                padding: '2px 8px',
                fontSize: 12,
                cursor: 'pointer',
                color: '#555',
              }}
            >
              停止
            </button>
          </div>
        )}

        {state.error && (
          <div style={{ background: '#fdecea', color: '#c62828', borderRadius: 6, padding: '8px 12px', fontSize: 12 }}>
            {state.error}
          </div>
        )}

        <div ref={endRef} />
      </div>

      <div style={{ borderTop: '1px solid #eee', padding: 12, display: 'flex', flexDirection: 'column', gap: 8 }}>
        <textarea
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
              event.preventDefault()
              submit()
            }
          }}
          placeholder={
            unavailable
              ? '请先在设置页配置并启用上游'
              : state.pending
                ? '请先回答上方的问题，或选择「聊聊这一点」'
                : '描述你的选课需求（Enter 发送，Shift+Enter 换行）'
          }
          rows={3}
          disabled={inputBlocked}
          style={{
            width: '100%',
            boxSizing: 'border-box',
            padding: '8px',
            border: '1px solid #ccc',
            borderRadius: 6,
            fontSize: 13,
            resize: 'vertical',
            background: inputBlocked ? '#f5f5f5' : '#fff',
          }}
        />
        <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
          <button
            type="button"
            style={inputBlocked || !draft.trim() ? BUTTON_DISABLED : BUTTON}
            onClick={submit}
            disabled={inputBlocked || !draft.trim()}
          >
            {state.streaming ? '回复中…' : '发送'}
          </button>
        </div>
      </div>
    </aside>
  )
}

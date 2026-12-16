/**
 * 词条编辑器（任务 007 s3；任务 010 s1 改用新样式类）
 *
 * 受控组件：value 为当前选中的词条列表，onChange 返回新列表。
 * - 预设词条以可勾选按钮展示，取消勾选后仍保留在预设区，可再次勾选恢复。
 * - 自定义词条渲染为带「×」的标签，可删除。
 * - 支持输入新增自定义词条（去空白、去重）。
 */

import { useState } from 'react'

interface ChipEditorProps {
  /** 预设词条；取消后仍可再次勾选。 */
  presets?: string[]
  /** 当前选中的词条（含预设与自定义）。 */
  value: string[]
  /** 词条列表变化回调。 */
  onChange: (next: string[]) => void
  disabled?: boolean
  /** 新增输入框占位文案。 */
  placeholder?: string
}

export default function ChipEditor({
  presets = [],
  value,
  onChange,
  disabled = false,
  placeholder = '添加自定义词条',
}: ChipEditorProps) {
  const [input, setInput] = useState('')
  // 兼容旧后端/旧缓存缺少新字段的情况：value 可能为 undefined，不能直接 new Set。
  const items = Array.isArray(value) ? value : []
  const selected = new Set(items)
  const customs = items.filter((item) => !presets.includes(item))

  const togglePreset = (tag: string) => {
    if (disabled) return
    if (selected.has(tag)) {
      onChange(items.filter((item) => item !== tag))
    } else {
      onChange([...items, tag])
    }
  }

  const removeCustom = (tag: string) => {
    if (disabled) return
    onChange(items.filter((item) => item !== tag))
  }

  const addCustom = () => {
    if (disabled) return
    const tag = input.trim()
    if (!tag) return
    if (!items.includes(tag)) onChange([...items, tag])
    setInput('')
  }

  return (
    <div className="form-stack">
      {presets.length > 0 && (
        <div className="chip-group">
          {presets.map((tag) => {
            const active = selected.has(tag)
            return (
              <button
                key={tag}
                type="button"
                className={`chip${active ? ' selected' : ''}`}
                onClick={() => togglePreset(tag)}
                aria-pressed={active}
                disabled={disabled}
                title={active ? '点击取消勾选' : '点击勾选'}
              >
                {active ? '✓ ' : ''}
                {tag}
              </button>
            )
          })}
        </div>
      )}

      {customs.length > 0 && (
        <div className="chip-group">
          {customs.map((tag) => (
            <span key={tag} className="chip selected chip-custom">
              {tag}
              <button
                type="button"
                className="chip-remove"
                onClick={() => removeCustom(tag)}
                disabled={disabled}
                aria-label={`删除词条 ${tag}`}
              >
                ×
              </button>
            </span>
          ))}
        </div>
      )}

      <div className="chip-input-row">
        <input
          className="input"
          value={input}
          onChange={(event) => setInput(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              event.preventDefault()
              addCustom()
            }
          }}
          placeholder={placeholder}
          disabled={disabled}
        />
        <button
          type="button"
          className="chip-add"
          onClick={addCustom}
          disabled={disabled || !input.trim()}
        >
          添加
        </button>
      </div>
    </div>
  )
}

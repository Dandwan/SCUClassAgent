/**
 * 词条编辑器（任务 007 s3）
 *
 * 受控组件：value 为当前选中的词条列表，onChange 返回新列表。
 * - 预设词条以可勾选按钮展示，取消勾选后仍保留在预设区，可再次勾选恢复。
 * - 自定义词条渲染为带「×」的标签，可删除。
 * - 支持输入新增自定义词条（去空白、去重）。
 * - 不引入 UI 框架，沿用内联样式。
 */

import { useState } from 'react'
import type { CSSProperties } from 'react'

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

const CHIP: CSSProperties = {
  border: '1px solid #ccc',
  background: '#fafafa',
  color: '#333',
  borderRadius: 4,
  padding: '3px 8px',
  cursor: 'pointer',
  fontSize: 12,
  lineHeight: 1.4,
}

const CHIP_ACTIVE: CSSProperties = {
  ...CHIP,
  borderColor: '#1a73e8',
  background: '#e3f2fd',
  color: '#0d47a1',
}

const CHIP_CUSTOM: CSSProperties = {
  ...CHIP_ACTIVE,
  display: 'inline-flex',
  alignItems: 'center',
  gap: 4,
  padding: '3px 6px 3px 8px',
}

const ROW: CSSProperties = {
  display: 'flex',
  flexWrap: 'wrap',
  gap: 6,
  alignItems: 'center',
}

const INPUT: CSSProperties = {
  padding: '4px 8px',
  border: '1px solid #ccc',
  borderRadius: 4,
  fontSize: 12,
  flex: '1 1 120px',
  minWidth: 100,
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
    <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
      {presets.length > 0 && (
        <div style={ROW}>
          {presets.map((tag) => {
            const active = selected.has(tag)
            return (
              <button
                key={tag}
                type="button"
                onClick={() => togglePreset(tag)}
                style={active ? CHIP_ACTIVE : CHIP}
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
        <div style={ROW}>
          {customs.map((tag) => (
            <span key={tag} style={CHIP_CUSTOM}>
              {tag}
              <button
                type="button"
                onClick={() => removeCustom(tag)}
                disabled={disabled}
                aria-label={`删除词条 ${tag}`}
                style={{
                  border: 'none',
                  background: 'transparent',
                  color: '#0d47a1',
                  cursor: disabled ? 'not-allowed' : 'pointer',
                  fontSize: 13,
                  lineHeight: 1,
                  padding: 0,
                }}
              >
                ×
              </button>
            </span>
          ))}
        </div>
      )}

      <div style={{ display: 'flex', gap: 6 }}>
        <input
          value={input}
          onChange={(event) => setInput(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              event.preventDefault()
              addCustom()
            }
          }}
          style={INPUT}
          placeholder={placeholder}
          disabled={disabled}
        />
        <button
          type="button"
          onClick={addCustom}
          disabled={disabled || !input.trim()}
          style={{
            ...CHIP,
            borderColor: '#1a73e8',
            color: '#1a73e8',
            cursor: disabled || !input.trim() ? 'not-allowed' : 'pointer',
            opacity: disabled || !input.trim() ? 0.6 : 1,
          }}
        >
          添加
        </button>
      </div>
    </div>
  )
}

/**
 * 零依赖 Markdown 渲染（任务 011 s5）
 *
 * 仅生成 React 元素，不使用 `dangerouslySetInnerHTML`，因此原始 HTML 会被
 * React 当作普通文本转义，不会执行。支持：
 * - `#`～`######` 标题
 * - `**粗体**`、`*斜体*`、`` `行内代码` ``
 * - ``` 围栏代码块
 * - `-` / `*` / `+` 无序列表、`1.` / `1)` 有序列表
 * - `[文本](链接)`，外链自动补 `target="_blank"` 与 `rel="noopener noreferrer"`
 * - `---` / `***` / `___` 分隔线
 * - 空行分隔的段落
 *
 * 不支持的复杂语法（表格、嵌套列表、引用等）按普通文本降级。
 */

import type { ReactNode } from 'react'

type Block =
  | { type: 'code'; language: string; content: string }
  | { type: 'heading'; level: number; text: string }
  | { type: 'hr' }
  | { type: 'ul'; items: string[] }
  | { type: 'ol'; items: string[] }
  | { type: 'paragraph'; text: string }

const FENCE_RE = /^\s*```([\w-]*)\s*$/
const HEADING_RE = /^\s*(#{1,6})\s+(.+?)\s*#*\s*$/
const HR_RE = /^\s*(?:-{3,}|\*{3,}|_{3,})\s*$/
const UL_RE = /^\s*[-*+]\s+(.+)$/
const OL_RE = /^\s*\d+[.)]\s+(.+)$/
const BLANK_RE = /^\s*$/

function isBlockStart(line: string): boolean {
  return (
    FENCE_RE.test(line) ||
    HEADING_RE.test(line) ||
    HR_RE.test(line) ||
    UL_RE.test(line) ||
    OL_RE.test(line)
  )
}

function parseBlocks(source: string): Block[] {
  const lines = source.replace(/\r\n?/g, '\n').split('\n')
  const blocks: Block[] = []
  let i = 0

  while (i < lines.length) {
    const line = lines[i]

    if (BLANK_RE.test(line)) {
      i += 1
      continue
    }

    const fence = FENCE_RE.exec(line)
    if (fence) {
      const language = fence[1]
      const content: string[] = []
      i += 1
      while (i < lines.length && !FENCE_RE.test(lines[i])) {
        content.push(lines[i])
        i += 1
      }
      // 跳过结束围栏（若存在）。
      if (i < lines.length) i += 1
      blocks.push({ type: 'code', language, content: content.join('\n') })
      continue
    }

    const heading = HEADING_RE.exec(line)
    if (heading) {
      blocks.push({ type: 'heading', level: heading[1].length, text: heading[2] })
      i += 1
      continue
    }

    if (HR_RE.test(line)) {
      blocks.push({ type: 'hr' })
      i += 1
      continue
    }

    if (UL_RE.test(line)) {
      const items: string[] = []
      while (i < lines.length) {
        const match = UL_RE.exec(lines[i])
        if (!match) break
        items.push(match[1])
        i += 1
      }
      blocks.push({ type: 'ul', items })
      continue
    }

    if (OL_RE.test(line)) {
      const items: string[] = []
      while (i < lines.length) {
        const match = OL_RE.exec(lines[i])
        if (!match) break
        items.push(match[1])
        i += 1
      }
      blocks.push({ type: 'ol', items })
      continue
    }

    const parts: string[] = [line.trim()]
    i += 1
    while (i < lines.length && !BLANK_RE.test(lines[i]) && !isBlockStart(lines[i])) {
      parts.push(lines[i].trim())
      i += 1
    }
    blocks.push({ type: 'paragraph', text: parts.join(' ') })
  }

  return blocks
}

interface SafeHref {
  href: string
  external: boolean
}

/**
 * 只允许常见安全协议与相对链接，拒绝 `javascript:` / `data:` 等可执行协议。
 */
function normalizeHref(raw: string): SafeHref | null {
  if (!raw) return null
  if (/^https?:\/\//i.test(raw)) return { href: raw, external: true }
  if (raw.startsWith('//')) return { href: raw, external: true }
  if (/^(?:mailto:|tel:)/i.test(raw)) return { href: raw, external: false }
  if (raw.startsWith('#') || raw.startsWith('/') || raw.startsWith('./') || raw.startsWith('../')) {
    return { href: raw, external: false }
  }
  // 其它带协议的链接（javascript:、data: 等）一律只保留文本。
  if (/^[a-z][a-z0-9+.-]*:/i.test(raw)) return null
  // 无协议的相对链接。
  return { href: raw, external: false }
}

function renderInline(text: string, keyPrefix: string): ReactNode[] {
  const nodes: ReactNode[] = []
  // 每次调用创建独立正则：renderInline 会递归处理链接/粗体文本，
  // 共享带 lastIndex 的全局正则会互相干扰。
  const pattern = /(`+[^`]*?`+|\*\*[^*]+\*\*|\*[^*]+\*|\[[^\]]*\]\([^)]*\))/g
  let lastIndex = 0
  let key = 0
  let match: RegExpExecArray | null

  while ((match = pattern.exec(text)) !== null) {
    if (match.index > lastIndex) {
      nodes.push(text.slice(lastIndex, match.index))
    }
    const token = match[0]
    const tokenKey = `${keyPrefix}-${key}`
    key += 1

    if (token.startsWith('`')) {
      const inner = token.replace(/^`+/, '').replace(/`+$/, '')
      nodes.push(
        <code key={tokenKey} className="md-code-inline">
          {inner}
        </code>,
      )
    } else if (token.startsWith('**')) {
      nodes.push(<strong key={tokenKey}>{renderInline(token.slice(2, -2), tokenKey)}</strong>)
    } else if (token.startsWith('*')) {
      nodes.push(<em key={tokenKey}>{renderInline(token.slice(1, -1), tokenKey)}</em>)
    } else {
      const link = /^\[([^\]]*)\]\(([^)]*)\)$/.exec(token)
      if (!link) {
        nodes.push(token)
      } else {
        const label = renderInline(link[1], tokenKey)
        const target = normalizeHref(link[2].trim())
        if (!target) {
          nodes.push(<span key={tokenKey}>{label}</span>)
        } else if (target.external) {
          nodes.push(
            <a key={tokenKey} href={target.href} target="_blank" rel="noopener noreferrer">
              {label}
            </a>,
          )
        } else {
          nodes.push(
            <a key={tokenKey} href={target.href}>
              {label}
            </a>,
          )
        }
      }
    }

    lastIndex = pattern.lastIndex
  }

  if (lastIndex < text.length) {
    nodes.push(text.slice(lastIndex))
  }
  return nodes
}

function renderHeading(block: { level: number; text: string }, key: string): ReactNode {
  const content = renderInline(block.text, key)
  switch (block.level) {
    case 1:
      return <h1 key={key}>{content}</h1>
    case 2:
      return <h2 key={key}>{content}</h2>
    case 3:
      return <h3 key={key}>{content}</h3>
    case 4:
      return <h4 key={key}>{content}</h4>
    case 5:
      return <h5 key={key}>{content}</h5>
    default:
      return <h6 key={key}>{content}</h6>
  }
}

function renderBlock(block: Block, index: number): ReactNode {
  const key = `md-block-${index}`

  switch (block.type) {
    case 'code':
      return (
        <pre key={key}>
          <code className={block.language ? `language-${block.language}` : undefined}>
            {block.content}
          </code>
        </pre>
      )
    case 'heading':
      return renderHeading(block, key)
    case 'hr':
      return <hr key={key} />
    case 'ul':
      return (
        <ul key={key}>
          {block.items.map((item, itemIndex) => (
            <li key={itemIndex}>{renderInline(item, `${key}-${itemIndex}`)}</li>
          ))}
        </ul>
      )
    case 'ol':
      return (
        <ol key={key}>
          {block.items.map((item, itemIndex) => (
            <li key={itemIndex}>{renderInline(item, `${key}-${itemIndex}`)}</li>
          ))}
        </ol>
      )
    case 'paragraph':
      return <p key={key}>{renderInline(block.text, key)}</p>
  }
}

export interface MarkdownProps {
  text: string
  className?: string
}

/** 渲染 Markdown 文本为安全的 React 元素树。 */
export function Markdown({ text, className }: MarkdownProps) {
  const blocks = parseBlocks(text)
  return <div className={className ? `md ${className}` : 'md'}>{blocks.map(renderBlock)}</div>
}

export default Markdown

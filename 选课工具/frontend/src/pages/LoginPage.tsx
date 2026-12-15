/**
 * 登录页面
 *
 * 从后端 /api/proxy/login-html 获取教务登录页的 HTML，
 * 用 Shadow DOM 内联渲染（替换原有的 iframe 方案）。
 * 通过事件委托拦截表单提交，走 AJAX 通道完成登录。
 * 提供登录成功/失败/加载的视觉反馈。
 */

import { useEffect, useRef, useState, useCallback } from 'react'
import type { CSSProperties } from 'react'
import { useNavigate } from 'react-router-dom'
import { checkLoginStatus, submitLogin } from '../api/client'
import {
  listCredentialMetas,
  getCredential,
  upsertCredential,
  removeCredential,
  clearCredentials,
} from '../utils/credentialStore'
import type { SavedCredentialMeta } from '../utils/credentialStore'

const POLL_INTERVAL = 2000
const MAX_POLLS = 30 // 60s 超时

type LoginStatus = 'loading' | 'ready' | 'waiting' | 'success' | 'timeout'

const toolbarButtonStyle: CSSProperties = {
  padding: '4px 10px',
  background: '#f1f3f4',
  color: '#333',
  border: '1px solid #ccc',
  borderRadius: 4,
  cursor: 'pointer',
  fontSize: 13,
}

// ── Shadow DOM 表单字段定位与写入 helper ─────────────────────

/** 用户名：优先 name=j_username，兜底第一个文本/未声明 type 的输入框。 */
function queryUsernameInput(root: ShadowRoot): HTMLInputElement | null {
  const byName = root.querySelector<HTMLInputElement>('input[name="j_username"]')
  if (byName) return byName
  const inputs = Array.from(root.querySelectorAll<HTMLInputElement>('input'))
  return (
    inputs.find((input) => {
      const type = (input.getAttribute('type') || 'text').toLowerCase()
      return type === 'text'
    }) ?? null
  )
}

/** 密码：优先 name=j_password，兜底 input[type=password]。 */
function queryPasswordInput(root: ShadowRoot): HTMLInputElement | null {
  return (
    root.querySelector<HTMLInputElement>('input[name="j_password"]') ??
    root.querySelector<HTMLInputElement>('input[type="password"]')
  )
}

/** 用原生 value setter 写入，并派发冒泡的 input/change 事件。 */
function setInputValue(input: HTMLInputElement, value: string): void {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
  if (setter) {
    setter.call(input, value)
  } else {
    input.value = value
  }
  input.dispatchEvent(new Event('input', { bubbles: true }))
  input.dispatchEvent(new Event('change', { bubbles: true }))
}

/** 填充账号密码（不触碰验证码）。字段找不到时返回 false，不抛错。 */
function fillCredentialIntoForm(root: ShadowRoot, username: string, password: string): boolean {
  const usernameInput = queryUsernameInput(root)
  const passwordInput = queryPasswordInput(root)
  if (!usernameInput || !passwordInput) return false
  setInputValue(usernameInput, username)
  setInputValue(passwordInput, password)
  return true
}

/** 清空已填写的用户名与密码（不触碰验证码）。 */
function clearFormFields(root: ShadowRoot): void {
  const usernameInput = queryUsernameInput(root)
  const passwordInput = queryPasswordInput(root)
  if (usernameInput) setInputValue(usernameInput, '')
  if (passwordInput) setInputValue(passwordInput, '')
}

/** 从提交字段中提取账号密码：键名小写含 username/password 的第一项。 */
function extractCredentialFields(fields: Record<string, string>): {
  username: string
  password: string
} | null {
  const entries = Object.entries(fields)
  const username = entries.find(([key]) => key.toLowerCase().includes('username'))?.[1]
  const password = entries.find(([key]) => key.toLowerCase().includes('password'))?.[1]
  if (!username || !password) return null
  return { username, password }
}

export default function LoginPage() {
  const containerRef = useRef<HTMLDivElement>(null)
  const shadowInitialized = useRef(false)
  const navigate = useNavigate()
  const [status, setStatus] = useState<LoginStatus>('loading')
  const [error, setError] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const pollCountRef = useRef(0)
  const pollingRef = useRef(false)
  // 只保存账号元信息（用户名 + 最近使用时间），密码不进 state
  const [accounts, setAccounts] = useState<SavedCredentialMeta[]>(() => listCredentialMetas())
  const [selectedUsername, setSelectedUsername] = useState<string | null>(
    () => listCredentialMetas()[0]?.username ?? null,
  )

  // 登录成功后保存凭据（同步更新元信息列表与选中项）
  const saveCredentialFromFields = useCallback((fields: Record<string, string>) => {
    const credential = extractCredentialFields(fields)
    if (!credential) return
    const metas = upsertCredential(credential.username, credential.password)
    setAccounts(metas)
    setSelectedUsername(metas[0]?.username ?? credential.username)
  }, [])

  // P0: 初始化时获取 HTML，渲染到 Shadow DOM
  useEffect(() => {
    let mounted = true

    fetch('/api/proxy/login-html')
      .then((res) => {
        if (!res.ok) throw new Error('加载失败')
        return res.json()
      })
      .then((data) => {
        if (!mounted) return
        if (!data.html) throw new Error('响应格式异常')

        // 渲染到 Shadow DOM
        if (containerRef.current && !shadowInitialized.current) {
          const host = containerRef.current
          // 清除可能残留的内容
          host.innerHTML = ''
          const shadow = host.attachShadow({ mode: 'open' })
          shadow.innerHTML = data.html
          shadowInitialized.current = true
          setStatus('ready')
        }
      })
      .catch((err) => {
        if (!mounted) return
        setError(err.message || '加载登录页面失败')
      })

    return () => {
      mounted = false
    }
  }, [])

  // P1: 事件委托拦截表单提交
  useEffect(() => {
    if (status !== 'ready') return
    if (!containerRef.current?.shadowRoot) return

    const shadowRoot = containerRef.current.shadowRoot

    const handleSubmit = (e: Event) => {
      e.preventDefault()
      const form = e.target as HTMLFormElement
      if (!form) return

      const formData = new FormData(form)
      const fields: Record<string, string> = {}
      formData.forEach((value, key) => {
        fields[key] = value.toString()
      })

      // 提交按钮 loading 状态
      setSubmitting(true)
      setError(null)

      submitLogin(fields)
        .then((result) => {
          if (result.success) {
            // 登录成功 → 保存凭据（不保存验证码/token），再启动轮询
            saveCredentialFromFields(fields)
            setStatus('waiting')
            startPolling()
          } else {
            setError(result.error || '登录失败，请检查用户名和密码')
          }
        })
        .catch((err) => {
          setError(err.message || '登录请求失败')
        })
        .finally(() => {
          setSubmitting(false)
        })
    }

    // 在捕获阶段监听 submit 事件，确保在表单原生行为前拦截
    shadowRoot.addEventListener('submit', handleSubmit, true)

    return () => {
      shadowRoot.removeEventListener('submit', handleSubmit, true)
    }
  }, [status, saveCredentialFromFields])

  // 自动填充：Shadow DOM 就绪后填充最近使用账号；切换下拉框时重新填充
  useEffect(() => {
    if (status !== 'ready') return
    const root = containerRef.current?.shadowRoot
    if (!root || !selectedUsername) return
    const credential = getCredential(selectedUsername)
    if (!credential) return
    fillCredentialIntoForm(root, credential.username, credential.password)
  }, [status, selectedUsername])

  // 一键填充当前选中账号
  const fillSelected = useCallback(() => {
    const root = containerRef.current?.shadowRoot
    if (!root || !selectedUsername) return
    const credential = getCredential(selectedUsername)
    if (credential) fillCredentialIntoForm(root, credential.username, credential.password)
  }, [selectedUsername])

  // 删除当前选中账号；仍有账号则选中最近使用项（由 effect 填充），否则清空表单
  const handleRemoveAccount = useCallback(() => {
    if (!selectedUsername) return
    const remaining = removeCredential(selectedUsername)
    setAccounts(remaining)
    const next = remaining[0]?.username ?? null
    setSelectedUsername(next)
    if (!next) {
      const root = containerRef.current?.shadowRoot
      if (root) clearFormFields(root)
    }
  }, [selectedUsername])

  // 清除全部：确认后清空 localStorage、表单字段并隐藏工具栏
  const handleClearAll = useCallback(() => {
    if (!window.confirm('确定清除全部已保存账号？')) return
    clearCredentials()
    setAccounts([])
    setSelectedUsername(null)
    const root = containerRef.current?.shadowRoot
    if (root) clearFormFields(root)
  }, [])

  // P1: 轮询检测登录状态
  const startPolling = useCallback(() => {
    if (pollingRef.current) return
    pollingRef.current = true
    pollCountRef.current = 0

    const check = async () => {
      if (pollCountRef.current >= MAX_POLLS) {
        setStatus('timeout')
        pollingRef.current = false
        return
      }

      try {
        const result = await checkLoginStatus()
        if (result.logged_in) {
          setStatus('success')
          pollingRef.current = false
          // 延迟跳转，让用户看到成功提示
          setTimeout(() => navigate('/'), 1000)
          return
        }
      } catch {
        // 忽略轮询错误
      }

      pollCountRef.current++
      setTimeout(check, POLL_INTERVAL)
    }

    check()
  }, [navigate])

  const handleManualCheck = useCallback(() => {
    setError(null)
    setStatus('waiting')
    startPolling()
  }, [startPolling])

  return (
    <div style={{
      display: 'flex',
      flexDirection: 'column',
      alignItems: 'center',
      gap: 16,
      padding: 24,
    }}>
      <div style={{ textAlign: 'center', marginBottom: 8 }}>
        <h2 style={{ margin: 0, fontSize: 24 }}>教务系统登录</h2>
        <p style={{ color: '#666', fontSize: 14, marginTop: 4 }}>
          请使用统一身份认证登录
        </p>
      </div>

      {/* 状态提示 */}
      {status === 'loading' && (
        <div style={{ color: '#666', fontSize: 14 }}>正在加载登录页面...</div>
      )}
      {status === 'waiting' && (
        <div style={{
          background: '#e3f2fd',
          color: '#1565c0',
          padding: '8px 16px',
          borderRadius: 8,
          fontSize: 14,
          display: 'flex',
          alignItems: 'center',
          gap: 8,
        }}>
          <span style={{ display: 'inline-block', width: 12, height: 12, borderRadius: '50%', background: '#1565c0', animation: 'pulse 1s infinite' }} />
          请登录... 系统正在检测登录状态
        </div>
      )}
      {status === 'success' && (
        <div style={{
          background: '#e8f5e9',
          color: '#2e7d32',
          padding: '8px 16px',
          borderRadius: 8,
          fontSize: 14,
          fontWeight: 600,
        }}>
          ✅ 登录成功！正在跳转...
        </div>
      )}
      {status === 'timeout' && (
        <div style={{
          background: '#fff3e0',
          color: '#e65100',
          padding: '8px 16px',
          borderRadius: 8,
          fontSize: 14,
        }}>
          ⏱ 登录检测超时。如果已完成登录，请刷新页面。否则请重试登录。
        </div>
      )}

      {/* 错误提示 */}
      {error && (
        <div style={{
          background: '#fce4ec',
          color: '#c62828',
          padding: '8px 16px',
          borderRadius: 8,
          fontSize: 14,
          maxWidth: 500,
        }}>
          ❌ {error}
        </div>
      )}

      {/* 已保存账号工具栏 */}
      <div style={{ width: '100%', maxWidth: 500, marginBottom: 12 }}>
        {accounts.length === 0 ? (
          <div style={{ fontSize: 13, color: '#888' }}>
            登录成功后会自动保存账号密码到本机浏览器
          </div>
        ) : (
          <div style={{
            display: 'flex',
            flexWrap: 'wrap',
            alignItems: 'center',
            gap: 8,
            fontSize: 13,
          }}>
            <span style={{ color: '#555' }}>已保存账号</span>
            <select
              value={selectedUsername ?? ''}
              onChange={(e) => setSelectedUsername(e.target.value)}
              style={{
                padding: '4px 8px',
                borderRadius: 4,
                border: '1px solid #ccc',
                fontSize: 13,
              }}
            >
              {accounts.map((account) => (
                <option key={account.username} value={account.username}>
                  {account.username}
                </option>
              ))}
            </select>
            <button type="button" onClick={fillSelected} style={toolbarButtonStyle}>
              一键填充
            </button>
            <button type="button" onClick={handleRemoveAccount} style={toolbarButtonStyle}>
              删除该账号
            </button>
            <button type="button" onClick={handleClearAll} style={toolbarButtonStyle}>
              清除全部
            </button>
          </div>
        )}
        <div style={{ marginTop: 6, fontSize: 12, color: '#999' }}>
          账号密码仅保存在本机浏览器，请勿在公用设备上使用。
        </div>
      </div>

      {/* Shadow DOM 容器 — 内联教务登录页 */}
      <div style={{
        width: '100%',
        maxWidth: 500,
        border: '1px solid #e0e0e0',
        borderRadius: 8,
        overflow: 'hidden',
        minHeight: 400,
        position: 'relative',
      }}>
        {submitting && (
          <div style={{
            position: 'absolute',
            top: 0, left: 0, right: 0, bottom: 0,
            background: 'rgba(255,255,255,0.7)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            zIndex: 10,
            fontSize: 14,
            color: '#666',
          }}>
            正在提交登录...
          </div>
        )}
        <div
          ref={containerRef}
          style={{
            width: '100%',
            minHeight: 400,
          }}
        />
      </div>

      {/* 兜底方案 */}
      <details style={{ marginTop: 12, fontSize: 13, color: '#888' }}>
        <summary style={{ cursor: 'pointer' }}>遇到问题？</summary>
        <div style={{ marginTop: 8, padding: 12, background: '#f5f5f5', borderRadius: 8, maxWidth: 500 }}>
          <p style={{ margin: 0 }}>如果内联登录页面无法正常显示或使用：</p>
          <ol style={{ margin: '8px 0', paddingLeft: 20 }}>
            <li>在新窗口中打开 <a href="/api/proxy/login" target="_blank" rel="noopener" style={{ color: '#1a73e8' }}>登录页面</a></li>
            <li>登录成功后，回到此页面</li>
            <li>点击下方按钮手动检测登录状态</li>
          </ol>
          <button
            onClick={handleManualCheck}
            style={{
              padding: '6px 16px',
              background: '#1a73e8',
              color: '#fff',
              border: 'none',
              borderRadius: 4,
              cursor: 'pointer',
            }}
          >
            手动检测登录状态
          </button>
        </div>
      </details>
    </div>
  )
}

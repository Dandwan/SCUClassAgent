/**
 * 登录页面（任务 010 s6 重做视觉）
 *
 * 从后端 /api/proxy/login-html 获取教务登录页的 HTML，
 * 用 Shadow DOM 内联渲染（替换原有的 iframe 方案）。
 * 通过事件委托拦截表单提交，走 AJAX 通道完成登录。
 *
 * 视觉为「品牌区 + 登录卡」；以下逻辑完整保留：
 * - Shadow DOM 渲染与表单提交拦截
 * - 登录成功后的轮询检测与自动跳转
 * - 已保存账号的一键填充 / 删除该账号 / 清除全部
 * - 提交中遮罩、错误与超时提示、原生登录窗口兜底
 */

import { useEffect, useRef, useState, useCallback } from 'react'
import { useNavigate } from 'react-router-dom'
import { checkLoginStatus, submitLogin } from '../api/client'
import {
  listCredentialMetas,
  migrateLegacyCredentials,
  upsertCredential,
  removeCredential,
  resolveCredential,
  clearCredentials,
} from '../utils/credentialStore'
import type { SavedCredentialMeta } from '../utils/credentialStore'

const POLL_INTERVAL = 2000
const MAX_POLLS = 30 // 60s 超时

type LoginStatus = 'loading' | 'ready' | 'waiting' | 'success' | 'timeout'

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

/** 统一的可读错误文案；不拼接任何凭据内容。 */
function errorText(error: unknown, fallback: string): string {
  if (error instanceof Error && error.message) return error.message
  return fallback
}

function statusTag(status: LoginStatus): { label: string; tone: string } {
  switch (status) {
    case 'loading':
      return { label: '加载中', tone: 'blue' }
    case 'ready':
      return { label: '连接正常', tone: 'success' }
    case 'waiting':
      return { label: '等待登录', tone: 'warning' }
    case 'success':
      return { label: '已登录', tone: 'success' }
    case 'timeout':
      return { label: '待确认', tone: 'warning' }
  }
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
  const [accounts, setAccounts] = useState<SavedCredentialMeta[]>([])
  const [selectedUsername, setSelectedUsername] = useState<string | null>(null)
  const [accountsLoading, setAccountsLoading] = useState(true)
  const [accountError, setAccountError] = useState<string | null>(null)

  // 旧 localStorage 数据迁移到服务端后加载账号列表；迁移失败保留旧键且不影响页面渲染。
  useEffect(() => {
    let mounted = true
    const load = async () => {
      try {
        await migrateLegacyCredentials()
      } catch {
        // 迁移失败时继续展示服务端已有账号，旧键保留等待下次迁移
      }
      try {
        const metas = await listCredentialMetas()
        if (!mounted) return
        setAccounts(metas)
        setSelectedUsername(metas[0]?.username ?? null)
      } catch (error) {
        if (mounted) {
          setAccountError(errorText(error, '读取已保存账号失败'))
        }
      } finally {
        if (mounted) setAccountsLoading(false)
      }
    }
    void load()
    return () => {
      mounted = false
    }
  }, [])

  // 登录成功后保存凭据（异步写入服务端，同步更新元信息列表与选中项）
  const saveCredentialFromFields = useCallback(async (fields: Record<string, string>) => {
    const credential = extractCredentialFields(fields)
    if (!credential) return
    try {
      const metas = await upsertCredential(credential.username, credential.password)
      setAccounts(metas)
      setSelectedUsername(metas[0]?.username ?? credential.username)
      setAccountError(null)
    } catch (error) {
      // 保存失败不回显密码；登录流程本身继续轮询
      setAccountError(errorText(error, '登录成功，但保存账号失败'))
    }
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
            void saveCredentialFromFields(fields)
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

  // 自动填充：Shadow DOM 就绪后从服务端解析密码并填充最近使用账号；切换下拉框时重新填充
  useEffect(() => {
    if (status !== 'ready') return
    const root = containerRef.current?.shadowRoot
    if (!root || !selectedUsername) return
    let cancelled = false
    resolveCredential(selectedUsername)
      .then((credential) => {
        if (cancelled || !credential) return
        fillCredentialIntoForm(root, credential.username, credential.password)
      })
      .catch((error) => {
        if (!cancelled) {
          setAccountError(errorText(error, '读取账号密码失败'))
        }
      })
    return () => {
      cancelled = true
    }
  }, [status, selectedUsername])

  // 一键填充当前选中账号
  const fillSelected = useCallback(async () => {
    const root = containerRef.current?.shadowRoot
    if (!root || !selectedUsername) return
    try {
      const credential = await resolveCredential(selectedUsername)
      if (credential) {
        fillCredentialIntoForm(root, credential.username, credential.password)
      } else {
        setAccountError('该账号已不存在，请重新登录后保存。')
      }
    } catch (error) {
      setAccountError(errorText(error, '读取账号密码失败'))
    }
  }, [selectedUsername])

  // 删除当前选中账号；仍有账号则选中最近使用项（由 effect 填充），否则清空表单
  const handleRemoveAccount = useCallback(async () => {
    if (!selectedUsername) return
    try {
      const remaining = await removeCredential(selectedUsername)
      setAccounts(remaining)
      const next = remaining[0]?.username ?? null
      setSelectedUsername(next)
      setAccountError(null)
      if (!next) {
        const root = containerRef.current?.shadowRoot
        if (root) clearFormFields(root)
      }
    } catch (error) {
      setAccountError(errorText(error, '删除账号失败'))
    }
  }, [selectedUsername])

  // 清除全部：确认后清空服务端凭据与表单字段；账号为空时工具栏自动隐藏
  const handleClearAll = useCallback(async () => {
    if (!window.confirm('确定清除全部已保存账号？此操作不可撤销。')) return
    try {
      await clearCredentials()
      setAccounts([])
      setSelectedUsername(null)
      setAccountError(null)
      const root = containerRef.current?.shadowRoot
      if (root) clearFormFields(root)
    } catch (error) {
      setAccountError(errorText(error, '清除账号失败'))
    }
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

  const tag = statusTag(status)

  return (
    <div className="login-page">
      <div className="login-shell">
        <aside className="login-visual">
          <span className="logo large" aria-hidden="true">
            <svg viewBox="0 0 24 24">
              <rect x="3.5" y="3.5" width="17" height="17" rx="3" />
              <path d="M3.5 9.5h17M9.5 3.5v17" />
            </svg>
          </span>
          <h1>
            把选课安排得
            <br />
            清楚、从容。
          </h1>
          <p>
            登录一次，课表、余量、冲突与模拟方案都在同一处。所有真实提交都需要你亲手确认。
          </p>
          <ul className="feature-list">
            <li>
              <span className="feature-icon">
                <svg viewBox="0 0 24 24" className="icon">
                  <path d="M4 5.5A1.5 1.5 0 0 1 5.5 4H11v16H5.5A1.5 1.5 0 0 1 4 18.5z" />
                  <path d="M20 5.5A1.5 1.5 0 0 0 18.5 4H13v16h5.5a1.5 1.5 0 0 0 1.5-1.5z" />
                </svg>
              </span>
              <span>
                <strong>完整课程信息</strong>
                <em>上课时间、教学楼、教室、周次与限制一目了然</em>
              </span>
            </li>
            <li>
              <span className="feature-icon">
                <svg viewBox="0 0 24 24" className="icon">
                  <path d="M4 19V5M4 19h16" />
                  <path d="M7 15l3-4 3 2 4-6" />
                </svg>
              </span>
              <span>
                <strong>模拟与分析</strong>
                <em>维护多套方案，评估冲突、压力与选中概率</em>
              </span>
            </li>
            <li>
              <span className="feature-icon">
                <svg viewBox="0 0 24 24" className="icon">
                  <path d="M12 3l7 3v5c0 4.4-3 8.4-7 10-4-1.6-7-5.6-7-10V6z" />
                  <path d="M9.5 12l1.8 1.8 3.4-3.6" />
                </svg>
              </span>
              <span>
                <strong>不替你提交</strong>
                <em>AI 只操作模拟课表，真实选课永远需要你确认</em>
              </span>
            </li>
          </ul>
        </aside>

        <div className="login-card">
          <div className="login-card-head">
            <div>
              <p className="overline">统一身份认证</p>
              <h2>登录教务系统</h2>
            </div>
            <span className={`tag ${tag.tone}`}>
              <i className="status-dot" />
              {tag.label}
            </span>
          </div>

          {status === 'loading' && (
            <div className="banner">正在加载登录页面…</div>
          )}
          {status === 'waiting' && (
            <div className="banner">请完成登录，系统正在检测登录状态…</div>
          )}
          {status === 'success' && (
            <div className="banner success">登录成功，正在跳转…</div>
          )}
          {status === 'timeout' && (
            <div className="banner warning">
              登录检测超时。如果已完成登录，请刷新页面；否则请重试登录。
            </div>
          )}
          {error && <div className="banner error">{error}</div>}
          {accountError && <div className="banner error">{accountError}</div>}

          {/* 已保存账号工具栏 */}
          {accountsLoading ? (
            <p className="login-saved-hint">正在读取已保存账号…</p>
          ) : accounts.length === 0 ? (
            <p className="login-saved-hint">
              登录成功后会自动保存账号密码，加密保存在本机应用数据目录。
            </p>
          ) : (
            <div className="saved-account">
              <label className="field grow">
                <span>已保存账号</span>
                <select
                  value={selectedUsername ?? ''}
                  onChange={(event) => setSelectedUsername(event.target.value)}
                >
                  {accounts.map((account) => (
                    <option key={account.username} value={account.username}>
                      {account.username}
                    </option>
                  ))}
                </select>
              </label>
              <button type="button" className="btn tonal sm" onClick={fillSelected}>
                一键填充
              </button>
              <button type="button" className="btn ghost sm" onClick={handleRemoveAccount}>
                删除
              </button>
              <button type="button" className="btn ghost sm danger" onClick={handleClearAll}>
                清除全部
              </button>
            </div>
          )}

          {/* Shadow DOM 容器 — 内联教务登录页 */}
          <div className="login-embed">
            {submitting && <div className="login-submitting">正在提交登录…</div>}
            <div ref={containerRef} className="login-embed-inner" />
          </div>

          {/* 兜底方案 */}
          <details className="fallback">
            <summary>登录遇到问题？</summary>
            <p>
              如果内联登录页面无法正常显示或使用，可在新窗口中打开
              <a href="/api/proxy/login" target="_blank" rel="noopener">
                登录页面
              </a>
              ，登录成功后回到此页面，再点击下方按钮手动检测登录状态。
            </p>
            <button type="button" className="btn primary sm" onClick={handleManualCheck}>
              手动检测登录状态
            </button>
          </details>

          <div className="login-risk">
            登录会话约 30 分钟无操作后过期。账号密码加密保存在本机应用数据目录，请勿在公用设备上使用。
          </div>
        </div>
      </div>
    </div>
  )
}

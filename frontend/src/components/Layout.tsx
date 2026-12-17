/**
 * 页面布局壳组件
 *
 * 新顶栏：品牌、主导航（概览/可选课程/我的课表/模拟课表/评价库/设置）、
 * 抢课状态栏、打开教务处、AI 助手开关与退出登录。
 * AI 侧栏在桌面端作为 flex 列参与布局并挤压页面内容，≤900px 改为覆盖；
 * 开关状态写入 localStorage，默认打开，刷新后保持。
 */

import { useEffect, useState } from 'react'
import { Link, NavLink, Outlet, useNavigate } from 'react-router-dom'
import { useAuth } from '../hooks/useAuth'
import ErrorBoundary from './ErrorBoundary'
import GrabTaskBar from './GrabTaskBar'
import AiSidebar from './AiSidebar'

const AI_OPEN_KEY = 'scuclass.ai.open'
/**
 * 同源教务入口：复用当前会话的签名 sid 与教务 Cookie，避免重新登录。
 * 登录态下教务系统的 `/student/index` 返回 404；可选课程主页
 * `/student/courseSelect/selectCourse/index` 才是真实的选课入口。
 */
const JW_PATH = '/student/courseSelect/selectCourse/index'

const NAV_ITEMS = [
  { to: '/', label: '概览', end: true },
  { to: '/courses', label: '可选课程' },
  { to: '/schedule', label: '我的课表' },
  { to: '/plans', label: '模拟课表' },
  { to: '/ratings', label: '评价库' },
  { to: '/settings', label: '设置' },
]

function readAiOpen(): boolean {
  try {
    const saved = localStorage.getItem(AI_OPEN_KEY)
    return saved === null ? true : saved === '1'
  } catch {
    return true
  }
}

export default function Layout() {
  const { isLoggedIn, logout, checking } = useAuth()
  const navigate = useNavigate()
  const [aiOpen, setAiOpen] = useState(readAiOpen)

  useEffect(() => {
    try {
      localStorage.setItem(AI_OPEN_KEY, aiOpen ? '1' : '0')
    } catch {
      /* 隐私模式等无法写入时忽略 */
    }
  }, [aiOpen])

  // 供 fixed 抽屉/评价面板判断是否需要在桌面端让出 420px 的 AI 侧栏宽度。
  useEffect(() => {
    document.body.classList.toggle('ai-open', aiOpen)
    return () => document.body.classList.remove('ai-open')
  }, [aiOpen])

  const handleLogout = () => {
    logout()
    navigate('/login')
  }

  const openJiaowu = () => {
    // 同源打开教务首页：透明代理会复用当前会话的教务 Cookie，不更换 host。
    window.open(JW_PATH, '_blank', 'noopener')
  }

  const showShell = isLoggedIn && !checking

  return (
    <div className="app-shell">
      <div className="app">
        <header className="topbar">
          <div className="topbar-inner">
            <Link className="brand" to="/" aria-label="回到概览">
              <span className="logo" aria-hidden="true">
                <svg viewBox="0 0 24 24">
                  <rect x="3.5" y="3.5" width="17" height="17" rx="3" />
                  <path d="M3.5 9.5h17M9.5 3.5v17" />
                </svg>
              </span>
              <span className="brand-name">SCU 选课</span>
            </Link>

            {showShell && (
              <nav className="nav" aria-label="主导航">
                {NAV_ITEMS.map((item) => (
                  <NavLink
                    key={item.to}
                    to={item.to}
                    end={item.end}
                    className={({ isActive }) => `nav-item${isActive ? ' active' : ''}`}
                  >
                    {item.label}
                  </NavLink>
                ))}
              </nav>
            )}

            <div className="topbar-actions">
              {showShell && (
                <>
                  <ErrorBoundary
                    fallback={
                      <span
                        className="grab-fallback"
                        title="抢课状态栏异常，点击重试"
                        onClick={() => {
                          window.dispatchEvent(new CustomEvent('reload-grab-bar'))
                        }}
                      >
                        ⏰?
                      </span>
                    }
                  >
                    <GrabTaskBar />
                  </ErrorBoundary>

                  <button
                    type="button"
                    className="btn outline sm jw-link"
                    onClick={openJiaowu}
                    title="在新窗口打开教务处"
                    aria-label="打开教务处"
                  >
                    <svg viewBox="0 0 24 24" className="icon" aria-hidden="true">
                      <path d="M14 4h6v6" />
                      <path d="M20 4l-9 9" />
                      <path d="M18 14v4a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4" />
                    </svg>
                    <span>打开教务处</span>
                  </button>

                  <button
                    type="button"
                    className="btn tonal sm"
                    onClick={() => setAiOpen((value) => !value)}
                    aria-pressed={aiOpen}
                    title="打开或关闭 AI 选课助手"
                  >
                    <svg viewBox="0 0 24 24" className="icon" aria-hidden="true">
                      <path d="M12 3.5l1.6 4.9 4.9 1.6-4.9 1.6L12 16.5l-1.6-4.9L5.5 10l4.9-1.6z" />
                    </svg>
                    <span>AI 助手</span>
                  </button>

                  <button type="button" className="btn ghost sm" onClick={handleLogout}>
                    退出登录
                  </button>
                </>
              )}
            </div>
          </div>
        </header>

        <main className="main">
          <Outlet />
        </main>
      </div>

      {showShell && (
        <>
          <AiSidebar open={aiOpen} onClose={() => setAiOpen(false)} />
          <div
            className={`ai-scrim${aiOpen ? ' open' : ''}`}
            aria-hidden="true"
            onClick={() => setAiOpen(false)}
          />
        </>
      )}
    </div>
  )
}

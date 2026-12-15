/**
 * 页面布局壳组件
 *
 * 包含顶部导航栏（Logo、导航链接、登录状态指示器）和主内容区域。
 */

import { useState } from 'react'
import { Link, Outlet, useNavigate } from 'react-router-dom'
import { useAuth } from '../hooks/useAuth'
import ErrorBoundary from './ErrorBoundary'
import GrabTaskBar from './GrabTaskBar'
import AiSidebar from './AiSidebar'

export default function Layout() {
  const { isLoggedIn, logout, checking } = useAuth()
  const navigate = useNavigate()
  const [aiOpen, setAiOpen] = useState(false)

  const handleLogout = () => {
    logout()
    navigate('/login')
  }

  return (
    <div style={{ minHeight: '100vh', display: 'flex', flexDirection: 'column' }}>
      <nav style={{
        background: '#1a73e8',
        color: '#fff',
        padding: '0 24px',
        display: 'flex',
        alignItems: 'center',
        height: 56,
        gap: 24,
      }}>
        <Link to="/" style={{ color: '#fff', textDecoration: 'none', fontWeight: 'bold', fontSize: 18 }}>
          📚 SCU 选课工具
        </Link>

        {isLoggedIn && !checking && (
          <div style={{ display: 'flex', gap: 16, flex: 1, marginLeft: 16 }}>
            <Link to="/" style={{ color: '#fff', textDecoration: 'none' }}>
              首页
            </Link>
            <Link to="/courses" style={{ color: '#fff', textDecoration: 'none' }}>
              可选课程
            </Link>
            <Link to="/schedule" style={{ color: '#fff', textDecoration: 'none' }}>
              我的课表
            </Link>
            <Link to="/plans" style={{ color: '#fff', textDecoration: 'none' }}>
              模拟课表
            </Link>
            <Link to="/settings" style={{ color: '#fff', textDecoration: 'none' }}>
              设置
            </Link>
          </div>
        )}

        <div style={{ marginLeft: 'auto', display: 'flex', gap: 8, alignItems: 'center' }}>
          {isLoggedIn ? (
            <>
              <ErrorBoundary fallback={
                <span style={{ fontSize: 12, color: 'rgba(255,255,255,0.6)', padding: '0 8px', cursor: 'pointer' }}
                  title="抢课状态栏异常，查看控制台错误"
                  onClick={() => {
                    // 点击重新挂载 GrabTaskBar
                    window.dispatchEvent(new CustomEvent('reload-grab-bar'))
                  }}>
                  ⏰?
                </span>
              }>
                <GrabTaskBar />
              </ErrorBoundary>
              <button
                onClick={() => setAiOpen((value) => !value)}
                style={{
                  background: aiOpen ? 'rgba(255,255,255,0.35)' : 'rgba(255,255,255,0.15)',
                  color: '#fff',
                  border: '1px solid rgba(255,255,255,0.3)',
                  borderRadius: 4,
                  padding: '6px 16px',
                  cursor: 'pointer',
                  fontSize: 14,
                }}
                title="打开或关闭 AI 选课助手"
              >
                🤖 AI 助手
              </button>
              <button
                onClick={() => window.open(
                  'http://localhost:8000/',
                  '_blank',
                )}
                style={{
                  background: 'rgba(255,255,255,0.15)',
                  color: '#fff',
                  border: '1px solid rgba(255,255,255,0.3)',
                  borderRadius: 4,
                  padding: '6px 16px',
                  cursor: 'pointer',
                  fontSize: 14,
                }}
                title="在新标签页中打开教务系统网页"
              >
                🌐 教务处
              </button>
              <button
                onClick={handleLogout}
                style={{
                  background: 'rgba(255,255,255,0.2)',
                  color: '#fff',
                  border: '1px solid rgba(255,255,255,0.4)',
                  borderRadius: 4,
                  padding: '6px 16px',
                  cursor: 'pointer',
                }}
              >
                退出登录
              </button>
            </>
          ) : null}
        </div>
      </nav>

      <main style={{ flex: 1, padding: 24, maxWidth: 1200, width: '100%', margin: '0 auto' }}>
        <Outlet />
      </main>

      {isLoggedIn && <AiSidebar open={aiOpen} onClose={() => setAiOpen(false)} />}
    </div>
  )
}

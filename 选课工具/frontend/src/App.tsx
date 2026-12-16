/**
 * React 应用入口组件
 *
 * 配置路由：
 * - /login — LoginPage
 * - / — DashboardPage
 * - /courses — CoursesPage
 * - /schedule — SchedulePage
 * - /plans — PlansPage
 * - /ratings — RatingsPage（占位，评价库在后续阶段接入）
 *
 * 未登录时所有路由重定向到 /login。
 */

import { BrowserRouter, Routes, Route, Navigate } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import Layout from './components/Layout'
import LoginPage from './pages/LoginPage'
import DashboardPage from './pages/DashboardPage'
import CoursesPage from './pages/CoursesPage'
import SchedulePage from './pages/SchedulePage'
import PlansPage from './pages/PlansPage'
import RatingsPage from './pages/RatingsPage'
import SettingsPage from './pages/SettingsPage'
import IntroModal from './components/IntroModal'
import { useAuth } from './hooks/useAuth'
import { useIntro } from './hooks/useIntro'

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      retry: 2,
      refetchOnWindowFocus: false,
    },
  },
})

function ProtectedRoute({ children }: { children: React.ReactNode }) {
  const { isLoggedIn, checking } = useAuth()

  if (checking) {
    return (
      <div style={{
        display: 'flex',
        justifyContent: 'center',
        alignItems: 'center',
        height: '100vh',
        fontSize: 18,
        color: '#888',
      }}>
        检查登录状态...
      </div>
    )
  }

  if (!isLoggedIn) {
    return <Navigate to="/login" replace />
  }

  return <>{children}</>
}

export default function App() {
  const intro = useIntro()

  return (
    <QueryClientProvider client={queryClient}>
      <BrowserRouter>
        <Routes>
          <Route path="/login" element={<LoginPage />} />
          <Route
            element={
              <ProtectedRoute>
                <Layout />
              </ProtectedRoute>
            }
          >
            <Route path="/" element={<DashboardPage />} />
            <Route path="/courses" element={<CoursesPage />} />
            <Route path="/schedule" element={<SchedulePage />} />
            <Route path="/plans" element={<PlansPage />} />
            <Route path="/ratings" element={<RatingsPage />} />
            <Route path="/settings" element={<SettingsPage />} />
          </Route>
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </BrowserRouter>
      {intro.show && <IntroModal onConfirm={intro.dismiss} />}
    </QueryClientProvider>
  )
}

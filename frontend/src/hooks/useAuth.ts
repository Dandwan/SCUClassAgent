/**
 * 认证状态 Hook
 *
 * 管理登录状态，提供 { isLoggedIn, login, logout, loading, checking }。
 */

import { useState, useEffect, useCallback } from 'react'
import { checkLoginStatus, submitLogin } from '../api/client'

export function useAuth() {
  const [isLoggedIn, setIsLoggedIn] = useState(false)
  const [loading, setLoading] = useState(false)
  const [checking, setChecking] = useState(true)
  const [error, setError] = useState<string | null>(null)

  // 初始检查登录状态
  useEffect(() => {
    let mounted = true
    setChecking(true)
    checkLoginStatus()
      .then((status) => {
        if (mounted) {
          setIsLoggedIn(status.logged_in)
          setChecking(false)
        }
      })
      .catch(() => {
        if (mounted) {
          setIsLoggedIn(false)
          setChecking(false)
        }
      })
    return () => { mounted = false }
  }, [])

  const login = useCallback(async (formData: Record<string, string>) => {
    setLoading(true)
    setError(null)
    try {
      const result = await submitLogin(formData)
      if (result.success) {
        // 提交后检查登录状态
        const status = await checkLoginStatus()
        setIsLoggedIn(status.logged_in)
      } else {
        setError(result.error || '登录失败，请检查用户名和密码')
      }
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : '登录请求失败'
      setError(msg)
    } finally {
      setLoading(false)
    }
  }, [])

  const logout = useCallback(() => {
    setIsLoggedIn(false)
    window.location.href = '/login'
  }, [])

  return { isLoggedIn, login, logout, loading, checking, error }
}

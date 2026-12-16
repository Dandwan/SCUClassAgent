/**
 * 启动弹窗状态 Hook（任务 011 s5）
 *
 * App 挂载时只请求一次 `GET /api/intro/status`。使用模块级 Promise 缓存，
 * 即使 React StrictMode 双挂载 effect 也只产生一次网络请求，避免第二次
 * 请求拿到 `show: false` 导致弹窗闪烁。不使用 localStorage / sessionStorage：
 * 「只弹一次」完全由后端进程内存决定，重启后端后恢复展示。
 */

import { useCallback, useEffect, useState } from 'react'
import { fetchIntroStatus } from '../api/client'

let introStatusPromise: Promise<boolean> | null = null

function loadIntroStatus(): Promise<boolean> {
  if (!introStatusPromise) {
    introStatusPromise = fetchIntroStatus()
      .then((res) => res.success && res.data?.show === true)
      .catch(() => false)
  }
  return introStatusPromise
}

export function useIntro() {
  const [show, setShow] = useState(false)

  useEffect(() => {
    let active = true
    void loadIntroStatus().then((value) => {
      if (active) setShow(value)
    })
    return () => {
      active = false
    }
  }, [])

  const dismiss = useCallback(() => setShow(false), [])

  return { show, dismiss }
}

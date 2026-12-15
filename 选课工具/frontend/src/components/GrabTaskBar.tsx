/**
 * 抢课任务栏 — 全局导航栏中的抢课状态指示器
 *
 * 显示当前用户所有抢课任务的概要状态：
 * - 无任务 → 隐藏
 * - 有运行中/等待任务 → 橙色 🟠 徽标
 * - 有需要验证码的任务 → 红色 🔴 徽标
 * - 仅已完成/已停止 → 灰色 ⚪ 徽标
 *
 * 点击展开下拉面板，显示每个任务的详细状态和操作按钮。
 */
import { useEffect, useState, useRef, useCallback } from 'react'
import { useNavigate } from 'react-router-dom'
import { listGrabTasks, stopGrab } from '../api/client'
import type { GrabStatusData } from '../api/client'

export default function GrabTaskBar() {
  const [tasks, setTasks] = useState<GrabStatusData[]>([])
  const [open, setOpen] = useState(false)
  const [stopping, setStopping] = useState<Set<string>>(new Set())
  const panelRef = useRef<HTMLDivElement>(null)
  const navigate = useNavigate()

  const handleStop = useCallback(async (taskId: string) => {
    setStopping(prev => new Set(prev).add(taskId))
    try {
      await stopGrab(taskId)
    } catch { /* 忽略 */ }
    setStopping(prev => { const next = new Set(prev); next.delete(taskId); return next })
  }, [])

  const handleOpenDetail = useCallback((taskId: string) => {
    setOpen(false)
    sessionStorage.setItem('grabTaskId', taskId)
    navigate('/courses')
  }, [navigate])

  // 轮询抢课任务列表（仅登录后）
  useEffect(() => {
    let cancelled = false
    const poll = async () => {
      try {
        const res = await listGrabTasks()
        if (!cancelled && res.success && res.data) {
          setTasks(res.data.tasks)
        }
      } catch (e) {
        console.warn('[GrabTaskBar] poll failed:', e)
      }
    }
    poll()
    const id = setInterval(poll, 3000)
    return () => { cancelled = true; clearInterval(id) }
  }, [])

  // 点击外部关闭面板
  useEffect(() => {
    if (!open) return
    const handler = (e: MouseEvent) => {
      if (panelRef.current && !panelRef.current.contains(e.target as Node)) {
        setOpen(false)
      }
    }
    document.addEventListener('mousedown', handler)
    return () => document.removeEventListener('mousedown', handler)
  }, [open])

  const active = tasks.filter(t => t.status === 'running' || t.status === 'waiting')
  const captcha = tasks.filter(t => t.status === 'captcha')
  const done = tasks.filter(t => t.status === 'completed' || t.status === 'stopped')

  // 没有任务 → 隐藏
  if (tasks.length === 0) return null

  // 只有已完成/已停止的任务 → 隐藏（仍在列表的旧任务）
  if (active.length === 0 && captcha.length === 0) return null

  const badgeColor = captcha.length > 0 ? '#d32f2f' : active.length > 0 ? '#e65100' : '#888'
  const badgeText = captcha.length > 0 ? '🔴' : active.length > 0 ? `⏰` : '⚪'
  const taskCount = active.length + captcha.length

  return (
    <div ref={panelRef} style={{ position: 'relative' }}>
      {/* 徽标按钮 */}
      <button
        onClick={() => setOpen(o => !o)}
        title={`${taskCount} 个活跃抢课任务`}
        style={{
          background: 'rgba(255,255,255,0.15)',
          color: '#fff',
          border: '1px solid rgba(255,255,255,0.3)',
          borderRadius: 4,
          padding: '6px 12px',
          cursor: 'pointer',
          fontSize: 14,
          display: 'flex',
          alignItems: 'center',
          gap: 6,
        }}
      >
        <span>{badgeText}</span>
        <span>抢课</span>
        <span style={{
          background: badgeColor,
          color: '#fff',
          borderRadius: 10,
          padding: '0 6px',
          fontSize: 11,
          fontWeight: 700,
          lineHeight: '18px',
          minWidth: 18,
          textAlign: 'center',
        }}>
          {taskCount}
        </span>
      </button>

      {/* 下拉面板 */}
      {open && (
        <div style={{
          position: 'absolute',
          top: '100%',
          right: 0,
          marginTop: 6,
          background: '#fff',
          borderRadius: 8,
          boxShadow: '0 4px 20px rgba(0,0,0,0.15)',
          minWidth: 320,
          maxWidth: 400,
          maxHeight: 400,
          overflow: 'auto',
          zIndex: 1000,
          padding: 12,
          color: '#333',
        }}>
          <div style={{ fontSize: 14, fontWeight: 600, marginBottom: 10, color: '#444' }}>
            ⏰ 抢课任务
            <span style={{ fontSize: 12, fontWeight: 400, color: '#999', marginLeft: 8 }}>
              {tasks.length} 个任务 · {active.length} 活跃
            </span>
          </div>

          {/* 活跃任务 */}
          {[...captcha, ...active].map(task => (
            <div key={task.task_id} style={{
              padding: '8px 10px',
              borderRadius: 6,
              marginBottom: 6,
              background: task.status === 'captcha' ? '#fff3e0' : '#f5f5f5',
              border: task.status === 'captcha' ? '1px solid #ffe0b2' : '1px solid transparent',
            }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4 }}>
                <span style={{ fontSize: 13, fontWeight: 600, color: '#333' }}>
                  📋 {task.task_id}
                </span>
                <span style={{
                  fontSize: 11, padding: '1px 6px', borderRadius: 3,
                  background: task.status === 'captcha' ? '#fff3e0'
                    : task.status === 'running' ? '#e3f2fd'
                      : '#f5f5f5',
                  color: task.status === 'captcha' ? '#e65100'
                    : task.status === 'running' ? '#1976d2'
                      : '#888',
                  fontWeight: 500,
                }}>
                  {task.status === 'captcha' ? '🔒 待验证码'
                    : task.status === 'running' ? '⚡ 运行中'
                      : task.status === 'waiting' ? '⏳ 等待中'
                        : task.status}
                </span>
              </div>
              <div style={{ display: 'flex', gap: 8, fontSize: 12, color: '#888', marginBottom: 6 }}>
                <span>共 {task.total} 门</span>
                <span>✅ {task.success}</span>
                <span>❌ {task.failed}</span>
                <span>🔒 {task.blocked}</span>
                <span>⏳ {task.pending}</span>
              </div>
              <div style={{ display: 'flex', gap: 6, justifyContent: 'flex-end' }}>
                <button
                  onClick={() => handleOpenDetail(task.task_id)}
                  style={{
                    padding: '3px 10px', border: '1px solid #ddd', borderRadius: 3,
                    background: '#fff', cursor: 'pointer', fontSize: 12, color: '#555',
                  }}
                >
                  详情
                </button>
                <button
                  onClick={() => handleStop(task.task_id)}
                  disabled={stopping.has(task.task_id)}
                  style={{
                    padding: '3px 10px', border: '1px solid #e0e0e0', borderRadius: 3,
                    background: stopping.has(task.task_id) ? '#f5f5f5' : '#fff',
                    cursor: stopping.has(task.task_id) ? 'default' : 'pointer',
                    fontSize: 12, color: '#c62828',
                  }}
                >
                  {stopping.has(task.task_id) ? '停止中...' : '停止'}
                </button>
              </div>
            </div>
          ))}

          {/* 已完成/已停止（缩略显示） */}
          {done.length > 0 && (
            <>
              <div style={{
                fontSize: 12, color: '#999', margin: '8px 0 4px',
                borderTop: '1px solid #eee', paddingTop: 8,
              }}>
                历史任务（{done.length}）
              </div>
              {done.map(task => (
                <div key={task.task_id} style={{
                  display: 'flex', justifyContent: 'space-between',
                  alignItems: 'center', padding: '4px 8px', fontSize: 12, color: '#999',
                }}>
                  <span>📋 {task.task_id}</span>
                  <span>
                    {task.status === 'completed' ? '✅ 已完成' : '⏹ 已停止'}
                    {' · '}{task.success}/{task.total} 成功
                  </span>
                </div>
              ))}
            </>
          )}
        </div>
      )}
    </div>
  )
}

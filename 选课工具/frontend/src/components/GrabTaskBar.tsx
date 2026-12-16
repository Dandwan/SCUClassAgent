/**
 * 抢课任务栏 — 全局顶栏中的抢课状态指示器（任务 010 s1 重做视觉）
 *
 * 保留原有行为：
 * - 每 3 秒轮询任务列表；无活跃任务时隐藏。
 * - 有运行中/等待任务显示橙色徽标，有需要验证码的任务显示红色徽标。
 * - 展开下拉显示任务进度；「详情」进入课程页（验证码入口由课程页弹窗承接），
 *   「停止」调用 stopGrab。
 */
import { useEffect, useState, useRef, useCallback } from 'react'
import { useNavigate } from 'react-router-dom'
import { listGrabTasks, stopGrab } from '../api/client'
import type { GrabStatusData } from '../api/client'

function statusMeta(task: GrabStatusData): { label: string; cls: string } {
  switch (task.status) {
    case 'captcha':
      return { label: '待验证码', cls: 'tag warning' }
    case 'running':
      return { label: '运行中', cls: 'tag blue' }
    case 'waiting':
      return { label: '等待中', cls: 'tag' }
    case 'completed':
      return { label: '已完成', cls: 'tag success' }
    case 'stopped':
      return { label: '已停止', cls: 'tag' }
    default:
      return { label: task.status, cls: 'tag' }
  }
}

export default function GrabTaskBar() {
  const [tasks, setTasks] = useState<GrabStatusData[]>([])
  const [open, setOpen] = useState(false)
  const [stopping, setStopping] = useState<Set<string>>(new Set())
  const panelRef = useRef<HTMLDivElement>(null)
  const navigate = useNavigate()

  const handleStop = useCallback(async (taskId: string) => {
    setStopping((prev) => new Set(prev).add(taskId))
    try {
      await stopGrab(taskId)
    } catch {
      /* 忽略停止失败，下次轮询会刷新真实状态 */
    }
    setStopping((prev) => {
      const next = new Set(prev)
      next.delete(taskId)
      return next
    })
  }, [])

  const handleOpenDetail = useCallback(
    (taskId: string) => {
      setOpen(false)
      sessionStorage.setItem('grabTaskId', taskId)
      navigate('/courses')
    },
    [navigate],
  )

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
    return () => {
      cancelled = true
      clearInterval(id)
    }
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

  const active = tasks.filter((t) => t.status === 'running' || t.status === 'waiting')
  const captcha = tasks.filter((t) => t.status === 'captcha')
  const done = tasks.filter((t) => t.status === 'completed' || t.status === 'stopped')

  // 没有活跃或待验证码任务 → 隐藏
  if (active.length === 0 && captcha.length === 0) return null

  const taskCount = active.length + captcha.length
  const hasCaptcha = captcha.length > 0

  return (
    <div className="grab" ref={panelRef}>
      <button
        type="button"
        className="btn tonal sm grab-trigger"
        onClick={() => setOpen((o) => !o)}
        title={`${taskCount} 个活跃抢课任务`}
        aria-expanded={open}
      >
        <span className={`grab-dot${hasCaptcha ? ' captcha' : ''}`} aria-hidden="true" />
        <span>抢课</span>
        <span className={`grab-badge${hasCaptcha ? ' captcha' : ''}`}>{taskCount}</span>
      </button>

      {open && (
        <div className="grab-panel">
          <div className="grab-panel-head">
            ⏰ 抢课任务
            <span>{tasks.length} 个任务 · {active.length} 活跃</span>
          </div>

          {[...captcha, ...active].map((task) => {
            const meta = statusMeta(task)
            return (
              <div
                key={task.task_id}
                className={`grab-task${task.status === 'captcha' ? ' captcha' : ''}`}
              >
                <div className="grab-task-head">
                  <strong>📋 {task.task_id}</strong>
                  <span className={meta.cls}>{meta.label}</span>
                </div>
                <div className="grab-task-meta">
                  <span>共 {task.total} 门</span>
                  <span>✅ {task.success}</span>
                  <span>❌ {task.failed}</span>
                  <span>🔒 {task.blocked}</span>
                  <span>⏳ {task.pending}</span>
                </div>
                <div className="grab-task-actions">
                  <button
                    type="button"
                    className="btn ghost sm"
                    onClick={() => handleOpenDetail(task.task_id)}
                  >
                    详情
                  </button>
                  <button
                    type="button"
                    className="btn ghost sm danger"
                    onClick={() => handleStop(task.task_id)}
                    disabled={stopping.has(task.task_id)}
                  >
                    {stopping.has(task.task_id) ? '停止中...' : '停止'}
                  </button>
                </div>
              </div>
            )
          })}

          {done.length > 0 && (
            <div className="grab-history">
              <div className="grab-history-title">历史任务（{done.length}）</div>
              {done.map((task) => (
                <div key={task.task_id} className="grab-history-item">
                  <span>📋 {task.task_id}</span>
                  <span>
                    {task.status === 'completed' ? '✅ 已完成' : '⏹ 已停止'}
                    {' · '}
                    {task.success}/{task.total} 成功
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  )
}

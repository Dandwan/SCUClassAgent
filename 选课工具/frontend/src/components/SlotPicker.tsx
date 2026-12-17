/**
 * 课程位置筛选弹窗（任务 013 s4）
 *
 * 7 天 × 12 节网格，点击或 pointer 拖动连续选择/取消格子。
 * 当前真实课表的已选课程以半透明块叠加并标注「已选」，点击可选中其占用格子。
 * 筛选语义：课程**全部**上课节次都落在所选格子内才保留。
 * Esc 关闭、打开时焦点进入弹窗、关闭时归还焦点，格子与已选课程块均可键盘操作。
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { PointerEvent as ReactPointerEvent } from 'react'
import type { ScheduleCourse } from '../api/client'
import type { SlotSelection } from './FilterBar'

const WEEKDAY_LABELS = ['周一', '周二', '周三', '周四', '周五', '周六', '周日']

/** 四川大学 12 节作息起始时间（与 ScheduleGrid 保持一致）。 */
const PERIOD_TIMES: ReadonlyArray<readonly [string, string]> = [
  ['08:15', '09:00'], ['09:10', '09:55'], ['10:15', '11:00'], ['11:10', '11:55'],
  ['13:50', '14:35'], ['14:45', '15:30'], ['15:40', '16:25'], ['16:45', '17:30'],
  ['17:40', '18:25'], ['19:20', '20:05'], ['20:15', '21:00'], ['21:10', '21:55'],
]

interface SlotPickerProps {
  open: boolean
  /** 当前已应用的位置筛选，用于弹窗初始状态。 */
  slots: SlotSelection[]
  /** 当前真实课表，用于叠加已选课程。 */
  schedule: ScheduleCourse[]
  onApply: (slots: SlotSelection[]) => void
  onClose: () => void
}

interface SelectedBlock {
  key: string
  course: ScheduleCourse
  weekday: number
  startPeriod: number
  duration: number
}

const slotKey = (weekday: number, period: number) => `${weekday}-${period}`

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max)
}

/** 将已选集合转为按周次/节次排序的数组。 */
function toSlots(draft: Set<string>): SlotSelection[] {
  return [...draft]
    .map((key) => {
      const [weekday, period] = key.split('-').map(Number)
      return { weekday, period }
    })
    .filter((slot) => Number.isFinite(slot.weekday) && Number.isFinite(slot.period))
    .sort((a, b) => a.weekday - b.weekday || a.period - b.period)
}

export default function SlotPicker({
  open,
  slots,
  schedule,
  onApply,
  onClose,
}: SlotPickerProps) {
  const [draft, setDraft] = useState<Set<string>>(new Set())
  const dialogRef = useRef<HTMLDivElement>(null)
  const gridRef = useRef<HTMLDivElement>(null)
  const previousFocusRef = useRef<HTMLElement | null>(null)
  const draggingRef = useRef<'add' | 'remove' | null>(null)

  // 打开时用已应用筛选初始化草稿。
  useEffect(() => {
    if (!open) return
    setDraft(new Set(slots.map((slot) => slotKey(slot.weekday, slot.period))))
  }, [open, slots])

  // 打开时聚焦弹窗，关闭时归还焦点。
  useEffect(() => {
    if (!open) return
    previousFocusRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null
    const timer = window.setTimeout(() => dialogRef.current?.focus(), 0)
    return () => {
      window.clearTimeout(timer)
      const previous = previousFocusRef.current
      if (previous && document.contains(previous)) {
        previous.focus()
      }
    }
  }, [open])

  // Esc 关闭。
  useEffect(() => {
    if (!open) return
    const handler = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation()
        onClose()
      }
    }
    window.addEventListener('keydown', handler)
    return () => window.removeEventListener('keydown', handler)
  }, [open, onClose])

  const setCell = useCallback((weekday: number, period: number, mode: 'add' | 'remove') => {
    setDraft((prev) => {
      const key = slotKey(weekday, period)
      const has = prev.has(key)
      if (mode === 'add' ? has : !has) return prev
      const next = new Set(prev)
      if (mode === 'add') next.add(key)
      else next.delete(key)
      return next
    })
  }, [])

  /** 读取事件目标上的格子坐标；非格子元素返回 null。 */
  const cellFromTarget = useCallback((target: EventTarget | null): { weekday: number; period: number } | null => {
    if (!(target instanceof Element)) return null
    const cell = target.closest<HTMLElement>('[data-slot]')
    if (!cell) return null
    const [weekday, period] = (cell.dataset.slot ?? '').split('-').map(Number)
    if (!Number.isFinite(weekday) || !Number.isFinite(period)) return null
    return { weekday, period }
  }, [])

  const handlePointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.pointerType === 'mouse' && event.button !== 0) return
    const cell = cellFromTarget(event.target)
    if (!cell) return // 已选课程块由自身点击处理，不启动拖选
    event.preventDefault()
    const mode = draft.has(slotKey(cell.weekday, cell.period)) ? 'remove' : 'add'
    draggingRef.current = mode
    setCell(cell.weekday, cell.period, mode)
    gridRef.current?.setPointerCapture?.(event.pointerId)
  }

  const handlePointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const mode = draggingRef.current
    if (!mode) return
    const element = document.elementFromPoint(event.clientX, event.clientY)
    const cell = cellFromTarget(element)
    if (cell) setCell(cell.weekday, cell.period, mode)
  }

  const endDrag = () => {
    draggingRef.current = null
  }

  // 已选课程块：每个 time_slot 渲染一个「已选」叠加块。
  // 仅作视觉标注（`pointer-events: none`），不拦截格子的点击与拖动。
  const blocks = useMemo<SelectedBlock[]>(() => {
    const result: SelectedBlock[] = []
    schedule.forEach((course) => {
      course.time_slots.forEach((slot, index) => {
        const weekday = clamp(slot.weekday, 1, 7)
        const startPeriod = clamp(slot.start_period, 1, 12)
        const duration = clamp(slot.duration, 1, 13 - startPeriod)
        result.push({
          key: `${course.course_code}-${course.seq_code}-${index}`,
          course,
          weekday,
          startPeriod,
          duration,
        })
      })
    })
    return result
  }, [schedule])

  const handleApply = () => {
    onApply(toSlots(draft))
    onClose()
  }

  if (!open) return null

  return (
    <>
      <div className="modal-scrim open" onClick={onClose} aria-hidden="true" />
      <div
        className="modal slot-modal open"
        role="dialog"
        aria-modal="true"
        aria-label="按课程位置筛选"
        ref={dialogRef}
        tabIndex={-1}
      >
        <div className="modal-head">
          <div>
            <p className="overline">按课程位置筛选</p>
            <h2>选择上课时间</h2>
          </div>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="关闭">✕</button>
        </div>

        <div className="modal-body">
          <p className="slot-hint">
            点击或拖动选择格子；课程<strong>全部</strong>上课节次都落在所选格子内才会显示。
          </p>
          <div className="slot-grid-scroll">
            <div
              className="slot-grid"
              ref={gridRef}
              onPointerDown={handlePointerDown}
              onPointerMove={handlePointerMove}
              onPointerUp={endDrag}
              onPointerCancel={endDrag}
            >
              <div className="slot-head slot-corner">节次</div>
              {WEEKDAY_LABELS.map((label, index) => (
                <div className="slot-head" key={label} style={{ gridColumn: index + 2, gridRow: 1 }}>
                  {label}
                </div>
              ))}

              {PERIOD_TIMES.map(([start], index) => {
                const period = index + 1
                return (
                  <div className="slot-time" key={`time-${period}`} style={{ gridColumn: 1, gridRow: period + 1 }}>
                    <b>{period}</b>
                    <span>{start}</span>
                  </div>
                )
              })}

              {PERIOD_TIMES.map(([, end], index) => {
                const period = index + 1
                return WEEKDAY_LABELS.map((label, dayIndex) => {
                  const weekday = dayIndex + 1
                  const key = slotKey(weekday, period)
                  const selected = draft.has(key)
                  return (
                    <button
                      type="button"
                      key={key}
                      data-slot={key}
                      className={`slot-cell${selected ? ' selected' : ''}`}
                      style={{ gridColumn: weekday + 1, gridRow: period + 1 }}
                      aria-pressed={selected}
                      aria-label={`${label} 第 ${period} 节 ${PERIOD_TIMES[index]![0]}–${end}`}
                      onClick={(event) => {
                        // 鼠标/触摸已在 pointerdown 处理，仅键盘触发的 click 在此切换。
                        if (event.detail === 0) {
                          setCell(weekday, period, selected ? 'remove' : 'add')
                        }
                      }}
                    >
                      {selected ? '✓' : ''}
                    </button>
                  )
                })
              })}

              {blocks.map((block) => (
                <div
                  key={block.key}
                  className="slot-selected-block"
                  style={{
                    gridColumn: block.weekday + 1,
                    gridRow: `${block.startPeriod + 1} / span ${block.duration}`,
                  }}
                  title={`${block.course.name} · 已选`}
                >
                  <b>{block.course.name}</b>
                  <span>已选</span>
                </div>
              ))}
            </div>
          </div>
        </div>

        <div className="modal-foot slot-foot">
          <span className="slot-count">已选 <strong>{draft.size}</strong> 个位置</span>
          <div className="slot-foot-actions">
            <button
              type="button"
              className="btn ghost"
              onClick={() => setDraft(new Set())}
              disabled={draft.size === 0}
            >
              清除
            </button>
            <button type="button" className="btn outline" onClick={onClose}>取消</button>
            <button type="button" className="btn primary" onClick={handleApply}>
              应用筛选
            </button>
          </div>
        </div>
      </div>
    </>
  )
}

/**
 * 筛选条件栏组件（任务 010 s2）
 *
 * 视觉按 Demo 重做：胶囊搜索框、模式 Tab、校区胶囊、院系/类别下拉、
 * 仅看有余量 / 隐藏冲突开关、专业联想与重置。
 * 保留原有回调字段与级联重置语义：任何变更都通过 onFilterChange 全量下发。
 */

import { useState, useCallback, useRef, useEffect } from 'react'
import type { FilterOption } from '../api/client'

/** 位置筛选选中的单个格子（周几 + 第几节）。 */
export interface SlotSelection {
  weekday: number
  period: number
}

export interface FilterValues {
  mode: string
  keyword: string
  campus: string
  department: string
  course_category: string
  hideConflict: boolean
  hideFull: boolean
  myMajor: string
  /** 位置筛选：课程全部上课节次都必须落在这些格子内（任务 013 s4）。 */
  slots: SlotSelection[]
}

interface FilterBarProps {
  onFilterChange: (filter: FilterValues) => void
  departments?: FilterOption[]
  categories?: FilterOption[]
  categories2?: FilterOption[]
  /** 专业列表（预提取的全部专业，用于自动补全） */
  majors?: string[]
  /** 当前已选位置格子（由页面持有，用于徽标与筛选变更时保留）。 */
  slots?: SlotSelection[]
  /** 点击「按课程位置」时打开弹窗。 */
  onOpenSlotPicker?: () => void
}

const MODE_OPTIONS = [
  { value: 'free', label: '自由选课' },
  { value: 'plan', label: '计划选课' },
  { value: 'depart', label: '院系选课' },
  { value: 'school', label: '全校选课' },
]

const CAMPUS_OPTIONS = ['望江', '江安', '华西']

const DEFAULT_FILTER: FilterValues = {
  mode: 'free',
  keyword: '',
  campus: '',
  department: '',
  course_category: '',
  hideConflict: true,
  hideFull: true,
  myMajor: '',
  slots: [],
}

export default function FilterBar({
  onFilterChange,
  departments = [],
  categories = [],
  categories2 = [],
  majors = [],
  slots = [],
  onOpenSlotPicker,
}: FilterBarProps) {
  const [mode, setMode] = useState(DEFAULT_FILTER.mode)
  const [keyword, setKeyword] = useState(DEFAULT_FILTER.keyword)
  const [campus, setCampus] = useState(DEFAULT_FILTER.campus)
  const [department, setDepartment] = useState(DEFAULT_FILTER.department)
  const [courseCategory, setCourseCategory] = useState(DEFAULT_FILTER.course_category)
  const [hideConflict, setHideConflict] = useState(DEFAULT_FILTER.hideConflict)
  const [hideFull, setHideFull] = useState(DEFAULT_FILTER.hideFull)
  const [myMajor, setMyMajor] = useState(DEFAULT_FILTER.myMajor)

  // ── 专业自动补全 ──
  const [majorInput, setMajorInput] = useState('')
  const [showSuggestions, setShowSuggestions] = useState(false)
  const [selectedMajor, setSelectedMajor] = useState(false)
  const majorRef = useRef<HTMLDivElement>(null)

  const filteredMajors = majorInput && !selectedMajor
    ? majors.filter(m => m.includes(majorInput)).slice(0, 30)
    : []

  useEffect(() => {
    function handleClickOutside(event: MouseEvent) {
      if (majorRef.current && !majorRef.current.contains(event.target as Node)) {
        setShowSuggestions(false)
      }
    }
    document.addEventListener('mousedown', handleClickOutside)
    return () => document.removeEventListener('mousedown', handleClickOutside)
  }, [])

  const emitChange = useCallback(
    (partial: Partial<FilterValues>) => {
      const next: FilterValues = {
        mode, keyword, campus, department, course_category: courseCategory,
        hideConflict, hideFull, myMajor, slots, ...partial,
      }
      onFilterChange(next)
    },
    [mode, keyword, campus, department, courseCategory, hideConflict, hideFull, myMajor, slots, onFilterChange],
  )

  const handleModeChange = (value: string) => {
    setMode(value)
    emitChange({ mode: value })
  }

  const handleKeywordChange = (value: string) => {
    setKeyword(value)
    emitChange({ keyword: value })
  }

  const handleCampusChange = (value: string) => {
    setCampus(value)
    emitChange({ campus: value })
  }

  const handleDepartmentChange = (value: string) => {
    setDepartment(value)
    emitChange({ department: value })
  }

  const handleCategoryChange = (value: string) => {
    setCourseCategory(value)
    emitChange({ course_category: value })
  }

  const handleConflictToggle = (value: boolean) => {
    setHideConflict(value)
    emitChange({ hideConflict: value })
  }

  const handleFullToggle = (value: boolean) => {
    setHideFull(value)
    emitChange({ hideFull: value })
  }

  const handleMajorInputChange = (value: string) => {
    setMajorInput(value)
    setSelectedMajor(false)
    setShowSuggestions(true)
    if (!value) {
      setMyMajor('')
      emitChange({ myMajor: '' })
    }
  }

  const handleMajorSelect = (major: string) => {
    setMajorInput(major)
    setMyMajor(major)
    setSelectedMajor(true)
    setShowSuggestions(false)
    emitChange({ myMajor: major })
  }

  const handleMajorClear = () => {
    setMajorInput('')
    setMyMajor('')
    setSelectedMajor(false)
    setShowSuggestions(false)
    emitChange({ myMajor: '' })
  }

  const handleMajorFocus = () => {
    if (majorInput && !selectedMajor) setShowSuggestions(true)
  }

  /** 重置全部筛选条件，并级联清空专业与勾选状态 */
  const handleReset = () => {
    setMode(DEFAULT_FILTER.mode)
    setKeyword(DEFAULT_FILTER.keyword)
    setCampus(DEFAULT_FILTER.campus)
    setDepartment(DEFAULT_FILTER.department)
    setCourseCategory(DEFAULT_FILTER.course_category)
    setHideConflict(DEFAULT_FILTER.hideConflict)
    setHideFull(DEFAULT_FILTER.hideFull)
    setMyMajor(DEFAULT_FILTER.myMajor)
    setMajorInput('')
    setSelectedMajor(false)
    setShowSuggestions(false)
    onFilterChange({ ...DEFAULT_FILTER })
  }

  return (
    <div className="card filter-card">
      <label className="searchbar">
        <svg viewBox="0 0 24 24" className="icon" aria-hidden="true">
          <circle cx="10.5" cy="10.5" r="6.5" />
          <path d="M15.5 15.5L21 21" />
        </svg>
        <input
          type="search"
          placeholder="搜索课程名、课程号或教师"
          value={keyword}
          onChange={(event) => handleKeywordChange(event.target.value)}
        />
      </label>

      <div className="mode-tabs" role="tablist" aria-label="选课模式">
        {MODE_OPTIONS.map((option) => (
          <button
            type="button"
            key={option.value}
            role="tab"
            aria-selected={mode === option.value}
            className={`mode-tab${mode === option.value ? ' active' : ''}`}
            onClick={() => handleModeChange(option.value)}
          >
            {option.label}
          </button>
        ))}
      </div>

      <div className="filter-row">
        <div className="chip-group" aria-label="校区筛选">
          {CAMPUS_OPTIONS.map((option) => (
            <button
              type="button"
              key={option}
              className={`chip${campus === option ? ' selected' : ''}`}
              aria-pressed={campus === option}
              onClick={() => handleCampusChange(campus === option ? '' : option)}
            >
              {option}
            </button>
          ))}
        </div>

        <label className="select-field">
          <span>院系</span>
          <select value={department} onChange={(event) => handleDepartmentChange(event.target.value)}>
            <option value="">全部院系</option>
            {departments.map((item) => (
              <option key={item.code} value={item.code}>{item.name}</option>
            ))}
          </select>
        </label>

        <label className="select-field">
          <span>类别</span>
          <select value={courseCategory} onChange={(event) => handleCategoryChange(event.target.value)}>
            <option value="">全部类别</option>
            {categories.map((item) => (
              <option key={item.code} value={item.code}>{item.name}</option>
            ))}
            {categories2.length > 0 && (
              <optgroup label="二级类别">
                {categories2.map((item) => (
                  <option key={`2-${item.code}`} value={item.code}>{item.name}</option>
                ))}
              </optgroup>
            )}
          </select>
        </label>

        <div className="major-combo" ref={majorRef}>
          <input
            type="text"
            className={`major-input${myMajor ? ' active' : ''}`}
            placeholder="输入专业筛选"
            value={majorInput}
            onChange={(event) => handleMajorInputChange(event.target.value)}
            onFocus={handleMajorFocus}
            aria-label="专业筛选"
          />
          {myMajor && (
            <button type="button" className="major-clear" onClick={handleMajorClear} title="清除专业" aria-label="清除专业">
              ✕
            </button>
          )}
          {showSuggestions && filteredMajors.length > 0 && (
            <div className="major-suggest" role="listbox">
              {filteredMajors.map((major) => (
                <button
                  type="button"
                  key={major}
                  role="option"
                  aria-selected={false}
                  className="major-suggest-item"
                  onClick={() => handleMajorSelect(major)}
                  onMouseDown={(event) => event.preventDefault()}
                >
                  {major}
                </button>
              ))}
            </div>
          )}
        </div>

        <label className="switch">
          <input type="checkbox" checked={hideFull} onChange={(event) => handleFullToggle(event.target.checked)} />
          <span>仅看有余量</span>
        </label>
        <label className="switch">
          <input type="checkbox" checked={hideConflict} onChange={(event) => handleConflictToggle(event.target.checked)} />
          <span>隐藏冲突</span>
        </label>

        {onOpenSlotPicker && (
          <button
            type="button"
            className={`chip slot-filter-btn${slots.length > 0 ? ' selected' : ''}`}
            aria-pressed={slots.length > 0}
            onClick={onOpenSlotPicker}
            title="按上课时间格子筛选课程"
          >
            按课程位置
            {slots.length > 0 && <span className="slot-badge">{slots.length}</span>}
          </button>
        )}

        <button type="button" className="text-btn filter-reset" onClick={handleReset}>重置筛选</button>
      </div>
    </div>
  )
}

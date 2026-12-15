/**
 * 筛选条件栏组件
 *
 * 包含：选课模式 Tab、文本搜索框、院系下拉、课程类别下拉、校区下拉、
 *       专业选择器（自动补全）、冲突排除开关。
 * 变更时触发父组件回调。
 */

import { useState, useCallback, useRef, useEffect } from 'react'
import type { FilterOption } from '../api/client'

export interface FilterValues {
  mode: string
  keyword: string
  campus: string
  department: string
  course_category: string
  hideConflict: boolean
  hideFull: boolean
  myMajor: string
}

interface FilterBarProps {
  onFilterChange: (filter: FilterValues) => void
  departments?: FilterOption[]
  categories?: FilterOption[]
  categories2?: FilterOption[]
  /** 专业列表（预提取的全部专业，用于自动补全） */
  majors?: string[]
}

const MODE_OPTIONS = [
  { value: 'free', label: '自由选课' },
  { value: 'plan', label: '方案选课' },
  { value: 'depart', label: '系任选课' },
  { value: 'school', label: '校任选课' },
]

const CAMPUS_OPTIONS = ['', '望江', '江安', '华西']

export default function FilterBar({
  onFilterChange,
  departments = [],
  categories = [],
  categories2 = [],
  majors = [],
}: FilterBarProps) {
  const [mode, setMode] = useState('free')
  const [keyword, setKeyword] = useState('')
  const [campus, setCampus] = useState('')
  const [department, setDepartment] = useState('')
  const [courseCategory, setCourseCategory] = useState('')
  const [hideConflict, setHideConflict] = useState(true)
  const [hideFull, setHideFull] = useState(true)
  const [myMajor, setMyMajor] = useState('')

  // ── 专业自动补全 ──
  const [majorInput, setMajorInput] = useState('')
  const [showSuggestions, setShowSuggestions] = useState(false)
  const [selectedMajor, setSelectedMajor] = useState(false)
  const majorRef = useRef<HTMLDivElement>(null)

  // 基于输入的过滤建议
  const filteredMajors = majorInput && !selectedMajor
    ? majors.filter(m => m.includes(majorInput))
    : []

  // 点击外部关闭建议框
  useEffect(() => {
    function handleClickOutside(e: MouseEvent) {
      if (majorRef.current && !majorRef.current.contains(e.target as Node)) {
        setShowSuggestions(false)
      }
    }
    document.addEventListener('mousedown', handleClickOutside)
    return () => document.removeEventListener('mousedown', handleClickOutside)
  }, [])

  const emitChange = useCallback(
    (partial: Partial<FilterValues>) => {
      const next = { mode, keyword, campus, department, course_category: courseCategory, hideConflict, hideFull, myMajor, ...partial }
      onFilterChange(next)
    },
    [mode, keyword, campus, department, courseCategory, hideConflict, hideFull, myMajor, onFilterChange],
  )

  const handleModeChange = (val: string) => {
    setMode(val)
    emitChange({ mode: val })
  }

  const handleKeywordChange = (val: string) => {
    setKeyword(val)
    emitChange({ keyword: val })
  }

  const handleCampusChange = (val: string) => {
    setCampus(val)
    emitChange({ campus: val })
  }

  const handleDepartmentChange = (val: string) => {
    setDepartment(val)
    emitChange({ department: val })
  }

  const handleCategoryChange = (val: string) => {
    setCourseCategory(val)
    emitChange({ course_category: val })
  }

  const handleConflictToggle = (val: boolean) => {
    setHideConflict(val)
    emitChange({ hideConflict: val })
  }

  const handleFullToggle = (val: boolean) => {
    setHideFull(val)
    emitChange({ hideFull: val })
  }

  // ── 专业操作 ──

  const handleMajorInputChange = (val: string) => {
    setMajorInput(val)
    setSelectedMajor(false)
    setShowSuggestions(true)
    if (!val) {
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
    if (majorInput && !selectedMajor) {
      setShowSuggestions(true)
    }
  }

  return (
    <div style={{
      display: 'flex',
      flexDirection: 'column',
      gap: 8,
      padding: '12px 16px',
      background: '#f5f5f5',
      borderRadius: 8,
    }}>
      {/* 选课模式 Tab */}
      <div style={{ display: 'flex', gap: 4, marginBottom: 4 }}>
        {MODE_OPTIONS.map((opt) => (
          <button
            key={opt.value}
            onClick={() => handleModeChange(opt.value)}
            style={{
              padding: '6px 14px',
              border: `1px solid ${mode === opt.value ? '#1a73e8' : '#ddd'}`,
              borderRadius: 4,
              cursor: 'pointer',
              background: mode === opt.value ? '#1a73e8' : '#fff',
              color: mode === opt.value ? '#fff' : '#555',
              fontSize: 13,
              fontWeight: mode === opt.value ? 600 : 400,
              transition: 'all 0.15s',
            }}
          >
            {opt.label}
          </button>
        ))}
      </div>

      {/* 筛选行 */}
      <div style={{
        display: 'flex',
        gap: 10,
        alignItems: 'center',
        flexWrap: 'wrap',
      }}>
        <input
          type="text"
          placeholder="🔍 搜索课程名/课程号/教师..."
          value={keyword}
          onChange={(e) => handleKeywordChange(e.target.value)}
          style={{
            flex: 1,
            minWidth: 180,
            padding: '7px 10px',
            border: '1px solid #ddd',
            borderRadius: 4,
            fontSize: 13,
          }}
        />

        {/* 开课院系 */}
        <select
          value={department}
          onChange={(e) => handleDepartmentChange(e.target.value)}
          style={{
            padding: '7px 10px',
            border: '1px solid #ddd',
            borderRadius: 4,
            fontSize: 13,
            background: '#fff',
            maxWidth: 160,
          }}
        >
          <option value="">全部院系</option>
          {departments.map((d) => (
            <option key={d.code} value={d.code}>{d.name}</option>
          ))}
        </select>

        {/* 课程类别 */}
        <select
          value={courseCategory}
          onChange={(e) => handleCategoryChange(e.target.value)}
          style={{
            padding: '7px 10px',
            border: '1px solid #ddd',
            borderRadius: 4,
            fontSize: 13,
            background: '#fff',
            maxWidth: 180,
          }}
        >
          <option value="">全部类别</option>
          {categories.map((c) => (
            <option key={c.code} value={c.code}>{c.name}</option>
          ))}
          {categories2.length > 0 && (
            <optgroup label="二级类别">
              {categories2.map((c) => (
                <option key={`2-${c.code}`} value={c.code}>{c.name}</option>
              ))}
            </optgroup>
          )}
        </select>

        {/* 校区 */}
        <select
          value={campus}
          onChange={(e) => handleCampusChange(e.target.value)}
          style={{
            padding: '7px 10px',
            border: '1px solid #ddd',
            borderRadius: 4,
            fontSize: 13,
            background: '#fff',
          }}
        >
          <option value="">全部校区</option>
          {CAMPUS_OPTIONS.filter(Boolean).map((c) => (
            <option key={c} value={c}>{c}</option>
          ))}
        </select>

        {/* 专业选择器（自动补全） */}
        <div ref={majorRef} style={{ position: 'relative', minWidth: 140, maxWidth: 200 }}>
          <div style={{ position: 'relative' }}>
            <input
              type="text"
              placeholder="🏫 输入专业..."
              value={majorInput}
              onChange={(e) => handleMajorInputChange(e.target.value)}
              onFocus={handleMajorFocus}
              style={{
                width: '100%',
                padding: '7px 10px',
                paddingRight: myMajor ? 28 : 10,
                border: myMajor ? '1px solid #1a73e8' : '1px solid #ddd',
                borderRadius: 4,
                fontSize: 13,
                background: '#fff',
                boxSizing: 'border-box',
                outline: myMajor ? '1px solid #1a73e8' : 'none',
              }}
            />
            {myMajor && (
              <button
                onClick={handleMajorClear}
                title="清除专业"
                style={{
                  position: 'absolute',
                  right: 4,
                  top: '50%',
                  transform: 'translateY(-50%)',
                  border: 'none',
                  background: 'none',
                  cursor: 'pointer',
                  color: '#999',
                  fontSize: 14,
                  padding: '2px 4px',
                  lineHeight: 1,
                }}
              >
                ✕
              </button>
            )}
          </div>

          {/* 下拉建议 */}
          {showSuggestions && filteredMajors.length > 0 && (
            <div style={{
              position: 'absolute',
              top: '100%',
              left: 0,
              right: 0,
              background: '#fff',
              border: '1px solid #ddd',
              borderRadius: 4,
              boxShadow: '0 4px 12px rgba(0,0,0,0.12)',
              zIndex: 50,
              maxHeight: 200,
              overflowY: 'auto',
            }}>
              {filteredMajors.map((m) => (
                <div
                  key={m}
                  onClick={() => handleMajorSelect(m)}
                  onMouseDown={(e) => e.preventDefault()}
                  style={{
                    padding: '8px 10px',
                    fontSize: 13,
                    cursor: 'pointer',
                    borderBottom: '1px solid #f0f0f0',
                    transition: 'background 0.1s',
                  }}
                  onMouseEnter={(e) => e.currentTarget.style.background = '#f0f8ff'}
                  onMouseLeave={(e) => e.currentTarget.style.background = '#fff'}
                >
                  {m}
                </div>
              ))}
            </div>
          )}
        </div>

        <label style={{ display: 'flex', alignItems: 'center', gap: 4, fontSize: 13, cursor: 'pointer', whiteSpace: 'nowrap' }}>
          <input
            type="checkbox"
            checked={hideConflict}
            onChange={(e) => handleConflictToggle(e.target.checked)}
          />
          隐藏冲突
        </label>
        <label style={{ display: 'flex', alignItems: 'center', gap: 4, fontSize: 13, cursor: 'pointer', whiteSpace: 'nowrap' }}>
          <input
            type="checkbox"
            checked={hideFull}
            onChange={(e) => handleFullToggle(e.target.checked)}
          />
          隐藏无课余量
        </label>
      </div>
    </div>
  )
}

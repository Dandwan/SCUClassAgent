/**
 * AI 选课「基本要求」表单（任务 007 s3）
 *
 * 编辑并保存按客户端持久化的 PlanSettings 基本要求字段：
 * 专业、年级、校区、预期学分、预计课程量、必选课程名、希望/规避词条、
 * 兴趣/不感兴趣方向与额外注意事项。
 *
 * - 打开时从设置查询填充草稿；服务端值变化时在未编辑状态下同步。
 * - 保存复用现有设置 mutation，展示保存中、成功与失败。
 * - 额外注意事项的默认长文来自后端 settings，本组件不重复硬编码。
 * - 预设词条仅作为勾选候选，取消后仍可再次勾选恢复。
 */

import { useEffect, useRef, useState } from 'react'
import type { CSSProperties } from 'react'
import { usePlanSettings, useUpdatePlanSettings } from '../hooks/usePlans'
import type { PlanSettings } from '../api/client'
import ChipEditor from './ChipEditor'

/** 与后端 config.py 的默认词条保持一致，作为可勾选候选。 */
const REQUIRED_PRESETS = ['英语', '体育']
const PREFERRED_PRESETS = [
  '有趣',
  '轻松',
  '给分高',
  '水课',
  '有价值',
  '老师讲课好',
  '选中概率高',
  '本校区',
  '接受跨校区',
]
const AVOID_PRESETS = ['给分低', '考勤频繁', '作业多', '早八', '晚课']
const INTEREST_PRESETS: string[] = []
const DISINTEREST_PRESETS: string[] = []

const MUTED: CSSProperties = { color: '#888', fontSize: 11, lineHeight: 1.5 }

const FIELD: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: 4,
  fontSize: 12,
  color: '#555',
  flex: '1 1 120px',
  minWidth: 100,
}

const INPUT: CSSProperties = {
  padding: '5px 8px',
  border: '1px solid #ccc',
  borderRadius: 4,
  fontSize: 12,
  width: '100%',
  boxSizing: 'border-box',
}

const SECTION: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: 5,
  fontSize: 12,
  color: '#555',
}

const ROW: CSSProperties = {
  display: 'flex',
  gap: 8,
  flexWrap: 'wrap',
}

function toNumber(value: string): number {
  const parsed = Number(value)
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : 0
}

type Feedback = { kind: 'success' | 'error'; text: string } | null

/**
 * 以最新服务端设置为底，仅覆盖本表单负责的字段。
 * 作息、换校区用时、睡眠/午觉/压力权重等由其他面板维护，保持服务端最新值，
 * 避免一份未保存的旧草稿把另一边刚保存的结果覆盖掉。
 */
function mergeOwnedSettings(base: PlanSettings, draft: PlanSettings): PlanSettings {
  return {
    ...base,
    my_major: draft.my_major,
    my_grade: draft.my_grade,
    campus: draft.campus,
    expected_credits: draft.expected_credits,
    expected_course_count: draft.expected_course_count,
    required_courses: draft.required_courses,
    preferred_tags: draft.preferred_tags,
    avoid_tags: draft.avoid_tags,
    interest_directions: draft.interest_directions,
    disinterest_directions: draft.disinterest_directions,
    extra_notes: draft.extra_notes,
  }
}

export default function BasicRequirementsForm() {
  const settingsQuery = usePlanSettings()
  const updateMutation = useUpdatePlanSettings()
  const [draft, setDraft] = useState<PlanSettings | null>(null)
  const [dirty, setDirty] = useState(false)
  const [feedback, setFeedback] = useState<Feedback>(null)
  const lastSyncedRef = useRef<PlanSettings | null>(null)

  // 设置加载完成或服务端值变化时同步草稿；用户正在编辑（dirty）时不覆盖，
  // 也不因保存后 dirty 变化而用旧缓存覆盖刚保存的结果。
  useEffect(() => {
    const data = settingsQuery.data
    if (!data) return
    if (lastSyncedRef.current === data) return
    lastSyncedRef.current = data
    if (!dirty) setDraft(data)
  }, [settingsQuery.data, dirty])

  const update = <K extends keyof PlanSettings>(key: K, value: PlanSettings[K]) => {
    setDraft((prev) => (prev ? { ...prev, [key]: value } : prev))
    setDirty(true)
    setFeedback(null)
  }

  const handleSave = () => {
    if (!draft) return
    // 以最新服务端设置为底合并，避免用旧草稿回写作息、换校区用时等非本表单字段。
    // 服务端设置尚未加载时没有可信底稿，回退为保存当前草稿（现有行为）。
    const payload = settingsQuery.data ? mergeOwnedSettings(settingsQuery.data, draft) : draft
    updateMutation.mutate(payload, {
      onSuccess: (saved) => {
        setDraft(saved)
        setDirty(false)
        setFeedback({ kind: 'success', text: '已保存' })
      },
      onError: (error) => {
        setFeedback({
          kind: 'error',
          text: `保存失败：${error instanceof Error ? error.message : '未知错误'}`,
        })
      },
    })
  }

  if (!draft) {
    if (settingsQuery.error) {
      return (
        <div style={{ color: '#c62828', fontSize: 12 }}>
          {settingsQuery.error instanceof Error
            ? settingsQuery.error.message
            : '基本要求加载失败'}
        </div>
      )
    }
    return <div style={MUTED}>加载基本要求中...</div>
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
      <div style={MUTED}>
        这些要求会作为偏好注入 AI 对话，并参与软提示；只有余量与时间冲突会硬性影响可选性。
      </div>

      <div style={ROW}>
        <label style={FIELD}>
          专业
          <input
            value={draft.my_major ?? ''}
            onChange={(event) => update('my_major', event.target.value)}
            style={INPUT}
            placeholder="如：计算机科学与技术"
          />
        </label>
        <label style={{ ...FIELD, flex: '0 0 90px' }}>
          年级
          <input
            value={draft.my_grade ?? ''}
            onChange={(event) => update('my_grade', event.target.value)}
            style={INPUT}
            placeholder="如：2024"
          />
        </label>
      </div>

      <div style={ROW}>
        <label style={{ ...FIELD, flex: '1 1 160px' }}>
          校区
          <input
            value={draft.campus ?? ''}
            onChange={(event) => update('campus', event.target.value)}
            style={INPUT}
            placeholder="如：江安校区"
          />
        </label>
        <label style={{ ...FIELD, flex: '0 0 96px' }}>
          预期学分
          <input
            type="number"
            min={0}
            step={0.5}
            value={draft.expected_credits ?? 0}
            onChange={(event) => update('expected_credits', toNumber(event.target.value))}
            style={INPUT}
          />
        </label>
        <label style={{ ...FIELD, flex: '0 0 96px' }}>
          预计课程量
          <input
            type="number"
            min={0}
            step={1}
            value={draft.expected_course_count ?? 0}
            onChange={(event) => update('expected_course_count', toNumber(event.target.value))}
            style={INPUT}
          />
        </label>
      </div>

      <div style={SECTION}>
        <span>必选课程名</span>
        <ChipEditor
          presets={REQUIRED_PRESETS}
          value={draft.required_courses ?? []}
          onChange={(next) => update('required_courses', next)}
          placeholder="如：大学物理"
        />
      </div>

      <div style={SECTION}>
        <span>希望类型</span>
        <ChipEditor
          presets={PREFERRED_PRESETS}
          value={draft.preferred_tags ?? []}
          onChange={(next) => update('preferred_tags', next)}
          placeholder="如：小班教学"
        />
      </div>

      <div style={SECTION}>
        <span>规避类型</span>
        <ChipEditor
          presets={AVOID_PRESETS}
          value={draft.avoid_tags ?? []}
          onChange={(next) => update('avoid_tags', next)}
          placeholder="如：连续四节"
        />
      </div>

      <div style={SECTION}>
        <span>感兴趣方向</span>
        <ChipEditor
          presets={INTEREST_PRESETS}
          value={draft.interest_directions ?? []}
          onChange={(next) => update('interest_directions', next)}
          placeholder="如：人工智能"
        />
      </div>

      <div style={SECTION}>
        <span>不感兴趣方向</span>
        <ChipEditor
          presets={DISINTEREST_PRESETS}
          value={draft.disinterest_directions ?? []}
          onChange={(next) => update('disinterest_directions', next)}
          placeholder="如：纯理论"
        />
      </div>

      <label style={SECTION}>
        额外注意事项
        <textarea
          value={draft.extra_notes ?? ''}
          onChange={(event) => update('extra_notes', event.target.value)}
          rows={4}
          style={{ ...INPUT, resize: 'vertical' }}
          placeholder="默认内容来自后端设置，可直接修改"
        />
      </label>

      <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
        <button
          type="button"
          onClick={handleSave}
          disabled={updateMutation.isPending}
          style={{
            padding: '6px 14px',
            border: '1px solid #1a73e8',
            background: updateMutation.isPending ? '#c5c5c5' : '#1a73e8',
            borderColor: updateMutation.isPending ? '#c5c5c5' : '#1a73e8',
            color: '#fff',
            borderRadius: 4,
            cursor: updateMutation.isPending ? 'not-allowed' : 'pointer',
            fontSize: 13,
          }}
        >
          {updateMutation.isPending ? '保存中…' : '保存基本要求'}
        </button>
        {feedback && (
          <span
            style={{
              fontSize: 12,
              color: feedback.kind === 'success' ? '#2e7d32' : '#c62828',
            }}
          >
            {feedback.text}
          </span>
        )}
      </div>
    </div>
  )
}

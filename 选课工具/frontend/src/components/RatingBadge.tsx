/**
 * 课程评分徽标（任务 010 s9）
 *
 * 用于课程卡标题旁显示均分（如 `4.3 ★`）。无均分或无评价时不渲染。
 * 数据来源由调用方通过 `useRatingsResolveBatch` 提供（任务 010 s10 接线）。
 */

import { formatScore } from './ratingDisplay'

interface RatingBadgeProps {
  avg: number | null | undefined
  count?: number
  className?: string
}

export default function RatingBadge({ avg, count, className }: RatingBadgeProps) {
  if (avg === null || avg === undefined) return null
  if (count !== undefined && count <= 0) return null
  return (
    <span
      className={className ? `rating-badge ${className}` : 'rating-badge'}
      title={count !== undefined ? `${count} 条评价` : '课程均分'}
    >
      {formatScore(avg)} ★
    </span>
  )
}

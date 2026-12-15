/**
 * 登录凭据本地存储工具
 *
 * 使用 localStorage 明文保存登录账号密码（用户明确选择的方案），
 * 仅供登录页读写。本模块不依赖 React，不涉及网络。
 *
 * 存储键：scuclass.login.credentials.v1
 * 存储结构：JSON 数组 [{ username, password, lastUsedAt }]，
 * 读写时均按 lastUsedAt 降序排列。
 *
 * 健壮性约定：JSON 损坏、顶层非数组、条目字段非法时过滤并降级为空列表；
 * localStorage 读写异常（隐私模式、配额）不向调用方抛出；不打印任何凭据值。
 */

export interface SavedCredentialMeta {
  username: string
  lastUsedAt: number
}

export interface SavedCredential {
  username: string
  password: string
  lastUsedAt: number
}

const STORAGE_KEY = 'scuclass.login.credentials.v1'

function isValidEntry(value: unknown): value is SavedCredential {
  if (typeof value !== 'object' || value === null) return false
  const entry = value as Record<string, unknown>
  return (
    typeof entry.username === 'string' &&
    entry.username.length > 0 &&
    typeof entry.password === 'string' &&
    typeof entry.lastUsedAt === 'number' &&
    Number.isFinite(entry.lastUsedAt)
  )
}

function sortByLastUsedDesc(entries: SavedCredential[]): SavedCredential[] {
  return entries.sort((a, b) => b.lastUsedAt - a.lastUsedAt)
}

function readAll(): SavedCredential[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) return []
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    return sortByLastUsedDesc(parsed.filter(isValidEntry))
  } catch {
    // localStorage 不可用或 JSON 损坏：降级为空列表
    return []
  }
}

function writeAll(entries: SavedCredential[]): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(entries))
  } catch {
    // 隐私模式/配额不足：静默降级，只给一条不含凭据内容的提示
    console.warn('无法保存登录凭据到本地存储')
  }
}

function toMeta(entry: SavedCredential): SavedCredentialMeta {
  return { username: entry.username, lastUsedAt: entry.lastUsedAt }
}

/** 返回按最近使用降序的账号元信息，供下拉框与默认选中（不含密码）。 */
export function listCredentialMetas(): SavedCredentialMeta[] {
  return readAll().map(toMeta)
}

/** 按用户名取完整凭据，供填充时即时读取。 */
export function getCredential(username: string): SavedCredential | null {
  return readAll().find((entry) => entry.username === username) ?? null
}

/** 登录成功后新增或更新该账号，将 lastUsedAt 置为当前时间，返回新的元信息列表。 */
export function upsertCredential(username: string, password: string): SavedCredentialMeta[] {
  const trimmed = username.trim()
  if (!trimmed) return listCredentialMetas()
  const entries = readAll().filter((entry) => entry.username !== trimmed)
  // 单调递增：同一毫秒内连续写入时仍能保证最近使用的账号排在最前
  const latest = entries.reduce((max, entry) => Math.max(max, entry.lastUsedAt), 0)
  entries.push({ username: trimmed, password, lastUsedAt: Math.max(Date.now(), latest + 1) })
  const sorted = sortByLastUsedDesc(entries)
  writeAll(sorted)
  return sorted.map(toMeta)
}

/** 删除单个账号并返回剩余列表（仍按最近使用降序）。 */
export function removeCredential(username: string): SavedCredentialMeta[] {
  const entries = readAll().filter((entry) => entry.username !== username)
  writeAll(entries)
  return entries.map(toMeta)
}

/** 清空全部凭据。 */
export function clearCredentials(): void {
  try {
    localStorage.removeItem(STORAGE_KEY)
  } catch {
    // 存储不可用时本就无数据可清，忽略
  }
}

/**
 * 登录凭据存储工具（任务 013 s2）
 *
 * 账号密码不再写入浏览器 localStorage，统一走服务端 `/api/credentials*`，
 * 由后端以 Fernet 密文落盘到应用数据目录。本模块只是异步 API 封装：
 *
 * - 列表、解析、保存、删除、清空均为 Promise；
 * - 不读写 localStorage（仅保留一次性迁移旧键的兼容逻辑）；
 * - 迁移成功一条删除一条，失败则保留旧键，等待下次页面加载再迁移；
 * - 迁移由 LoginPage 触发，不在模块加载时阻塞渲染。
 */

import {
  clearCredentials as clearCredentialsApi,
  removeCredential as removeCredentialApi,
  resolveCredential as resolveCredentialApi,
  saveCredential as saveCredentialApi,
  fetchCredentials,
} from '../api/client'
import { ApiError } from '../api/client'

export interface SavedCredentialMeta {
  username: string
  /** ISO 8601 时间；服务端按此字段降序返回。 */
  lastUsedAt: string
}

export interface SavedCredential {
  username: string
  password: string
}

/** 旧版本浏览器存储键；仅用于一次性迁移。 */
const LEGACY_STORAGE_KEY = 'scuclass.login.credentials.v1'

interface LegacyCredential {
  username: string
  password: string
  lastUsedAt: number
}

/** 迁移只执行一次；同一页面生命周期内复用同一个 Promise。 */
let migrationPromise: Promise<void> | null = null

function isValidLegacyEntry(value: unknown): value is LegacyCredential {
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

function readLegacyEntries(): LegacyCredential[] {
  try {
    const raw = localStorage.getItem(LEGACY_STORAGE_KEY)
    if (!raw) return []
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    return parsed.filter(isValidLegacyEntry)
  } catch {
    // localStorage 不可用或 JSON 损坏：视为没有旧数据
    return []
  }
}

/** 删除一条已成功迁移的旧凭据；全部迁移完成后移除旧键。 */
function removeLegacyEntry(username: string): void {
  try {
    const remaining = readLegacyEntries().filter((entry) => entry.username !== username)
    if (remaining.length === 0) {
      localStorage.removeItem(LEGACY_STORAGE_KEY)
      return
    }
    localStorage.setItem(LEGACY_STORAGE_KEY, JSON.stringify(remaining))
  } catch {
    // 写入失败时旧键保持原样，下次加载会再次尝试（服务端 upsert 幂等）
  }
}

async function runMigration(): Promise<void> {
  const entries = readLegacyEntries()
  if (entries.length === 0) return

  // 旧数据中的 lastUsedAt 越小越旧；按从旧到新迁移，保留最近使用的排序。
  const ordered = [...entries].sort((a, b) => a.lastUsedAt - b.lastUsedAt)
  for (const entry of ordered) {
    try {
      await saveCredentialApi(entry.username, entry.password)
      removeLegacyEntry(entry.username)
    } catch {
      // 失败保留旧键（含失败条目及之后未迁移的条目），下次页面加载再试
      return
    }
  }
}

/**
 * 把旧 localStorage 中的账号密码逐条迁移到服务端。
 * 幂等且只执行一次；失败不抛给调用方，旧键原样保留。
 */
export function migrateLegacyCredentials(): Promise<void> {
  if (!migrationPromise) {
    migrationPromise = runMigration()
  }
  return migrationPromise
}

/** 返回按最近使用降序的账号元信息（不含密码）。 */
export function listCredentialMetas(): Promise<SavedCredentialMeta[]> {
  return fetchCredentials()
}

/** 从服务端解析指定账号的密码；账号不存在返回 null。 */
export async function resolveCredential(username: string): Promise<SavedCredential | null> {
  try {
    const resolved = await resolveCredentialApi(username)
    return { username: resolved.username, password: resolved.password }
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) {
      return null
    }
    throw error
  }
}

/** 登录成功后新增或更新账号（密码加密落盘），返回新的元信息列表。 */
export function upsertCredential(
  username: string,
  password: string,
): Promise<SavedCredentialMeta[]> {
  return saveCredentialApi(username, password)
}

/** 删除单个账号并返回剩余列表。 */
export function removeCredential(username: string): Promise<SavedCredentialMeta[]> {
  return removeCredentialApi(username)
}

/** 清空服务端保存的全部凭据。 */
export function clearCredentials(): Promise<void> {
  return clearCredentialsApi()
}

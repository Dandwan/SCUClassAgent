/**
 * 客户端标识
 *
 * 用于后端模拟课表按浏览器隔离数据（请求头 X-Client-Id）。
 * 优先使用 crypto.randomUUID()，不可用时退回时间戳+随机串；
 * localStorage 不可用（隐私模式等）时退回内存标识，任何情况下都不抛错。
 */

const STORAGE_KEY = 'scuclass.client_id.v1'
const CLIENT_ID_RE = /^[A-Za-z0-9_-]{8,64}$/

let memoryId: string | null = null

function randomId(): string {
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      return crypto.randomUUID()
    }
  } catch {
    // crypto 不可用，走回退分支
  }
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
}

/**
 * 读取（或生成并持久化）当前浏览器的客户端标识。
 * 存储中的值不符合后端校验格式时重新生成，避免前后端数据错位。
 */
export function getClientId(): string {
  try {
    const stored = window.localStorage.getItem(STORAGE_KEY)
    if (stored && CLIENT_ID_RE.test(stored)) {
      return stored
    }
    const id = randomId()
    window.localStorage.setItem(STORAGE_KEY, id)
    return id
  } catch {
    if (!memoryId) {
      memoryId = randomId()
    }
    return memoryId
  }
}

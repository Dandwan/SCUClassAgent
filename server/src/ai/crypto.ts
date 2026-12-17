/**
 * 本机主密钥与 Fernet 加解密（任务 012 s7），逐条对齐原 Python `ai/crypto.py`。
 *
 * 设计要点：
 *
 * - 主密钥为 Fernet key，默认存放于 `settings.aiMasterKeyPath`
 *   （默认 `~/.config/scu-course-tool/ai_master.key`）。
 * - 首次使用时自动创建配置目录（0700）与密钥文件（0600）；使用 `O_EXCL`
 *   原子创建，多进程并发首次创建时只有一个进程写成功，其余读取已存在的密钥。
 * - 已存在的密钥文件权限过宽（组/其他用户可访问）或归属异常时显式报错。
 * - 解密失败、密钥文件损坏、IO 异常均转换为带明确中文说明的异常。
 * - 日志与异常信息只描述状态，绝不包含明文、密文或密钥内容。
 *
 * Fernet 格式（与 `cryptography.fernet` 双向兼容）：
 *
 *   token = base64url(0x80 || timestamp(8, big-endian) || IV(16) || AES-128-CBC 密文 || HMAC-SHA256(32))
 *   key   = base64url(32 字节)，前 16 字节为签名密钥，后 16 字节为加密密钥。
 */

import {
  createCipheriv,
  createHmac,
  createDecipheriv,
  randomBytes,
  timingSafeEqual,
} from "node:crypto";
import { chmod, mkdir, open, readFile, stat, unlink } from "node:fs/promises";
import { dirname } from "node:path";

import { KeyedMutex } from "../lib/lock.js";
import { isNodeError } from "../lib/json.js";
import { settings } from "../config.js";

const FERNET_VERSION = 0x80;
const IV_BYTES = 16;
const HMAC_BYTES = 32;
const HEADER_BYTES = 1 + 8 + IV_BYTES; // 版本 + 时间戳 + IV

/** 加解密相关错误基类（消息不含敏感内容）。 */
export class CryptoError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "CryptoError";
  }
}

/** 主密钥文件权限不安全（组/其他用户可访问或归属异常）。 */
export class MasterKeyPermissionError extends CryptoError {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "MasterKeyPermissionError";
  }
}

/** 主密钥无法创建、读取或内容非法。 */
export class MasterKeyError extends CryptoError {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "MasterKeyError";
  }
}

/** 密文无法解密（主密钥已更换或数据损坏）。 */
export class SecretDecryptError extends CryptoError {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "SecretDecryptError";
  }
}

/** 同一密钥路径的首次创建串行化；跨进程仍由 `O_EXCL` 保证。 */
const masterKeyMutex = new KeyedMutex();

function keyPathOrDefault(keyPath?: string): string {
  return keyPath ?? settings.aiMasterKeyPath;
}

function toBase64UrlPadded(buffer: Buffer): string {
  const encoded = buffer.toString("base64url");
  const padding = (4 - (encoded.length % 4)) % 4;
  return encoded + "=".repeat(padding);
}

/**
 * 严格解码 base64（同时接受 urlsafe 与标准字母表，与 Python
 * `base64.urlsafe_b64decode` 的宽松字母表一致）。
 *
 * `requirePadding` 用于主密钥：Python `Fernet` 对缺失填充的 key 会报
 * “must be 32 url-safe base64-encoded bytes”，因此密钥必须补齐 4 的倍数。
 */
function decodeBase64(
  value: string,
  options: { requirePadding: boolean },
): Buffer | null {
  const cleaned = value.trim();
  if (!cleaned) {
    return null;
  }
  if (!/^[A-Za-z0-9+/_-]*={0,2}$/.test(cleaned)) {
    return null;
  }
  if (options.requirePadding && cleaned.length % 4 !== 0) {
    return null;
  }
  return Buffer.from(cleaned.replace(/-/g, "+").replace(/_/g, "/"), "base64");
}

/** 生成一个新的 Fernet key（base64url、带填充，44 字符）。 */
export function generateFernetKey(): string {
  return toBase64UrlPadded(randomBytes(32));
}

function parseKey(raw: Buffer): Buffer {
  const text = raw.toString("ascii").trim();
  if (!text) {
    throw new MasterKeyError("主密钥文件为空");
  }
  const key = decodeBase64(text, { requirePadding: true });
  if (!key || key.length !== 32) {
    throw new MasterKeyError("主密钥文件内容不是有效的 Fernet 密钥");
  }
  return key;
}

function hmacSigningKey(key: Buffer): Buffer {
  return key.subarray(0, 16);
}

function aesKey(key: Buffer): Buffer {
  return key.subarray(16, 32);
}

/** Fernet 加解密器；密钥为 32 字节原始 key。 */
export class Fernet {
  private readonly key: Buffer;

  constructor(key: Buffer) {
    if (key.length !== 32) {
      throw new MasterKeyError("主密钥文件内容不是有效的 Fernet 密钥");
    }
    this.key = key;
  }

  /** 加密 UTF-8 明文，返回 base64url token（带填充，与 Python 一致）。 */
  encrypt(plaintext: string | Buffer): string {
    const data = Buffer.isBuffer(plaintext)
      ? plaintext
      : Buffer.from(plaintext, "utf8");
    const iv = randomBytes(IV_BYTES);
    const cipher = createCipheriv("aes-128-cbc", aesKey(this.key), iv);
    // Node 的 CBC 默认自动做 PKCS#7 填充，与 cryptography 的 PKCS7(128) 一致。
    const ciphertext = Buffer.concat([cipher.update(data), cipher.final()]);

    const timestamp = Buffer.alloc(8);
    timestamp.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 1000)));

    const basicParts = Buffer.concat([
      Buffer.from([FERNET_VERSION]),
      timestamp,
      iv,
      ciphertext,
    ]);
    const hmac = createHmac("sha256", hmacSigningKey(this.key))
      .update(basicParts)
      .digest();
    return toBase64UrlPadded(Buffer.concat([basicParts, hmac]));
  }

  /** 解密 token，返回原始字节；失败抛出 `SecretDecryptError`。 */
  decrypt(token: string): Buffer {
    if (typeof token !== "string") {
      throw new SecretDecryptError("密文格式无效");
    }
    let raw: Buffer | null;
    try {
      raw = decodeBase64(token, { requirePadding: false });
    } catch {
      raw = null;
    }
    if (!raw || raw.length === 0 || raw[0] !== FERNET_VERSION) {
      throw new SecretDecryptError(
        "密文解密失败：主密钥可能已更换或数据已损坏",
      );
    }
    // Python 仅要求至少 9 字节（版本 + 时间戳）；其余交给 HMAC 校验。
    if (raw.length < 9) {
      throw new SecretDecryptError(
        "密文解密失败：主密钥可能已更换或数据已损坏",
      );
    }

    const signatureEnd = Math.max(0, raw.length - HMAC_BYTES);
    const signed = raw.subarray(0, signatureEnd);
    const providedSignature = raw.subarray(signatureEnd);
    const expectedSignature = createHmac("sha256", hmacSigningKey(this.key))
      .update(signed)
      .digest();
    if (
      providedSignature.length !== expectedSignature.length ||
      !timingSafeEqual(providedSignature, expectedSignature)
    ) {
      throw new SecretDecryptError(
        "密文解密失败：主密钥可能已更换或数据已损坏",
      );
    }

    if (raw.length < HEADER_BYTES + HMAC_BYTES) {
      throw new SecretDecryptError(
        "密文解密失败：主密钥可能已更换或数据已损坏",
      );
    }

    const iv = raw.subarray(9, 9 + IV_BYTES);
    const ciphertext = raw.subarray(HEADER_BYTES, signatureEnd);
    try {
      const decipher = createDecipheriv("aes-128-cbc", aesKey(this.key), iv);
      return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
    } catch (error) {
      throw new SecretDecryptError(
        "密文解密失败：主密钥可能已更换或数据已损坏",
        { cause: error },
      );
    }
  }
}

async function ensureKeyDirectory(path: string): Promise<void> {
  const directory = dirname(path);
  try {
    await mkdir(directory, { recursive: true, mode: 0o700 });
    await chmod(directory, 0o700);
  } catch (error) {
    if (process.platform === "win32") {
      // Windows 不支持 POSIX 目录权限语义；目录创建成功即可继续。
      if (isNodeError(error) && error.code !== "EPERM") {
        throw new MasterKeyError("无法创建或设置主密钥目录权限", {
          cause: error,
        });
      }
      return;
    }
    throw new MasterKeyError("无法创建或设置主密钥目录权限", {
      cause: error,
    });
  }
}

async function createKeyFile(path: string): Promise<void> {
  let handle: Awaited<ReturnType<typeof open>> | undefined;
  try {
    handle = await open(path, "wx", 0o600);
  } catch (error) {
    if (isNodeError(error) && error.code === "EEXIST") {
      // 其他进程/协程已创建密钥，交由后续读取路径处理。
      return;
    }
    throw new MasterKeyError("无法创建主密钥文件", { cause: error });
  }

  try {
    await handle.chmod(0o600);
    await handle.writeFile(generateFernetKey(), "ascii");
    await handle.sync();
    await handle.close();
    handle = undefined;
    try {
      await chmod(path, 0o600);
    } catch (error) {
      if (process.platform !== "win32") {
        throw error;
      }
    }
  } catch (error) {
    if (handle) {
      try {
        await handle.close();
      } catch {
        // 忽略关闭失败，保留原始错误。
      }
    }
    try {
      await unlink(path);
    } catch {
      // 文件可能尚未创建。
    }
    throw new MasterKeyError("无法写入主密钥文件", { cause: error });
  }
}

async function checkPermissions(path: string): Promise<void> {
  let info;
  try {
    info = await stat(path);
  } catch (error) {
    throw new MasterKeyError("无法读取主密钥文件状态", { cause: error });
  }

  const getuid = process.getuid?.bind(process);
  if (getuid && info.uid !== getuid()) {
    throw new MasterKeyPermissionError("主密钥文件不属于当前用户");
  }
  if (process.platform !== "win32" && (info.mode & 0o077) !== 0) {
    throw new MasterKeyPermissionError(
      "主密钥文件权限过宽，请将其权限设置为 0600",
    );
  }
}

async function readKeyBytes(path: string): Promise<Buffer> {
  let data: Buffer;
  try {
    data = await readFile(path);
  } catch (error) {
    throw new MasterKeyError("无法读取主密钥文件", { cause: error });
  }
  if (data.toString("ascii").trim() === "") {
    throw new MasterKeyError("主密钥文件为空");
  }
  return data;
}

async function ensureMasterKeyUnlocked(path: string): Promise<string> {
  await ensureKeyDirectory(path);
  let exists = true;
  try {
    await stat(path);
  } catch (error) {
    if (isNodeError(error) && error.code === "ENOENT") {
      exists = false;
    } else {
      throw new MasterKeyError("无法读取主密钥文件状态", { cause: error });
    }
  }
  if (!exists) {
    await createKeyFile(path);
  }
  await checkPermissions(path);
  parseKey(await readKeyBytes(path));
  return path;
}

/**
 * 返回主密钥路径；缺失时自动生成，并校验权限与内容。
 * 同一进程内按路径串行，避免并发首次创建时读到半写入文件。
 */
export function ensureMasterKey(keyPath?: string): Promise<string> {
  const path = keyPathOrDefault(keyPath);
  return masterKeyMutex.run(path, () => ensureMasterKeyUnlocked(path));
}

/** 加载（必要时生成）主密钥并返回 Fernet 实例。 */
export async function loadFernet(keyPath?: string): Promise<Fernet> {
  const path = await ensureMasterKey(keyPath);
  return new Fernet(parseKey(await readKeyBytes(path)));
}

/** 加密明文，返回 Fernet token 字符串（base64url）。 */
export async function encryptSecret(
  plaintext: string,
  keyPath?: string,
): Promise<string> {
  if (typeof plaintext !== "string") {
    throw new TypeError("plaintext 必须是字符串");
  }
  const fernet = await loadFernet(keyPath);
  try {
    return fernet.encrypt(plaintext);
  } catch (error) {
    // 统一转换为明确错误，不泄漏内容。
    throw new CryptoError("加密失败", { cause: error });
  }
}

/** 解密 Fernet token；失败时抛出明确异常。 */
export async function decryptSecret(
  token: string,
  keyPath?: string,
): Promise<string> {
  if (typeof token !== "string") {
    throw new SecretDecryptError("密文格式无效");
  }
  const fernet = await loadFernet(keyPath);
  const raw = fernet.decrypt(token);
  try {
    // Python 对非 UTF-8 明文显式报错；`toString` 会静默替换，故用 fatal 解码。
    return new TextDecoder("utf-8", { fatal: true }).decode(raw);
  } catch (error) {
    throw new SecretDecryptError("解密结果不是有效文本", { cause: error });
  }
}

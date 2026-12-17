/**
 * 可读错误类型与统一的错误语义。
 *
 * 业务模块抛出 `AppError`，由 `app.ts` 的统一错误处理器转换为
 * `{ success: false, error }` 响应；不向客户端暴露堆栈或内部细节。
 */

export interface AppErrorOptions {
  statusCode?: number;
  code?: string;
  details?: unknown;
  cause?: unknown;
  /** 是否把 message 原样返回给客户端；默认 4xx 暴露、5xx 隐藏。 */
  expose?: boolean;
}

const DEFAULT_MESSAGES: Record<number, string> = {
  400: "请求参数错误",
  401: "未登录或登录已过期",
  403: "无权限执行该操作",
  404: "资源不存在",
  409: "操作冲突",
  422: "请求参数校验失败",
  429: "请求过于频繁",
  500: "服务器内部错误",
  502: "上游服务请求失败",
  503: "服务暂不可用",
};

export class AppError extends Error {
  readonly statusCode: number;
  readonly code: string;
  readonly details?: unknown;
  readonly expose: boolean;

  constructor(message?: string, options: AppErrorOptions = {}) {
    const statusCode = options.statusCode ?? 500;
    super(message || DEFAULT_MESSAGES[statusCode] || "请求失败", {
      cause: options.cause,
    });
    this.name = "AppError";
    this.statusCode = statusCode;
    this.code = options.code ?? "app_error";
    this.details = options.details;
    this.expose = options.expose ?? statusCode < 500;
  }
}

export function isAppError(error: unknown): error is AppError {
  return error instanceof AppError;
}

export function badRequest(
  message?: string,
  details?: unknown,
): AppError {
  return new AppError(message, { statusCode: 400, details });
}

export function unauthorized(
  message?: string,
  details?: unknown,
): AppError {
  return new AppError(message, { statusCode: 401, details });
}

export function forbidden(message?: string, details?: unknown): AppError {
  return new AppError(message, { statusCode: 403, details });
}

export function notFound(message?: string, details?: unknown): AppError {
  return new AppError(message, { statusCode: 404, details });
}

export function conflict(message?: string, details?: unknown): AppError {
  return new AppError(message, { statusCode: 409, details });
}

export function unprocessable(
  message?: string,
  details?: unknown,
): AppError {
  return new AppError(message, { statusCode: 422, details });
}

export function upstreamError(
  message?: string,
  details?: unknown,
  cause?: unknown,
): AppError {
  return new AppError(message, { statusCode: 502, details, cause });
}

export function errorMessage(error: unknown): string {
  if (error instanceof Error) {
    return error.message || error.name;
  }
  return String(error);
}

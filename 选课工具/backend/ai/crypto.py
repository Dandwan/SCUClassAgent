"""本机主密钥与 Fernet 加解密（任务 006 s3）。

设计要点：

- 主密钥为 Fernet key，默认存放于 ``settings.ai_master_key_path``
  （默认 ``~/.config/scu-course-tool/ai_master.key``）。
- 首次使用时自动创建配置目录（``0700``）与密钥文件（``0600``）。
- 已存在的密钥文件权限过宽（组/其他用户可访问）时显式报错，而不是继续使用。
- 解密失败、密钥文件损坏、IO 异常均转换为带明确中文说明的异常。
- 日志与异常信息只描述状态，绝不包含明文或密文内容。
"""

from __future__ import annotations

import logging
import os
import stat
from pathlib import Path
from typing import Optional, Union

from cryptography.fernet import Fernet, InvalidToken

from config import settings

logger = logging.getLogger(__name__)

PathLike = Union[str, os.PathLike]


class CryptoError(RuntimeError):
    """加解密相关错误基类（消息不含敏感内容）。"""


class MasterKeyPermissionError(CryptoError, PermissionError):
    """主密钥文件权限不安全（组/其他用户可访问或归属异常）。"""


class MasterKeyError(CryptoError):
    """主密钥无法创建、读取或内容非法。"""


class SecretDecryptError(CryptoError):
    """密文无法解密（主密钥已更换或数据损坏）。"""


def _key_path(key_path: Optional[PathLike] = None) -> Path:
    return Path(key_path) if key_path is not None else Path(settings.ai_master_key_path)


def _ensure_directory(path: Path) -> None:
    """确保密钥目录存在且仅当前用户可访问（0700）。"""
    parent = path.parent
    try:
        parent.mkdir(parents=True, exist_ok=True)
        os.chmod(parent, 0o700)
    except OSError as exc:
        raise MasterKeyError("无法创建或设置主密钥目录权限") from exc


def _create_key_file(path: Path) -> None:
    """原子创建新的 Fernet 密钥文件（0600）。

    使用 ``O_CREAT | O_EXCL``，多进程首次并发时只有一个进程创建成功，
    其余进程读取已存在的密钥，避免后写覆盖导致先写密文无法解密。
    """
    try:
        fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    except FileExistsError:
        return
    except OSError as exc:
        raise MasterKeyError("无法创建主密钥文件") from exc
    try:
        try:
            os.write(fd, Fernet.generate_key())
            os.fsync(fd)
        finally:
            os.close(fd)
        os.chmod(path, 0o600)
    except OSError as exc:
        try:
            os.unlink(path)
        except OSError:
            pass
        raise MasterKeyError("无法写入主密钥文件") from exc
    # 只记录事件，不记录密钥内容。
    logger.info("Generated local AI master key at %s", path)


def _check_permissions(path: Path) -> None:
    """校验密钥文件仅当前用户可读写。"""
    try:
        info = path.stat()
    except OSError as exc:
        raise MasterKeyError("无法读取主密钥文件状态") from exc
    if hasattr(os, "getuid") and info.st_uid != os.getuid():
        raise MasterKeyPermissionError("主密钥文件不属于当前用户")
    if stat.S_IMODE(info.st_mode) & 0o077:
        raise MasterKeyPermissionError(
            "主密钥文件权限过宽，请将其权限设置为 0600"
        )


def _read_key_bytes(path: Path) -> bytes:
    try:
        data = path.read_bytes()
    except OSError as exc:
        raise MasterKeyError("无法读取主密钥文件") from exc
    if not data.strip():
        raise MasterKeyError("主密钥文件为空")
    return data


def ensure_master_key(key_path: Optional[PathLike] = None) -> Path:
    """返回主密钥路径；缺失时自动生成，并校验权限与内容。"""
    path = _key_path(key_path)
    _ensure_directory(path)
    if not path.exists():
        _create_key_file(path)
    _check_permissions(path)
    _load_fernet_from_bytes(_read_key_bytes(path))
    return path


def _load_fernet_from_bytes(raw: bytes) -> Fernet:
    try:
        return Fernet(raw)
    except (ValueError, TypeError) as exc:
        raise MasterKeyError("主密钥文件内容不是有效的 Fernet 密钥") from exc


def load_fernet(key_path: Optional[PathLike] = None) -> Fernet:
    """加载（必要时生成）主密钥并返回 Fernet 实例。"""
    path = ensure_master_key(key_path)
    return _load_fernet_from_bytes(_read_key_bytes(path))


def encrypt_secret(plaintext: str, key_path: Optional[PathLike] = None) -> str:
    """加密明文，返回 Fernet token 字符串（base64）。"""
    if not isinstance(plaintext, str):
        raise TypeError("plaintext 必须是字符串")
    fernet = load_fernet(key_path)
    try:
        token = fernet.encrypt(plaintext.encode("utf-8"))
    except Exception as exc:  # noqa: BLE001 - 统一转换为明确错误，不泄漏内容
        raise CryptoError("加密失败") from exc
    return token.decode("ascii")


def decrypt_secret(token: str, key_path: Optional[PathLike] = None) -> str:
    """解密 Fernet token；失败时抛出明确异常。"""
    if not isinstance(token, str):
        raise SecretDecryptError("密文格式无效")
    fernet = load_fernet(key_path)
    try:
        raw = fernet.decrypt(token.encode("ascii"))
    except InvalidToken as exc:
        raise SecretDecryptError(
            "密文解密失败：主密钥可能已更换或数据已损坏"
        ) from exc
    except (ValueError, TypeError, UnicodeEncodeError) as exc:
        raise SecretDecryptError("密文格式无效") from exc
    try:
        return raw.decode("utf-8")
    except UnicodeDecodeError as exc:
        raise SecretDecryptError("解密结果不是有效文本") from exc

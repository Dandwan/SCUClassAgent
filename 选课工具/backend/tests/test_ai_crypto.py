"""本机主密钥与 Fernet 加解密测试（T4）。

覆盖：首次自动生成主密钥、目录 0700 / 文件 0600、加解密往返、
密文不含明文、错误主密钥解密失败、权限过宽与密钥内容非法显式报错。
"""

import os
import stat
import tempfile
import unittest
from pathlib import Path

from ai import crypto
from config import settings


class CryptoBase(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self._tmp.cleanup)
        self.root = Path(self._tmp.name) / "ai"
        self.key_path = self.root / "ai_master.key"

        self._orig_dir = settings.ai_config_dir
        self._orig_key = settings.ai_master_key_path
        settings.ai_config_dir = str(self.root)
        settings.ai_master_key_path = str(self.key_path)
        self.addCleanup(self._restore_settings)

        # 预置目录也校验权限；测试环境使用独立临时目录。
        self.root.mkdir(parents=True, exist_ok=True)

    def _restore_settings(self):
        settings.ai_config_dir = self._orig_dir
        settings.ai_master_key_path = self._orig_key


class TestMasterKeyFile(CryptoBase):
    def test_first_use_generates_secure_key_file(self):
        self.assertFalse(self.key_path.exists())
        crypto.ensure_master_key()

        self.assertTrue(self.key_path.exists())
        self.assertEqual(stat.S_IMODE(self.root.stat().st_mode), 0o700)
        self.assertEqual(stat.S_IMODE(self.key_path.stat().st_mode), 0o600)
        self.assertTrue(self.key_path.read_bytes().strip())

    def test_ensure_master_key_is_idempotent(self):
        first = crypto.ensure_master_key()
        content = first.read_bytes()
        second = crypto.ensure_master_key()
        self.assertEqual(first, second)
        self.assertEqual(content, second.read_bytes())

    def test_permission_too_wide_is_rejected(self):
        crypto.ensure_master_key()
        os.chmod(self.key_path, 0o644)
        with self.assertRaises(crypto.MasterKeyPermissionError):
            crypto.encrypt_secret("secret-value")

    def test_invalid_key_content_is_rejected(self):
        self.key_path.write_bytes(b"not-a-valid-fernet-key")
        os.chmod(self.key_path, 0o600)
        with self.assertRaises(crypto.MasterKeyError):
            crypto.encrypt_secret("secret-value")

    def test_empty_key_file_is_rejected(self):
        self.key_path.write_bytes(b"")
        os.chmod(self.key_path, 0o600)
        with self.assertRaises(crypto.MasterKeyError):
            crypto.load_fernet()


class TestSecretCrypto(CryptoBase):
    def test_encrypt_decrypt_roundtrip(self):
        secret = "unit-test-api-key-abc123"
        token = crypto.encrypt_secret(secret)
        self.assertIsInstance(token, str)
        self.assertNotEqual(token, secret)
        self.assertNotIn(secret, token)
        self.assertEqual(crypto.decrypt_secret(token), secret)

    def test_empty_string_roundtrip(self):
        self.assertEqual(crypto.decrypt_secret(crypto.encrypt_secret("")), "")

    def test_decrypt_with_other_key_fails(self):
        token = crypto.encrypt_secret("unit-test-api-key")
        other_key = Path(self._tmp.name) / "other" / "ai_master.key"
        other_key.parent.mkdir(parents=True, exist_ok=True)
        crypto.ensure_master_key(other_key)

        with self.assertRaises(crypto.SecretDecryptError):
            crypto.decrypt_secret(token, key_path=other_key)

    def test_malformed_ciphertext_fails(self):
        with self.assertRaises(crypto.SecretDecryptError):
            crypto.decrypt_secret("not-a-token")


if __name__ == "__main__":
    unittest.main()

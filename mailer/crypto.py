"""Encryption for the SMTP password.

The password is encrypted with Fernet (AES-128-CBC + HMAC-SHA256). The key comes
from the MAILER_SECRET_KEY environment variable if set, otherwise it is generated
once and stored in data/secret.key with owner-only permissions. The plain
password is never written to disk and never sent back to the browser.
"""
import os

from cryptography.fernet import Fernet, InvalidToken


def load_or_create_key(data_dir):
    env_key = os.environ.get("MAILER_SECRET_KEY")
    if env_key:
        return env_key.encode()
    path = os.path.join(data_dir, "secret.key")
    if os.path.exists(path):
        with open(path, "rb") as f:
            return f.read().strip()
    key = Fernet.generate_key()
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    with os.fdopen(fd, "wb") as f:
        f.write(key)
    return key


class SecretBox:
    def __init__(self, key):
        self._fernet = Fernet(key)

    def encrypt(self, text):
        return self._fernet.encrypt(text.encode()).decode()

    def decrypt(self, token):
        try:
            return self._fernet.decrypt(token.encode()).decode()
        except (InvalidToken, ValueError):
            return None

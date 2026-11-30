import os
import hashlib

from cryptography.fernet import Fernet


def _fernet():
    key = os.environ.get('FERNET_KEY')
    if not key:
        raise RuntimeError('FERNET_KEY is not set')
    return Fernet(key.encode() if isinstance(key, str) else key)


def encrypt(value):
    if value is None:
        return None
    if isinstance(value, (int, float, bool)):
        value = str(value)
    return _fernet().encrypt(str(value).encode()).decode()


def decrypt(value):
    if value is None:
        return None
    try:
        return _fernet().decrypt(value.encode()).decode()
    except Exception:
        return None


def hash_name(value):
    if value is None:
        return None
    return hashlib.sha256(str(value).strip().lower().encode()).hexdigest()

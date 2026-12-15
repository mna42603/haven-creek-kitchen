"""Originals stay immutable and separate from derived crops.

* OriginalStore: content-addressed, write-once, read-only files keyed by SHA-256.
* DerivedStore: crops/enhanced images, in a different root, always regenerable.
* attempt_workspace(): a temp dir removed after every attempt, success or failure.
"""
from __future__ import annotations

import contextlib
import hashlib
import logging
import os
import re
import shutil
import stat
import tempfile
from pathlib import Path

log = logging.getLogger("hck_worker.storage")


class IntegrityError(Exception):
    pass


def sha256_bytes(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


# Page ids and derived file names: letters, digits, '_' and '-', optionally one
# short extension such as ".png" (#44). No ":", "/", "\\", dots elsewhere.
PAGE_ID_RE = re.compile(r"[A-Za-z0-9_-]{1,64}")
DERIVED_NAME_RE = re.compile(r"[A-Za-z0-9_-]{1,128}(\.[A-Za-z0-9]{1,8})?")


def valid_page_id(page_id) -> bool:
    return isinstance(page_id, str) and PAGE_ID_RE.fullmatch(page_id) is not None


def _is_within(child: Path, parent: Path) -> bool:
    try:
        child.resolve().relative_to(parent.resolve())
        return True
    except ValueError:
        return False


class OriginalStore:
    def __init__(self, root: os.PathLike | str):
        self.root = Path(root)
        self.root.mkdir(parents=True, exist_ok=True)

    def path_for(self, digest: str) -> Path:
        if len(digest) != 64 or any(c not in "0123456789abcdef" for c in digest):
            raise ValueError("expected lowercase sha256 hex")
        return self.root / digest

    def put(self, data: bytes, expected_sha256: str | None = None) -> str:
        digest = sha256_bytes(data)
        if expected_sha256 is not None and digest != expected_sha256:
            raise IntegrityError("hash_mismatch")
        target = self.path_for(digest)
        if target.exists():
            if sha256_bytes(target.read_bytes()) != digest:
                raise IntegrityError("stored original is corrupt")
            return digest
        fd, tmp = tempfile.mkstemp(dir=self.root, prefix=".incoming-")
        try:
            with os.fdopen(fd, "wb") as fh:
                fh.write(data)
                fh.flush()
                os.fsync(fh.fileno())
            os.chmod(tmp, stat.S_IRUSR | stat.S_IRGRP)
            os.replace(tmp, target)
        finally:
            if os.path.exists(tmp):
                _remove_file(tmp)
        return digest

    def get(self, digest: str) -> bytes:
        data = self.path_for(digest).read_bytes()
        if sha256_bytes(data) != digest:
            raise IntegrityError("stored original is corrupt")
        return data


class DerivedStore:
    def __init__(self, root: os.PathLike | str, originals: OriginalStore):
        self.root = Path(root)
        if _is_within(self.root, originals.root) or _is_within(originals.root, self.root):
            raise ValueError("derived crops must live outside the originals store")
        self.root.mkdir(parents=True, exist_ok=True)

    def put(self, name: str, data: bytes) -> Path:
        if not DERIVED_NAME_RE.fullmatch(name):
            raise ValueError("invalid derived name")
        target = self.root / name
        # Defense in depth: the resolved file must stay directly under the root
        # (a drive-relative name such as "C:x" escapes the root on Windows).
        if not _is_within(target, self.root) or target.resolve().parent != self.root.resolve():
            raise ValueError("invalid derived name")
        # Write a fresh temp file and rename it over the name. os.replace swaps the
        # directory entry, so a hardlink planted at the name is replaced instead of
        # writing through it into the outside file it shares (#81 P2-4).
        fd, tmp = tempfile.mkstemp(dir=self.root, prefix=".derived-")
        try:
            with os.fdopen(fd, "wb") as fh:
                fh.write(data)
            os.replace(tmp, target)
        finally:
            if os.path.lexists(tmp):
                os.unlink(tmp)
        return target


def _is_link_or_junction(path) -> bool:
    """True for symlinks and, on Windows, directory junctions.

    os.path.islink() is False for NTFS junctions, but os.chmod follows a junction and
    would change the target directory outside the temp tree (#62 N2). os.path.isjunction
    exists on Python 3.12+ and detects mount-point junctions. On Windows, any directory
    with the reparse-point attribute is also treated as a link, so other reparse tags
    fail closed too: cleanup leaves them instead of chmod (#81 P2-3). If a check errors,
    the path is treated as a link.
    """
    if os.path.islink(path):
        return True
    isjunction = getattr(os.path, "isjunction", None)
    if isjunction is not None:
        try:
            if isjunction(path):
                return True
        except (OSError, ValueError):
            return True
    if os.name != "nt":
        return False
    # On Windows also treat any other directory reparse point (not only mount-point
    # junctions) as a link, so cleanup fails closed for every reparse tag (#81 P2-3).
    try:
        st = os.lstat(path)
    except OSError:
        return True
    reparse = getattr(stat, "FILE_ATTRIBUTE_REPARSE_POINT", 0x400)
    return bool(getattr(st, "st_file_attributes", 0) & reparse) and stat.S_ISDIR(st.st_mode)


def _clear_readonly_and_retry(func, path, exc) -> None:
    """rmtree callback: Windows refuses to delete read-only files; clear the bit and retry."""
    if not isinstance(exc, PermissionError):
        raise exc
    if _is_link_or_junction(path):
        # Never chmod through a symlink or junction: os.chmod follows it and could
        # change a file or directory outside the temp tree (#56, #62 N2).
        raise exc
    # Add only the write bit; keep the rest of the mode.
    os.chmod(path, os.lstat(path).st_mode | stat.S_IWRITE)
    func(path)


def _remove_file(path) -> None:
    try:
        os.unlink(path)
    except PermissionError:
        if _is_link_or_junction(path):
            raise
        os.chmod(path, os.lstat(path).st_mode | stat.S_IWRITE)
        os.unlink(path)


def remove_tree(path: os.PathLike | str) -> bool:
    """Delete a directory tree, including read-only files, on Windows and POSIX.

    Returns True if the tree is gone. A failure is logged without file names or
    content and returns False.
    """
    path = Path(path)
    try:
        if sys_version_onexc():
            shutil.rmtree(path, onexc=_clear_readonly_and_retry)
        else:  # Python < 3.12
            shutil.rmtree(path, onerror=lambda func, p, exc_info: _clear_readonly_and_retry(func, p, exc_info[1]))
    except OSError as exc:
        log.warning("temporary workspace cleanup failed (%s)", type(exc).__name__)
    if path.exists():
        log.warning("temporary workspace still present after cleanup")
        return False
    return True


def sys_version_onexc() -> bool:
    import sys

    return sys.version_info >= (3, 12)


@contextlib.contextmanager
def attempt_workspace(prefix: str = "hck-attempt-"):
    """Temporary files for one job attempt; always removed afterwards."""
    path = Path(tempfile.mkdtemp(prefix=prefix))
    try:
        yield path
    finally:
        remove_tree(path)

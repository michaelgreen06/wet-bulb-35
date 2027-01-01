#!/usr/bin/env python3
"""Atomically publish a staged directory on Linux without replacing a rival entry."""
import ctypes
import errno
import os
import sys


def main() -> int:
    if sys.platform != "linux" or len(sys.argv) != 3:
        raise RuntimeError("renameat2 requires Linux and exactly two path arguments")
    libc = ctypes.CDLL(None, use_errno=True)
    renameat2 = libc.renameat2
    renameat2.argtypes = [ctypes.c_int, ctypes.c_char_p, ctypes.c_int, ctypes.c_char_p, ctypes.c_uint]
    renameat2.restype = ctypes.c_int
    at_fdcwd = -100
    rename_noreplace = 1
    result = renameat2(at_fdcwd, os.fsencode(sys.argv[1]), at_fdcwd, os.fsencode(sys.argv[2]), rename_noreplace)
    if result == 0:
        return 0
    code = ctypes.get_errno()
    if code == errno.EEXIST:
        return errno.EEXIST
    raise OSError(code, os.strerror(code), sys.argv[2])


if __name__ == "__main__":
    sys.exit(main())

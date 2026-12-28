#!/usr/bin/env python3
"""Verifies ELF PT_LOAD alignment for the Android arm64-v8a library seam.

Android 15 devices with 16 KiB pages refuse to load shared libraries whose
PT_LOAD segments are aligned below 16 KiB (ADR 0007/0008). The check parses
the ELF64 program headers directly so it runs on any CI host without
readelf, and fails closed on truncated or non-ELF input.
"""

import argparse
from pathlib import Path
import struct
import sys

PT_LOAD = 1
REQUIRED_ALIGNMENT = 16384
EM_AARCH64 = 183


def check(path: Path, required: int = REQUIRED_ALIGNMENT) -> list[int]:
    data = path.read_bytes()
    if len(data) < 64 or data[:4] != b"\x7fELF":
        raise ValueError(f"{path} is not an ELF file")
    if data[4] != 2:
        raise ValueError(f"{path} is not a 64-bit ELF file")
    if data[5] != 1:
        raise ValueError(f"{path} is not a little-endian ELF file")
    machine = struct.unpack_from("<H", data, 18)[0]
    if machine != EM_AARCH64:
        raise ValueError(f"{path} machine {machine} is not AArch64 ({EM_AARCH64})")
    phoff = struct.unpack_from("<Q", data, 32)[0]
    phentsize = struct.unpack_from("<H", data, 54)[0]
    phnum = struct.unpack_from("<H", data, 56)[0]
    if phentsize < 56 or phnum == 0:
        raise ValueError(f"{path} has no usable program headers")
    alignments: list[int] = []
    for index in range(phnum):
        offset = phoff + index * phentsize
        if offset + 56 > len(data):
            raise ValueError(f"{path} program header {index} is truncated")
        p_type = struct.unpack_from("<I", data, offset)[0]
        if p_type != PT_LOAD:
            continue
        p_align = struct.unpack_from("<Q", data, offset + 48)[0]
        alignments.append(p_align)
    if not alignments:
        raise ValueError(f"{path} has no PT_LOAD segments")
    below = [align for align in alignments if align < required]
    if below:
        raise ValueError(
            f"{path} PT_LOAD alignment {below} is below the required {required} bytes"
        )
    return alignments


def main() -> int:
    parser = argparse.ArgumentParser(description="Verify ELF PT_LOAD alignment.")
    parser.add_argument("library", type=Path)
    parser.add_argument("--required", type=int, default=REQUIRED_ALIGNMENT)
    args = parser.parse_args()
    try:
        alignments = check(args.library, args.required)
    except (OSError, ValueError) as error:
        print(f"error: {error}", file=sys.stderr)
        return 1
    print(f"{args.library}: PT_LOAD alignments {alignments} >= {args.required}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

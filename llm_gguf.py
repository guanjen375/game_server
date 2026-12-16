"""只讀 GGUF 目錄，估算 llama.cpp 可從磁碟按需讀取的張量大小。"""

import math
import os
import stat
import struct
from functools import lru_cache


# llama.cpp 1.1.1 中以 TENSOR_READ_LAZY 建立 per_layer_token_embd.weight 的架構。
# 同名張量在 Gemma 3n 等模型仍會常駐。其他 engram_kv、gate 等權重也必須保留。
LAZY_ARCHES = {b"deepseek41", b"qwen4exp", b"gemma4", b"hy_v4_flash"}
VALUE_BYTES = {0: 1, 1: 1, 2: 2, 3: 2, 4: 4, 5: 4, 6: 4, 7: 1, 10: 8, 11: 8, 12: 8}
# 對照 llama.cpp 的 gguf-py/gguf/constants.py。每個 GGML 類型記錄
# (每區塊元素數, 含量化參數的位元組數)，不認得的格式不扣。
BLOCKS = {
    0: (1, 4), 1: (1, 2), 30: (1, 2), 43: (1, 1),                 # F32、F16、BF16、F8
    2: (32, 18), 3: (32, 20), 6: (32, 22), 7: (32, 24),          # Q4_0/1、Q5_0/1
    8: (32, 34), 9: (32, 36), 41: (128, 18), 42: (64, 18),       # Q8_0/1、Q1_0、Q2_0
    10: (256, 84), 11: (256, 110), 12: (256, 144),                # Q2_K～Q4_K
    13: (256, 176), 14: (256, 210), 15: (256, 292),               # Q5_K、Q6_K、Q8_K
    16: (256, 66), 17: (256, 74), 18: (256, 98), 19: (256, 50),  # IQ
    20: (32, 18), 21: (256, 110), 22: (256, 82), 23: (256, 136), 29: (256, 56),
    24: (1, 1), 25: (1, 2), 26: (1, 4), 27: (1, 8), 28: (1, 8),  # I8～I64、F64
    34: (256, 54), 35: (256, 66), 39: (32, 17), 40: (64, 36),    # TQ、MXFP4、NVFP4
}


def _header(data, size):
    def read(fmt):
        return struct.unpack(fmt, data.read(struct.calcsize(fmt)))

    def string():
        length, = read("<Q")
        if length > 1024:
            raise ValueError
        return data.read(length)

    magic, version, tensors, fields = read("<4sIQQ")
    if magic != b"GGUF" or version not in (2, 3) or tensors > 1_000_000 or fields > 1_000_000:
        raise ValueError
    arch, alignment = None, 32
    for _ in range(fields):
        key = string()
        kind, = read("<I")
        if key == b"general.architecture" and kind == 8:
            arch = string()
            if arch not in LAZY_ARCHES:
                return arch, 0
        elif key == b"general.alignment" and kind == 4:
            alignment, = read("<I")
            if not alignment or alignment & (alignment - 1):
                raise ValueError
        else:
            kind, count = read("<IQ") if kind == 9 else (kind, 1)
            if kind == 8:  # tokenizer 等字串陣列，只跳過內容
                if count > 4_000_000:
                    raise ValueError
                for _ in range(count):
                    data.seek(read("<Q")[0], os.SEEK_CUR)
            else:
                data.seek(VALUE_BYTES[kind] * count, os.SEEK_CUR)

    offsets = []
    table = None
    for _ in range(tensors):
        name = string()
        ndim, = read("<I")
        if not 1 <= ndim <= 4:
            raise ValueError
        dims = read("<" + "Q" * ndim)
        kind, offset = read("<IQ")
        offsets.append(offset)
        if name == b"per_layer_token_embd.weight":
            block, width = BLOCKS[kind]
            if table or not all(dims) or dims[0] % block or offset % alignment:
                raise ValueError
            table = offset, math.prod(dims) // block * width
    if not table:
        return arch, 0
    # 分片可能還有其他權重。只扣實際張量，不扣標頭、對齊填充或相鄰張量。
    offset, length = table
    start = (data.tell() + alignment - 1) // alignment * alignment
    if (start + offset + length > size or offsets.count(offset) != 1
            or any(offset < other < offset + length for other in offsets)):
        raise ValueError
    return arch, length


@lru_cache(maxsize=256)
def _inspect(path, size, inode, mtime_ns):
    # 每次列選單都會 stat。檔案被替換、增長或改寫時才重新解析。
    # 讀標頭時檔案可能還在下載或被截短，使用一般檔案讀取避免 mmap 引發 SIGBUS。
    with path.open("rb") as data:
        return _header(data, size)


def model_sizes(parts):
    """回傳 (整組檔案大小, 估計常駐大小)。格式不明或標頭不完整時沿用整組大小。"""
    stats = [part.stat() for part in parts]
    if any(not stat.S_ISREG(s.st_mode) or not s.st_size or not os.access(p, os.R_OK)
           for p, s in zip(parts, stats)):
        return 0, 0
    total = sum(s.st_size for s in stats)
    arch, lazy = None, 0
    try:
        for p, s in zip(parts, stats):
            current, length = _inspect(p, s.st_size, s.st_ino, s.st_mtime_ns)
            if arch is None:
                arch = current
            if arch not in LAZY_ARCHES or (current and current != arch) or (lazy and length):
                return total, total
            lazy += length
    except (KeyError, OSError, OverflowError, ValueError, struct.error):
        return total, total
    return total, total - lazy

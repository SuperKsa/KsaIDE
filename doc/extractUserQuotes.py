# -*- coding: utf-8 -*-
"""
Trae CN 用户原话提取脚本（SoloStudio / KsaIDE2 项目专用，单文件自包含）

做了什么：
  1. 定位 Trae CN 本地加密库 database.db（SQLCipher 4，含 -wal）；
  2. 从运行中的 Trae CN 进程内存扫描并校验 SQLCipher 密钥（优先找加载 harness.dll 的进程）；
  3. 纯 Python 解密主库并合并已提交 WAL 帧，得到可被 sqlite3 读取的明文副本；
     每次运行都会比对 live 库（database.db 与 -wal 的大小/mtime）与明文副本戳：
       - 有变化或首次运行 → 自动重新复制/取密钥/解密/合并 WAL，保证拿到最新原话；
       - 完全一致 → 复用明文副本快速提取（不会漏新消息）；
  4. 只提取当前项目（默认按本脚本所属仓库根目录名匹配，本仓库为 KsaIDE2）的会话中
     message_role='user' 的原话，解析 chat_message_general.content 里的 text_content，不做任何改写；
  5. 每次运行整体覆盖输出 Markdown：文档开头写入本脚本绝对路径、提取时间、数据范围与条数，
     正文序号内联（N、原话），无日期。

用法（在 solo-studio 目录或任意目录均可）：
  python doc/extractUserQuotes.py                 # 自动检查最新 Trae 库 → 提取全部原话并覆盖输出
  python doc/extractUserQuotes.py --refresh-db    # 忽略缓存戳，强制重新解密最新库
  python doc/extractUserQuotes.py --plain-db D:/path/plain.db   # 指定明文副本缓存路径（默认 TEMP）
  python doc/extractUserQuotes.py --pid 24116 --key <64位hex>   # 手动指定进程/密钥

依赖：Python 3.10+ 与 pycryptodome（pip install pycryptodome；本机已装 3.23）。
注意：只读 Trae 目录与进程内存，不写回 Trae 任何数据；密钥不会写入输出文档。
"""

import argparse
import ctypes
import ctypes.wintypes as wintypes
import datetime
import json
import os
import re
import shutil
import sqlite3
import sys

from Crypto.Cipher import AES

# ---------- 常量 ----------
PAGE_SIZE = 4096
RESERVE = 80          # SQLCipher 每页保留区（IV 16 + HMAC 64）
SALT_SIZE = 16
KEY_SIZE = 32
IV_SIZE = 16
DEFAULT_LIVE_DB = os.path.join(os.environ.get("APPDATA", ""), "Trae CN", "ModularData", "ai-agent", "database.db")
DEFAULT_PLAIN_DB = os.path.join(os.environ.get("TEMP", "."), "trae-db-plain", "database_decrypted.db")
DEFAULT_WORK_DIR = os.path.join(os.environ.get("TEMP", "."), "trae-db-extract")
DEFAULT_OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "用户原话.md")
STAMP_SUFFIX = ".stamp.json"   # 明文副本对应的 live 库戳（大小+mtime），用于判断是否需要重新解密


def default_project_like():
    """默认取脚本所属项目根目录名（doc -> solo-studio -> 项目根），避免手改项目名。"""
    root = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
    name = os.path.basename(root.rstrip("\\/")) or "KsaIDE2"
    return "%%%s%%" % name

kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
MEM_COMMIT = 0x1000
READABLE_PROTECT = {0x02, 0x04, 0x08, 0x10, 0x20, 0x40, 0x80}


# ---------- 进程 / 内存 ----------
class MBI(ctypes.Structure):
    _fields_ = [
        ("BaseAddress", ctypes.c_ulonglong),
        ("AllocationBase", ctypes.c_ulonglong),
        ("AllocationProtect", wintypes.DWORD),
        ("_pad1", wintypes.DWORD),
        ("RegionSize", ctypes.c_ulonglong),
        ("State", wintypes.DWORD),
        ("Protect", wintypes.DWORD),
        ("Type", wintypes.DWORD),
        ("_pad2", wintypes.DWORD),
    ]


class PROCESSENTRY32W(ctypes.Structure):
    _fields_ = [
        ("dwSize", wintypes.DWORD),
        ("cntUsage", wintypes.DWORD),
        ("th32ProcessID", wintypes.DWORD),
        ("th32DefaultHeapID", ctypes.POINTER(ctypes.c_ulong)),
        ("th32ModuleID", wintypes.DWORD),
        ("cntThreads", wintypes.DWORD),
        ("th32ParentProcessID", wintypes.DWORD),
        ("pcPriClassBase", ctypes.c_long),
        ("dwFlags", wintypes.DWORD),
        ("szExeFile", wintypes.WCHAR * 260),
    ]


class MODULEENTRY32W(ctypes.Structure):
    _fields_ = [
        ("dwSize", wintypes.DWORD),
        ("th32ModuleID", wintypes.DWORD),
        ("th32ProcessID", wintypes.DWORD),
        ("GlblcntUsage", wintypes.DWORD),
        ("ProccntUsage", wintypes.DWORD),
        ("modBaseAddr", ctypes.POINTER(ctypes.c_byte)),
        ("modBaseSize", wintypes.DWORD),
        ("hModule", wintypes.HMODULE),
        ("szModule", wintypes.WCHAR * 256),
        ("szExePath", wintypes.WCHAR * 260),
    ]


def setup_api():
    kernel32.OpenProcess.restype = wintypes.HANDLE
    kernel32.OpenProcess.argtypes = [wintypes.DWORD, wintypes.BOOL, wintypes.DWORD]
    kernel32.CloseHandle.argtypes = [wintypes.HANDLE]
    kernel32.ReadProcessMemory.argtypes = [
        wintypes.HANDLE, ctypes.c_ulonglong, ctypes.c_void_p, ctypes.c_size_t,
        ctypes.POINTER(ctypes.c_size_t),
    ]
    kernel32.VirtualQueryEx.restype = ctypes.c_size_t
    kernel32.VirtualQueryEx.argtypes = [
        wintypes.HANDLE, ctypes.c_void_p, ctypes.POINTER(MBI), ctypes.c_size_t,
    ]
    kernel32.CreateToolhelp32Snapshot.restype = wintypes.HANDLE
    kernel32.Process32FirstW.argtypes = [wintypes.HANDLE, ctypes.POINTER(PROCESSENTRY32W)]
    kernel32.Process32NextW.argtypes = [wintypes.HANDLE, ctypes.POINTER(PROCESSENTRY32W)]
    kernel32.Module32FirstW.argtypes = [wintypes.HANDLE, ctypes.POINTER(MODULEENTRY32W)]
    kernel32.Module32NextW.argtypes = [wintypes.HANDLE, ctypes.POINTER(MODULEENTRY32W)]


def list_trae_pids():
    snap = kernel32.CreateToolhelp32Snapshot(0x00000002, 0)
    if not snap or snap == ctypes.c_void_p(-1).value:
        return []
    pe = PROCESSENTRY32W()
    pe.dwSize = ctypes.sizeof(PROCESSENTRY32W)
    pids = []
    ok = kernel32.Process32FirstW(snap, ctypes.byref(pe))
    while ok:
        if pe.szExeFile.lower() == "trae cn.exe":
            pids.append(pe.th32ProcessID)
        ok = kernel32.Process32NextW(snap, ctypes.byref(pe))
    kernel32.CloseHandle(snap)
    return pids


def process_has_module(pid, module_name="harness.dll"):
    snap = kernel32.CreateToolhelp32Snapshot(0x00000008 | 0x00000010, pid)
    if not snap or snap == ctypes.c_void_p(-1).value:
        return False
    me = MODULEENTRY32W()
    me.dwSize = ctypes.sizeof(MODULEENTRY32W)
    found = False
    ok = kernel32.Module32FirstW(snap, ctypes.byref(me))
    while ok:
        if me.szModule.lower() == module_name.lower():
            found = True
            break
        ok = kernel32.Module32NextW(snap, ctypes.byref(me))
    kernel32.CloseHandle(snap)
    return found


def read_mem(h, addr, size):
    buf = ctypes.create_string_buffer(size)
    n = ctypes.c_size_t(0)
    if kernel32.ReadProcessMemory(h, ctypes.c_ulonglong(addr), buf, size, ctypes.byref(n)):
        return buf.raw[:n.value]
    return None


def enum_regions(h):
    regions = []
    addr = 0
    mbi = MBI()
    while addr < 0x7FFFFFFFFFFF:
        ret = kernel32.VirtualQueryEx(h, ctypes.c_void_p(addr), ctypes.byref(mbi), ctypes.sizeof(mbi))
        if ret == 0:
            break
        if mbi.State == MEM_COMMIT and mbi.Protect in READABLE_PROTECT and 0 < mbi.RegionSize < 500 * 1024 * 1024:
            regions.append((mbi.BaseAddress, mbi.RegionSize))
        nxt = mbi.BaseAddress + mbi.RegionSize
        if nxt <= addr:
            break
        addr = nxt
    return regions


def verify_enc_key(enc_key, page1):
    try:
        salt = page1[:SALT_SIZE]
        mac_salt = bytes(b ^ 0x3A for b in salt)
        mac_key = hashlib_pbkdf2(enc_key, mac_salt)
        hmac_data = page1[SALT_SIZE:PAGE_SIZE - RESERVE + IV_SIZE]
        stored_hmac = page1[PAGE_SIZE - 64:PAGE_SIZE]
        hm = hmac_new(mac_key, hmac_data)
        hm.update((1).to_bytes(4, "little"))
        return hm.digest() == stored_hmac
    except Exception:
        return False


def hashlib_pbkdf2(enc_key, mac_salt):
    import hashlib
    return hashlib.pbkdf2_hmac("sha512", enc_key, mac_salt, 2, dklen=KEY_SIZE)


def hmac_new(mac_key, data):
    import hmac
    return hmac.new(mac_key, data, "sha512")


def scan_key_in_pid(pid, page1, salt_hex):
    h = kernel32.OpenProcess(0x0010 | 0x0400, False, pid)
    if not h:
        return None
    try:
        patterns = [
            re.compile(rb"x'([0-9a-fA-F]{64,192})'"),
            re.compile(rb"'([0-9a-fA-F]{64})'"),
            re.compile(rb"([0-9a-fA-F]{64})"),
        ]
        for base, size in enum_regions(h):
            data = read_mem(h, base, size)
            if not data:
                continue
            for pat in patterns:
                for m in pat.finditer(data):
                    hex_str = (m.group(1) if m.lastindex else m.group(0)).decode()
                    if len(hex_str) == 96:
                        key_hex, matched_salt = hex_str[:64], hex_str[64:]
                    elif len(hex_str) == 64:
                        key_hex, matched_salt = hex_str, salt_hex
                    elif len(hex_str) > 96 and len(hex_str) % 2 == 0:
                        key_hex, matched_salt = hex_str[:64], hex_str[-32:]
                    else:
                        continue
                    if matched_salt.lower() != salt_hex.lower():
                        continue
                    enc_key = bytes.fromhex(key_hex)
                    if verify_enc_key(enc_key, page1):
                        return key_hex
    finally:
        kernel32.CloseHandle(h)
    return None


def find_enc_key(page1, salt_hex, forced_pid=None, forced_key=None):
    if forced_key:
        enc_key = bytes.fromhex(forced_key)
        if verify_enc_key(enc_key, page1):
            return forced_key
        raise RuntimeError("指定的 --key 未通过 HMAC 校验")
    pids = [forced_pid] if forced_pid else list_trae_pids()
    if not pids:
        raise RuntimeError("未发现运行中的 Trae CN 进程，请先启动 Trae CN 或用 --pid/--key 指定")
    ordered = sorted(pids, key=lambda p: 0 if process_has_module(p) else 1)
    for pid in ordered:
        print("[key] 扫描进程 PID=%s ..." % pid)
        key_hex = scan_key_in_pid(pid, page1, salt_hex)
        if key_hex:
            print("[key] 已校验密钥：%s...（完整密钥不输出）" % key_hex[:8])
            return key_hex
    raise RuntimeError("所有 Trae CN 进程内存均未扫描到有效密钥（可能版本变更），可用 --key 手动传入")


# ---------- SQLCipher 解密 + WAL 合并 ----------
def decrypt_page(enc_key, page, pgno):
    iv = page[PAGE_SIZE - RESERVE:PAGE_SIZE - RESERVE + IV_SIZE]
    if pgno == 1:
        enc = page[SALT_SIZE:PAGE_SIZE - RESERVE]
        dec = AES.new(enc_key, AES.MODE_CBC, iv).decrypt(enc)
        return b"SQLite format 3\x00" + dec + b"\x00" * RESERVE
    enc = page[0:PAGE_SIZE - RESERVE]
    dec = AES.new(enc_key, AES.MODE_CBC, iv).decrypt(enc)
    return dec + b"\x00" * RESERVE


def decrypt_main_db(enc_key, src_path, out_path):
    total_pages = os.path.getsize(src_path) // PAGE_SIZE
    os.makedirs(os.path.dirname(out_path), exist_ok=True)
    with open(src_path, "rb") as fin, open(out_path, "wb") as fout:
        for pgno in range(1, total_pages + 1):
            page = fin.read(PAGE_SIZE)
            if len(page) < PAGE_SIZE:
                break
            fout.write(decrypt_page(enc_key, page, pgno))
            if pgno % 50000 == 0:
                print("[decrypt] 主库 %d/%d 页" % (pgno, total_pages))
    print("[decrypt] 主库完成：%d 页 -> %s" % (total_pages, out_path))


def wal_checksum(buf, s0, s1, big_endian):
    for i in range(0, len(buf) - 7, 8):
        x0 = int.from_bytes(buf[i:i + 4], "big" if big_endian else "little")
        x1 = int.from_bytes(buf[i + 4:i + 8], "big" if big_endian else "little")
        s0 = (s0 + x0 + s1) & 0xFFFFFFFF
        s1 = (s1 + x1 + s0) & 0xFFFFFFFF
    return s0, s1


def apply_wal(enc_key, wal_path, plain_path):
    if not os.path.exists(wal_path) or os.path.getsize(wal_path) < 32:
        return
    with open(wal_path, "rb") as f:
        wal = f.read()
    magic = int.from_bytes(wal[0:4], "big")
    if magic not in (0x377F0682, 0x377F0683):
        print("[wal] magic 未知，跳过 WAL")
        return
    big_endian = magic == 0x377F0683
    page_size = int.from_bytes(wal[8:12], "big")
    header_salt = wal[16:24]
    hc0, hc1 = wal_checksum(wal[0:24], 0, 0, big_endian)
    if hc0 != int.from_bytes(wal[24:28], "big") or hc1 != int.from_bytes(wal[28:32], "big"):
        print("[wal] 头部校验失败，跳过 WAL")
        return
    s0, s1 = hc0, hc1
    pending = {}
    committed = {}
    committed_size = 0
    offset = 32
    valid_frames = 0
    while offset + 24 + page_size <= len(wal):
        fh = wal[offset:offset + 24]
        if fh[8:16] != header_salt:
            break
        pgno = int.from_bytes(fh[0:4], "big")
        db_size = int.from_bytes(fh[4:8], "big")
        page = wal[offset + 24:offset + 24 + page_size]
        c0, c1 = wal_checksum(fh[0:8] + page, s0, s1, big_endian)
        if c0 != int.from_bytes(fh[16:20], "big") or c1 != int.from_bytes(fh[20:24], "big"):
            break
        s0, s1 = c0, c1
        pending[pgno] = page
        valid_frames += 1
        if db_size > 0:
            committed = dict(pending)
            committed_size = db_size
        offset += 24 + page_size
    print("[wal] 有效帧=%d，已提交页=%d" % (valid_frames, len(committed)))
    if not committed:
        return
    with open(plain_path, "r+b") as f:
        for pgno, enc_page in committed.items():
            if pgno < 1:
                continue
            f.seek((pgno - 1) * PAGE_SIZE)
            f.write(decrypt_page(enc_key, enc_page, pgno))
        if committed_size > 0:
            wanted = committed_size * PAGE_SIZE
            f.seek(0, os.SEEK_END)
            if f.tell() > wanted:
                f.truncate(wanted)
    print("[wal] 已合并到明文副本")


def source_stamp(live_db):
    """记录 live 库（主库 + WAL）的大小与修改时间；任一变化都视为有新内容，必须重新解密。"""
    stamp = {}
    for key, path in (("db", live_db), ("wal", live_db + "-wal")):
        if os.path.exists(path):
            info = os.stat(path)
            stamp[key] = {"size": info.st_size, "mtime_ns": info.st_mtime_ns}
    return stamp


def read_stamp(plain_db):
    try:
        with open(plain_db + STAMP_SUFFIX, "r", encoding="utf-8") as f:
            return json.load(f)
    except Exception:
        return None


def write_stamp(plain_db, stamp):
    with open(plain_db + STAMP_SUFFIX, "w", encoding="utf-8") as f:
        json.dump(stamp, f)


def build_plain_db(args):
    live_db = args.live_db
    if not os.path.exists(live_db):
        raise RuntimeError("Trae 数据库不存在：%s" % live_db)
    stamp = source_stamp(live_db)
    if not args.refresh_db and os.path.exists(args.plain_db) and read_stamp(args.plain_db) == stamp:
        print("[db] 明文副本与 Trae 库一致（无新内容），复用：%s" % args.plain_db)
        return
    print("[db] 检测到 Trae 库有更新或尚无副本，重新解密最新库...")
    os.makedirs(DEFAULT_WORK_DIR, exist_ok=True)
    enc_copy = os.path.join(DEFAULT_WORK_DIR, "database.db")
    for suffix in ("", "-wal", "-shm"):
        leftover = enc_copy + suffix
        if os.path.exists(leftover):
            os.remove(leftover)   # 清理上次中断残留
    print("[db] 复制加密库（约 2GB，请稍候）...")
    shutil.copy2(live_db, enc_copy)
    for suffix in ("-wal", "-shm"):
        src = live_db + suffix
        if os.path.exists(src):
            shutil.copy2(src, enc_copy + suffix)
    with open(enc_copy, "rb") as f:
        page1 = f.read(PAGE_SIZE)
    plain_dir = os.path.dirname(os.path.abspath(args.plain_db))
    os.makedirs(plain_dir, exist_ok=True)
    tmp_plain = args.plain_db + ".tmp"
    if os.path.exists(tmp_plain):
        os.remove(tmp_plain)
    try:
        if page1[:16] == b"SQLite format 3\x00":
            # 极少数情况下库未加密，直接使用副本
            shutil.copy2(enc_copy, tmp_plain)
        else:
            salt_hex = page1[:SALT_SIZE].hex()
            key_hex = find_enc_key(page1, salt_hex, args.pid, args.key)
            enc_key = bytes.fromhex(key_hex)
            decrypt_main_db(enc_key, enc_copy, tmp_plain)
            apply_wal(enc_key, enc_copy + "-wal", tmp_plain)
        # 先解密到 .tmp 再原子替换，避免中断留下半成品被当成有效副本
        os.replace(tmp_plain, args.plain_db)
        write_stamp(args.plain_db, stamp)
        print("[db] 明文副本已刷新：db=%s 字节，wal=%s 字节"
              % (stamp.get("db", {}).get("size", 0), stamp.get("wal", {}).get("size", 0)))
    finally:
        # 加密副本与临时明文仅为解密中转，完成后清理，避免重复占用磁盘
        for suffix in ("", "-wal", "-shm"):
            leftover = enc_copy + suffix
            if os.path.exists(leftover):
                try:
                    os.remove(leftover)
                except OSError:
                    pass
        if os.path.exists(tmp_plain):
            try:
                os.remove(tmp_plain)
            except OSError:
                pass


# ---------- 提取原话 ----------
def extract_text(content):
    if not content:
        return None
    try:
        arr = json.loads(content)
    except Exception:
        return content
    if not isinstance(arr, list):
        return content
    texts = [item.get("text_content") for item in arr if isinstance(item, dict) and item.get("text_content")]
    return "\n".join(texts) if texts else None


def is_noise(text):
    s = (text or "").strip()
    return (not s) or s.startswith("<system-reminder>") or "SYSTEM NOTIFICATION" in s[:200]


def fetch_quotes(plain_db, project_like):
    uri = "file:%s?mode=ro" % os.path.abspath(plain_db).replace("\\", "/")
    conn = sqlite3.connect(uri, uri=True)
    try:
        cur = conn.cursor()
        cur.execute(
            """
            SELECT m.created_at, g.content
            FROM chat_message m
            JOIN session_project sp ON sp.session_id = m.session_id
            JOIN project p ON p.project_id = sp.project_id
            LEFT JOIN chat_message_general g ON g.message_id = m.message_id
            WHERE m.message_role = 'user'
              AND p.absolute_path LIKE ?
            ORDER BY m.created_at ASC, m.id ASC
            """,
            (project_like,),
        )
        quotes = []
        for _created_at, content in cur.fetchall():
            text = extract_text(content)
            if is_noise(text):
                continue
            quotes.append(text.strip())
        return quotes
    finally:
        conn.close()


def write_markdown(quotes, out_path, plain_db, project_like):
    script_path = os.path.abspath(__file__)
    now = datetime.datetime.now().strftime("%Y-%m-%d %H:%M:%S")
    lines = [
        "> 提取脚本：`%s`" % script_path,
        "> 提取时间：%s ｜ 数据源：Trae CN 本地加密库（明文副本：`%s`）｜ 范围：项目路径含 `%s` 的会话，共 %d 条"
        % (now, plain_db, project_like, len(quotes)),
        "",
    ]
    for idx, text in enumerate(quotes, 1):
        lines.append("%d、%s" % (idx, text))
        lines.append("")
    os.makedirs(os.path.dirname(os.path.abspath(out_path)), exist_ok=True)
    with open(out_path, "w", encoding="utf-8", newline="\n") as f:
        f.write("\n".join(lines))
    print("[out] %d 条原话 -> %s（整体覆盖）" % (len(quotes), out_path))
    print("[out] 最新一条：%s" % quotes[-1].splitlines()[0][:60])


def main():
    parser = argparse.ArgumentParser(description="提取 KsaIDE2 项目相关的 Trae 用户原话")
    parser.add_argument("--out", default=DEFAULT_OUT, help="输出 Markdown 路径（默认脚本同目录 用户原话.md）")
    parser.add_argument("--live-db", default=DEFAULT_LIVE_DB, help="Trae 加密 database.db 路径")
    parser.add_argument("--plain-db", default=DEFAULT_PLAIN_DB, help="解密后明文库缓存路径")
    parser.add_argument("--refresh-db", action="store_true", help="强制重新复制/取密钥/解密最新库")
    parser.add_argument("--pid", type=int, default=None, help="手动指定 Trae 进程 PID")
    parser.add_argument("--key", default=None, help="手动指定 64 位 hex SQLCipher 密钥")
    parser.add_argument("--project-like", default=default_project_like(), help="project.absolute_path 的 LIKE 匹配值（默认取脚本所属项目根目录名）")
    args = parser.parse_args()

    setup_api()
    build_plain_db(args)
    quotes = fetch_quotes(args.plain_db, args.project_like)
    if not quotes:
        raise RuntimeError("未提取到任何原话，请检查 --project-like 与会话/项目关联表")
    write_markdown(quotes, args.out, args.plain_db, args.project_like)


if __name__ == "__main__":
    try:
        main()
    except Exception as exc:
        print("[ERROR] %s" % exc, file=sys.stderr)
        sys.exit(1)

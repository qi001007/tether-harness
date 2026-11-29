"""Windows os.scandir baseline for ntfs_index_bench.cpp's crawl mode."""

import argparse
import bisect
import ctypes
from ctypes import wintypes
from operator import itemgetter
import os
import stat
from time import perf_counter


class ProcessMemoryCounters(ctypes.Structure):
    _fields_ = [
        ("cb", wintypes.DWORD),
        ("PageFaultCount", wintypes.DWORD),
        ("PeakWorkingSetSize", ctypes.c_size_t),
        ("WorkingSetSize", ctypes.c_size_t),
        ("QuotaPeakPagedPoolUsage", ctypes.c_size_t),
        ("QuotaPagedPoolUsage", ctypes.c_size_t),
        ("QuotaPeakNonPagedPoolUsage", ctypes.c_size_t),
        ("QuotaNonPagedPoolUsage", ctypes.c_size_t),
        ("PagefileUsage", ctypes.c_size_t),
        ("PeakPagefileUsage", ctypes.c_size_t),
    ]


def peak_working_set_mib():
    get_process = ctypes.WinDLL("kernel32", use_last_error=True).GetCurrentProcess
    get_process.argtypes = []
    get_process.restype = wintypes.HANDLE
    get_memory = ctypes.WinDLL("psapi", use_last_error=True).GetProcessMemoryInfo
    get_memory.argtypes = [wintypes.HANDLE, ctypes.POINTER(ProcessMemoryCounters), wintypes.DWORD]
    get_memory.restype = wintypes.BOOL
    memory = ProcessMemoryCounters()
    memory.cb = ctypes.sizeof(memory)
    if not get_memory(get_process(), ctypes.byref(memory), memory.cb):
        raise ctypes.WinError(ctypes.get_last_error())
    return memory.PeakWorkingSetSize / 1024**2


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("root")
    parser.add_argument("filename", nargs="?", default="README.md")
    args = parser.parse_args()

    start = perf_counter()
    root = os.path.abspath(args.root)
    if not root.startswith("\\\\?\\"):
        root = "\\\\?\\UNC\\" + root[2:] if root.startswith("\\\\") else "\\\\?\\" + root

    index = []
    pending = [root]
    while pending:
        with os.scandir(pending.pop()) as entries:
            for entry in entries:
                info = entry.stat(follow_symlinks=False)
                if info.st_file_attributes & stat.FILE_ATTRIBUTE_REPARSE_POINT:
                    continue
                if stat.S_ISDIR(info.st_mode):
                    pending.append(entry.path)
                else:
                    index.append((entry.name, entry.path))
    by_name = itemgetter(0)
    index.sort(key=by_name)
    matches = bisect.bisect_right(index, args.filename, key=by_name) - bisect.bisect_left(
        index, args.filename, key=by_name
    )
    wall_ms = (perf_counter() - start) * 1000
    print(
        f"scandir status=ok wall_ms={wall_ms:.6f} files={len(index)} "
        f"exact_matches={matches} peak_ws_mib={peak_working_set_mib():.6f}"
    )


if __name__ == "__main__":
    main()

"""Read-only, local hardware inventory for the authenticated device owner."""

from __future__ import annotations

import json
import os
import platform
import re
import shutil
import subprocess
import sys
import threading
import time
from pathlib import Path
from typing import Any

HARDWARE_INFO_PROTOCOL = 1

_WINDOWS_QUERY = r"""
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
$os = Get-CimInstance Win32_OperatingSystem -ErrorAction SilentlyContinue
$processors = @(Get-CimInstance Win32_Processor -ErrorAction SilentlyContinue)
$cpu = @($processors | ForEach-Object Name)
$gpu = @(Get-CimInstance Win32_VideoController -ErrorAction SilentlyContinue |
         Where-Object { $_.PNPDeviceID -like 'PCI\*' } | ForEach-Object Name)
$ram = (Get-CimInstance Win32_PhysicalMemory -ErrorAction SilentlyContinue |
        Measure-Object Capacity -Sum).Sum
if (-not $ram) { $ram = (Get-CimInstance Win32_ComputerSystem -ErrorAction SilentlyContinue).TotalPhysicalMemory }
$available = $null
if ($null -ne $os.FreePhysicalMemory) { $available = 1KB * $os.FreePhysicalMemory }
$volumes = @(Get-CimInstance Win32_LogicalDisk -Filter 'DriveType=3' -ErrorAction SilentlyContinue |
             Where-Object { $_.Size -gt 0 -and $null -ne $_.FreeSpace })
[ordered]@{
  os = $os.Caption
  cpu = $cpu
  cpu_cores = ($processors | Measure-Object NumberOfCores -Sum).Sum
  cpu_threads = ($processors | Measure-Object NumberOfLogicalProcessors -Sum).Sum
  gpu = $gpu
  memory_bytes = $ram
  memory_available_bytes = $available
  storage_bytes = ($volumes | Measure-Object Size -Sum).Sum
  storage_available_bytes = ($volumes | Measure-Object FreeSpace -Sum).Sum
} | ConvertTo-Json -Compress
"""

_lock = threading.Lock()
_sample: tuple[float, dict[str, Any]] | None = None


def _command(*argv: str) -> str:
    try:
        return subprocess.run(
            argv, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, check=True,
            timeout=6, encoding="utf-8", errors="replace",
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        ).stdout.strip()
    except (OSError, subprocess.SubprocessError):
        return ""


def _json_command(*argv: str) -> dict[str, Any]:
    try:
        result = json.loads(_command(*argv))
    except ValueError:
        return {}
    return result if isinstance(result, dict) else {}


def _read_text(path: str) -> str:
    try:
        return Path(path).read_text(encoding="utf-8", errors="replace")
    except OSError:
        return ""


def _linux_volumes() -> dict[int, Any]:
    # Mounts can point to the same filesystem (bind mounts, btrfs subvolumes).
    # A block device is counted once; network mounts, tmpfs and snap loops
    # are outside the fixed storage total.
    mounts = _json_command("findmnt", "--json", "--list", "--output", "SOURCE,TARGET").get("filesystems") or []
    totals: dict[int, Any] = {}
    for mount in mounts:
        source = str(mount.get("source") or "").split("[", 1)[0]
        target = mount.get("target")
        if not source.startswith("/dev/") or not target or os.path.basename(os.path.realpath(source)).startswith("loop"):
            continue
        try:
            device = os.stat(source).st_rdev
            if device and device not in totals:
                totals[device] = shutil.disk_usage(target)
        except OSError:
            continue
    return totals


def _linux_inventory() -> dict[str, Any]:
    try:
        os_name = platform.freedesktop_os_release().get("PRETTY_NAME")
    except OSError:
        os_name = None
    cpuinfo = _read_text("/proc/cpuinfo")
    cpu = re.findall(r"^model name[ \t]*:[ \t]*(.+)$", cpuinfo, re.MULTILINE)
    if not cpu:
        cpu = re.findall(r"^Hardware[ \t]*:[ \t]*(.+)$", cpuinfo, re.MULTILINE)
    board = _read_text("/proc/device-tree/model").strip("\0\n")
    if board:
        chip = re.search(r"brcm,(bcm\d+)", _read_text("/proc/device-tree/compatible"))
        cpu = [f"{chip.group(1).upper()} · {board}" if chip else board]
    processors = [dict(re.findall(r"^(physical id|core id|processor)[ \t]*:[ \t]*(\d+)", block, re.MULTILINE))
                  for block in cpuinfo.split("\n\n") if re.search(r"^processor[ \t]*:", block, re.MULTILINE)]
    cores = {(processor.get("physical id"), processor.get("core id")) for processor in processors}
    physical_cores = len(cores) if all(None not in core for core in cores) else None
    memory = dict(re.findall(r"^(MemTotal|MemAvailable):[ \t]*(\d+)[ \t]+kB", _read_text("/proc/meminfo"), re.MULTILINE))
    gpu = re.findall(r"^\S+\s+[^:]+\s+\[(?:0300|0302|0380)\]:\s+(.+)$",
                     _command("lspci", "-nn"), re.MULTILINE)
    if not gpu and Path("/sys/module/v3d").is_dir():
        gpu = ["VideoCore (V3D)"]
    totals = _linux_volumes()
    return {
        "os": os_name or f"Linux {platform.release()}",
        "cpu": cpu,
        "cpu_cores": physical_cores,
        "cpu_threads": len(processors) or os.cpu_count(),
        "gpu": gpu,
        "memory_bytes": int(memory["MemTotal"]) * 1024 if "MemTotal" in memory else None,
        "memory_available_bytes": int(memory["MemAvailable"]) * 1024 if "MemAvailable" in memory else None,
        "storage_bytes": sum(volume.total for volume in totals.values()),
        "storage_available_bytes": sum(volume.free for volume in totals.values()),
    }


def _mac_free_memory() -> int | None:
    vm = _command("/usr/bin/vm_stat")
    page_size = re.search(r"page size of (\d+) bytes", vm)
    free_pages = re.search(r"^Pages free:\s*(\d+)", vm, re.MULTILINE)
    return int(page_size.group(1)) * int(free_pages.group(1)) if page_size and free_pages else None


def _mac_inventory() -> dict[str, Any]:
    profile = _json_command("/usr/sbin/system_profiler", "SPHardwareDataType", "SPDisplaysDataType", "-json")
    specs = next(iter(profile.get("SPHardwareDataType") or []), {})
    hardware = dict(re.findall(r"^(hw\.(?:memsize|physicalcpu|logicalcpu)):\s*(\d+)",
                               _command("/usr/sbin/sysctl", "hw.memsize", "hw.physicalcpu", "hw.logicalcpu"), re.MULTILINE))
    try:
        system_volume = shutil.disk_usage("/")
    except OSError:
        system_volume = None
    return {
        "os": f"macOS {platform.mac_ver()[0]}".rstrip(),
        "cpu": [specs.get("chip_type") or specs.get("cpu_type")],
        "cpu_cores": int(hardware.get("hw.physicalcpu", 0)),
        "cpu_threads": int(hardware.get("hw.logicalcpu", 0)),
        "gpu": [display.get("sppci_model") for display in (profile.get("SPDisplaysDataType") or [])],
        "memory_bytes": int(hardware.get("hw.memsize", 0)),
        "memory_free_bytes": _mac_free_memory(),
        "storage_bytes": system_volume.total if system_volume else None,
        "storage_available_bytes": system_volume.free if system_volume else None,
        "storage_scope": "system",
    }


def _inventory() -> dict[str, Any]:
    family = platform.system()
    if family == "Windows":
        raw = _json_command("powershell.exe", "-NoProfile", "-NonInteractive", "-Command", _WINDOWS_QUERY)
    elif family == "Linux":
        raw = _linux_inventory()
    elif family == "Darwin":
        raw = _mac_inventory()
    else:
        raw = {}

    os_name = raw.get("os")
    if not os_name:
        os_name = f"Windows build {sys.getwindowsversion().build}" if family == "Windows" else platform.platform(terse=True)
    result: dict[str, Any] = {"os": str(os_name).strip()[:180]}
    for field in ("cpu", "gpu"):
        models = list(dict.fromkeys(value.strip()[:180] for value in (raw.get(field) or [])
                                    if isinstance(value, str) and value.strip()))
        if models:
            result[field] = models
    for field in ("cpu_cores", "cpu_threads"):
        count = raw.get(field)
        if type(count) in (int, float) and count > 0:
            result[field] = int(count)
    if family in ("Windows", "Linux") and any("nvidia" in model.casefold() for model in result.get("gpu", [])):
        # Use the installed GPU driver rather than the 32-bit CIM AdapterRAM field.
        nvidia = _command("nvidia-smi", "--query-gpu=name,memory.total", "--format=csv,noheader,nounits")
        memory_rows = []
        for line in nvidia.splitlines():
            name, _, mib = line.rpartition(",")
            if name.strip() and mib.strip().isdecimal() and int(mib) > 0:
                memory_rows.append({"name": name.strip()[:180], "bytes": int(mib) * 1024 ** 2})
        if memory_rows:
            result["gpu_vram"] = memory_rows
    memory = raw.get("memory_bytes")
    if type(memory) in (int, float) and memory > 0:
        result["memory_bytes"] = int(memory)
        for field in ("memory_available_bytes", "memory_free_bytes"):
            amount = raw.get(field)
            if type(amount) in (int, float) and 0 <= amount <= memory:
                result[field] = int(amount)
    capacity, available = raw.get("storage_bytes"), raw.get("storage_available_bytes")
    if type(capacity) in (int, float) and type(available) in (int, float) and 0 <= available <= capacity and capacity > 0:
        result["storage_bytes"] = int(capacity)
        result["storage_available_bytes"] = int(available)
        result["storage_scope"] = raw.get("storage_scope") or "fixed"
    return result


def _capacity() -> dict[str, int]:
    """Refresh only changing counters, without enumerating processors or displays."""
    family = platform.system()
    values = {}
    if family == "Windows":
        import ctypes

        # MEMORYSTATUSEX begins with two DWORDs followed by seven DWORDLONGs.
        status = (ctypes.c_uint64 * 8)()
        status[0] = ctypes.sizeof(status)
        kernel = ctypes.windll.kernel32
        if kernel.GlobalMemoryStatusEx(ctypes.byref(status)):
            values["memory_available_bytes"] = status[2]
        mask = kernel.GetLogicalDrives()
        volumes = []
        for index in range(26):
            root = chr(65 + index) + ":\\"
            if mask & (1 << index) and kernel.GetDriveTypeW(root) == 3:
                try:
                    volumes.append(shutil.disk_usage(root))
                except OSError:
                    continue
    elif family == "Linux":
        available = re.search(r"^MemAvailable:\s+(\d+)", _read_text("/proc/meminfo"), re.MULTILINE)
        if available:
            values["memory_available_bytes"] = int(available.group(1)) * 1024
        volumes = list(_linux_volumes().values())
    elif family == "Darwin":
        free = _mac_free_memory()
        if free is not None:
            values["memory_free_bytes"] = free
        try:
            volumes = [shutil.disk_usage("/")]
        except OSError:
            volumes = []
    else:
        return values
    if volumes:
        values["storage_bytes"] = sum(v.total for v in volumes)
        values["storage_available_bytes"] = sum(v.free for v in volumes)
    return values


def hardware_info(*, refresh: bool = False) -> dict[str, Any]:
    global _sample
    with _lock:
        expired = _sample is None or time.monotonic() - _sample[0] >= 15
        # A cold Windows CIM query can time out while the machine is starting.
        # Do not keep that partial inventory for the lifetime of the node.
        if refresh or _sample is None or (expired and platform.system() == "Windows"
                                          and not (_sample[1].get("cpu") and _sample[1].get("memory_bytes"))):
            data = _inventory()
            if platform.system() == "Windows" and not data.get("memory_bytes"):
                data = {**(_sample[1] if _sample else {}), **data, **_capacity()}
        elif expired:
            data = {**_sample[1], **_capacity()}
        else:
            return _sample[1]
        _sample = time.monotonic(), data
        return data

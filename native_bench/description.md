# Workstream A 原生基准

在 Windows 上运行 Winsock 回环基线及 Win32 和 Python 文件索引基线。编译输出和本机实测报告放在 Git 忽略的 `.scratch/track2/`。

```powershell
New-Item -ItemType Directory -Force .scratch/track2 | Out-Null
$toolBin = 'E:\C_mingw64\mingw64\bin'
$env:Path = "$toolBin;$env:Path"
& "$toolBin\gcc.exe" -O2 -std=c17 -Wall -Wextra native_bench/lan_net_bench.c -o .scratch/track2/lan_net_bench.exe -lws2_32 -lbcrypt
& "$toolBin\g++.exe" -O2 -std=c++20 -Wall -Wextra -municode native_bench/ntfs_index_bench.cpp -o .scratch/track2/ntfs_index_bench.exe -lpsapi
```

- UDP · 在两个进程中设置同一个 `LAN_BENCH_TOKEN`。服务端运行 `lan_net_bench.exe listen 127.0.0.1 0`，客户端运行 `lan_net_bench.exe probe 127.0.0.1 <ready-port>`。每次探测发送 1,000 个带 HMAC-SHA-256 的请求，按序号和运行随机值校验回包，成功样本按最近秩计算分位数。监听端持续运行，客户端完成后可停止它。
- TCP · 服务端运行 `lan_net_bench.exe tcp-server 127.0.0.1 0`，客户端运行 `lan_net_bench.exe tcp-client 127.0.0.1 <ready-port>`。计时从连接建立后开始，用 64 KiB 缓冲区传输 64 MiB，两端在接收方确认字节数后报速率。固定缓冲区复用省去应用层中转拷贝，Winsock 仍处理用户态与内核之间的数据移动。
- 文件索引 · `.scratch/track2/ntfs_index_bench.exe crawl . README.md` 和 `python native_bench/scandir_index_bench.py . README.md` 生成按文件名排序的索引，统计精确、区分大小写的匹配和进程峰值工作集。两者包含隐藏项，跳过重解析点。`ntfs_index_bench.exe usn . README.md` 通过只读卷句柄遍历 MFT 记录，并按父引用号计入工作区内的项目。USN 记录可能合并硬链接别名，整卷读取成本也随工作区外的文件数变化。卷访问被拒绝时会报告权限和错误码并跳过测量。

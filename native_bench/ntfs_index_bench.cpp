#define WIN32_LEAN_AND_MEAN
#define NOMINMAX
#include <windows.h>
#include <winioctl.h>
#include <psapi.h>

#include <algorithm>
#include <chrono>
#include <cstddef>
#include <cstring>
#include <filesystem>
#include <iomanip>
#include <iostream>
#include <limits>
#include <stdexcept>
#include <string>
#include <string_view>
#include <system_error>
#include <utility>
#include <vector>

namespace {

constexpr double mib = 1024.0 * 1024.0;
constexpr DWORD directory = FILE_ATTRIBUTE_DIRECTORY;
constexpr DWORD reparse_point = FILE_ATTRIBUTE_REPARSE_POINT;
using Clock = std::chrono::steady_clock;

template <auto Close>
class Handle {
public:
    explicit Handle(HANDLE value) : value_(value) {}
    ~Handle() { if (valid()) Close(value_); }
    Handle(const Handle&) = delete;
    Handle& operator=(const Handle&) = delete;
    bool valid() const { return value_ != INVALID_HANDLE_VALUE && value_ != nullptr; }
    HANDLE get() const { return value_; }

private:
    HANDLE value_;
};

[[noreturn]] void fail(const char* operation, DWORD error = GetLastError())
{
    throw std::system_error(static_cast<int>(error), std::system_category(), operation);
}

const char* privilege()
{
    HANDLE value = nullptr;
    if (!OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &value)) {
        return "unknown";
    }
    Handle<CloseHandle> token(value);
    TOKEN_ELEVATION elevation{};
    DWORD returned = 0;
    if (!GetTokenInformation(token.get(), TokenElevation, &elevation, sizeof(elevation), &returned)) {
        return "unknown";
    }
    return elevation.TokenIsElevated ? "elevated" : "not_elevated";
}

double peak_working_set_mib()
{
    PROCESS_MEMORY_COUNTERS memory{};
    if (!GetProcessMemoryInfo(GetCurrentProcess(), &memory, sizeof(memory))) {
        fail("GetProcessMemoryInfo");
    }
    return memory.PeakWorkingSetSize / mib;
}

struct Result {
    size_t files = 0;
    size_t matches = 0;
    size_t volume_records = 0;
};

std::wstring extended_path(const std::wstring& path)
{
    if (path.starts_with(L"\\\\?\\")) return path;
    if (path.starts_with(L"\\\\")) return L"\\\\?\\UNC\\" + path.substr(2);
    return L"\\\\?\\" + path;
}

template <class Index, class Name>
size_t sort_and_count(Index& index, const std::wstring& query, Name name)
{
    std::ranges::sort(index, {}, name);
    const auto hits = std::ranges::equal_range(index, query, {}, name);
    return static_cast<size_t>(hits.size());
}

Result crawl(const std::wstring& root, const std::wstring& query)
{
    const auto path = extended_path(root);
    const DWORD attributes = GetFileAttributesW(path.c_str());
    if (attributes == INVALID_FILE_ATTRIBUTES) fail("GetFileAttributesW root");
    if (!(attributes & directory)) fail("Expected a directory root", ERROR_DIRECTORY);

    using Entry = std::pair<std::wstring, std::wstring>;
    std::vector<Entry> index;
    std::vector<std::wstring> pending{path};
    while (!pending.empty()) {
        auto prefix = std::move(pending.back());
        pending.pop_back();
        if (prefix.back() != L'\\') prefix += L'\\';

        WIN32_FIND_DATAW data{};
        Handle<FindClose> search(FindFirstFileExW((prefix + L"*").c_str(), FindExInfoBasic,
                                                 &data, FindExSearchNameMatch, nullptr,
                                                 FIND_FIRST_EX_LARGE_FETCH));
        if (!search.valid()) {
            const DWORD error = GetLastError();
            if (error == ERROR_FILE_NOT_FOUND) continue;
            fail("FindFirstFileExW", error);
        }
        do {
            const std::wstring name = data.cFileName;
            if (name == L"." || name == L".." || (data.dwFileAttributes & reparse_point)) continue;
            if (data.dwFileAttributes & directory) {
                pending.push_back(prefix + name);
            } else {
                index.emplace_back(name, prefix + name);
            }
        } while (FindNextFileW(search.get(), &data));
        const DWORD error = GetLastError();
        if (error != ERROR_NO_MORE_FILES) fail("FindNextFileW", error);
    }
    return {index.size(), sort_and_count(index, query, &Entry::first)};
}

struct Record {
    DWORDLONG id;
    DWORDLONG parent;
    DWORD attributes;
    std::wstring name;
};

std::vector<Record> read_volume_records(HANDLE volume)
{
    MFT_ENUM_DATA cursor{0, 0, (std::numeric_limits<USN>::max)()};
    std::vector<std::byte> buffer(1024 * 1024);
    std::vector<Record> records;
    for (;;) {
        DWORD used = 0;
        if (!DeviceIoControl(volume, FSCTL_ENUM_USN_DATA, &cursor, sizeof(cursor),
                             buffer.data(), static_cast<DWORD>(buffer.size()), &used, nullptr)) {
            const DWORD error = GetLastError();
            if (error == ERROR_HANDLE_EOF) break;
            fail("FSCTL_ENUM_USN_DATA", error);
        }

        DWORDLONG next = 0;
        if (used < sizeof(next)) throw std::runtime_error("Missing MFT enumeration cursor");
        std::memcpy(&next, buffer.data(), sizeof(next));
        if (next <= cursor.StartFileReferenceNumber) {
            throw std::runtime_error("MFT enumeration cursor did not advance");
        }
        cursor.StartFileReferenceNumber = next;
        // MinGW exposes the NTFS USN_RECORD_V2 layout as USN_RECORD.
        constexpr size_t header_bytes = offsetof(USN_RECORD, FileName);
        for (size_t offset = sizeof(next); offset < used;) {
            if (used - offset < header_bytes) throw std::runtime_error("Truncated USN record");
            USN_RECORD record{};
            std::memcpy(&record, buffer.data() + offset, header_bytes);
            if (record.MajorVersion != 2 || record.RecordLength > used - offset ||
                record.FileNameOffset < header_bytes || record.FileNameLength % sizeof(wchar_t) ||
                record.FileNameOffset + record.FileNameLength > record.RecordLength) {
                throw std::runtime_error("Unexpected NTFS USN record layout");
            }
            std::wstring name(record.FileNameLength / sizeof(wchar_t), L'\0');
            std::memcpy(name.data(), buffer.data() + offset + record.FileNameOffset,
                        record.FileNameLength);
            records.push_back({record.FileReferenceNumber, record.ParentFileReferenceNumber,
                               record.FileAttributes, std::move(name)});
            offset += record.RecordLength;
        }
    }
    return records;
}

Result usn(const std::wstring& root, const std::wstring& query)
{
    wchar_t mount[MAX_PATH]{};
    if (!GetVolumePathNameW(root.c_str(), mount, MAX_PATH)) fail("GetVolumePathNameW");
    wchar_t volume_path[MAX_PATH]{};
    if (!GetVolumeNameForVolumeMountPointW(mount, volume_path, MAX_PATH)) {
        fail("GetVolumeNameForVolumeMountPointW");
    }
    wchar_t filesystem[MAX_PATH]{};
    if (!GetVolumeInformationW(volume_path, nullptr, 0, nullptr, nullptr, nullptr, filesystem, MAX_PATH)) {
        fail("GetVolumeInformationW");
    }
    if (std::wstring_view(filesystem) != L"NTFS") fail("Expected NTFS volume", ERROR_NOT_SUPPORTED);

    std::wstring device = volume_path;
    device.pop_back();  // CreateFileW needs the volume GUID without its trailing slash.
    Handle<CloseHandle> volume(CreateFileW(device.c_str(), GENERIC_READ,
                                           FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
                                           nullptr, OPEN_EXISTING, 0, nullptr));
    if (!volume.valid()) fail("CreateFileW volume");
    Handle<CloseHandle> folder(CreateFileW(extended_path(root).c_str(), FILE_READ_ATTRIBUTES,
                                           FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
                                           nullptr, OPEN_EXISTING, FILE_FLAG_BACKUP_SEMANTICS, nullptr));
    if (!folder.valid()) fail("CreateFileW root");
    BY_HANDLE_FILE_INFORMATION info{};
    if (!GetFileInformationByHandle(folder.get(), &info)) fail("GetFileInformationByHandle");
    if (!(info.dwFileAttributes & directory)) fail("Expected a directory root", ERROR_DIRECTORY);
    const DWORDLONG root_id = (static_cast<DWORDLONG>(info.nFileIndexHigh) << 32) | info.nFileIndexLow;

    auto records = read_volume_records(volume.get());
    std::ranges::sort(records, {}, &Record::parent);
    std::vector<DWORDLONG> pending{root_id};
    std::vector<const Record*> index;
    while (!pending.empty()) {
        const auto id = pending.back();
        pending.pop_back();
        for (const auto& child : std::ranges::equal_range(records, id, {}, &Record::parent)) {
            if (child.id == root_id || (child.attributes & reparse_point)) continue;
            if (child.attributes & directory) {
                pending.push_back(child.id);
            } else {
                index.push_back(&child);
            }
        }
    }
    const auto name = [](const Record* record) -> const std::wstring& { return record->name; };
    return {index.size(), sort_and_count(index, query, name), records.size()};
}

}  // namespace

int wmain(int argc, wchar_t** argv)
{
    const std::wstring_view mode = argc >= 2 ? argv[1] : L"";
    if (argc < 3 || argc > 4 || (mode != L"crawl" && mode != L"usn")) {
        std::cerr << "Usage: ntfs_index_bench {crawl|usn} root [exact-filename]\n";
        return 1;
    }
    const bool use_usn = mode == L"usn";
    const char* elevation = privilege();
    auto elapsed_ms = [](Clock::time_point start) {
        return std::chrono::duration<double, std::milli>(Clock::now() - start).count();
    };
    const auto start = Clock::now();
    try {
        const auto root = std::filesystem::absolute(argv[2]).lexically_normal().make_preferred().wstring();
        const std::wstring query = argc == 4 ? argv[3] : L"README.md";
        const auto result = use_usn ? usn(root, query) : crawl(root, query);
        const double ms = elapsed_ms(start);
        const double peak = peak_working_set_mib();
        std::cout << std::fixed << std::setprecision(6) << (use_usn ? "usn" : "crawl")
                  << " status=ok privilege=" << elevation << " wall_ms=" << ms
                  << " files=" << result.files << " exact_matches=" << result.matches;
        if (use_usn) std::cout << " volume_records=" << result.volume_records;
        std::cout << " peak_ws_mib=" << peak << '\n';
    } catch (const std::system_error& error) {
        const int code = error.code().value();
        if (use_usn && (code == ERROR_ACCESS_DENIED || code == ERROR_PRIVILEGE_NOT_HELD ||
                        code == ERROR_JOURNAL_NOT_ACTIVE || code == ERROR_NOT_SUPPORTED)) {
            const double ms = elapsed_ms(start);
            const double peak = peak_working_set_mib();
            std::cout << std::fixed << std::setprecision(6) << "usn status=skipped privilege=" << elevation
                      << " win32_error=" << code << " wall_ms=" << ms
                      << " files=n/a exact_matches=n/a volume_records=n/a"
                      << " peak_ws_mib=" << peak << '\n';
            std::cerr << error.what() << '\n';
            return 0;
        }
        std::cerr << error.what() << " (error " << code << ")\n";
        return 1;
    } catch (const std::exception& error) {
        std::cerr << error.what() << '\n';
        return 1;
    }
    return 0;
}

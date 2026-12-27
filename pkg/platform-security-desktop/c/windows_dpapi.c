#if defined(_WIN32)
#include <windows.h>
#include <aclapi.h>
#include <wchar.h>
#include <dpapi.h>
#include <stddef.h>
#include <stdint.h>
#include <string.h>

#define ARAHKAN_DPAPI_OK 0
#define ARAHKAN_DPAPI_ACCESS_DENIED 2
#define ARAHKAN_DPAPI_UNAVAILABLE 3
#define ARAHKAN_DPAPI_BUFFER_TOO_SMALL 4
#define ARAHKAN_DPAPI_INVALID_ARG -1

#define ARAHKAN_DPAPI_MAX_BYTES (1024u * 1024u)
#define ARAHKAN_DPAPI_CIPHER_OVERHEAD (4096u)

static const uint8_t kEntropy[] = "arahkan-vault-v1";

int32_t arahkan_win_dpapi_protect(
    const uint8_t *in_ptr,
    size_t in_len,
    uint8_t *out_ptr,
    size_t out_cap,
    size_t *out_len
) {
    if ((in_len > 0 && !in_ptr) || in_len > ARAHKAN_DPAPI_MAX_BYTES) {
        return ARAHKAN_DPAPI_INVALID_ARG;
    }
    DATA_BLOB in_blob;
    in_blob.cbData = (DWORD)in_len;
    in_blob.pbData = (BYTE *)(in_len > 0 ? in_ptr : (const uint8_t *)"");

    DATA_BLOB entropy_blob;
    entropy_blob.cbData = (DWORD)(sizeof(kEntropy) - 1);
    entropy_blob.pbData = (BYTE *)kEntropy;

    DATA_BLOB out_blob;
    out_blob.cbData = 0;
    out_blob.pbData = NULL;

    BOOL ok = CryptProtectData(
        &in_blob,
        L"Arahkan Secret",
        &entropy_blob,
        NULL,
        NULL,
        CRYPTPROTECT_UI_FORBIDDEN,
        &out_blob
    );
    if (!ok) {
        DWORD err = GetLastError();
        if (err == ERROR_ACCESS_DENIED) {
            return ARAHKAN_DPAPI_ACCESS_DENIED;
        }
        return ARAHKAN_DPAPI_UNAVAILABLE;
    }

    size_t n = (size_t)out_blob.cbData;
    if (out_len) {
        *out_len = n;
    }
    if (out_cap < n) {
        if (out_blob.pbData) {
            SecureZeroMemory(out_blob.pbData, out_blob.cbData);
            LocalFree(out_blob.pbData);
        }
        return ARAHKAN_DPAPI_BUFFER_TOO_SMALL;
    }
    if (n > 0 && out_ptr) {
        memcpy(out_ptr, out_blob.pbData, n);
    }
    if (out_blob.pbData) {
        SecureZeroMemory(out_blob.pbData, out_blob.cbData);
        LocalFree(out_blob.pbData);
    }
    return ARAHKAN_DPAPI_OK;
}

int32_t arahkan_win_dpapi_unprotect(
    const uint8_t *in_ptr,
    size_t in_len,
    uint8_t *out_ptr,
    size_t out_cap,
    size_t *out_len
) {
    if (!in_ptr || in_len == 0 || in_len > ARAHKAN_DPAPI_MAX_BYTES + ARAHKAN_DPAPI_CIPHER_OVERHEAD) {
        return ARAHKAN_DPAPI_INVALID_ARG;
    }
    DATA_BLOB in_blob;
    in_blob.cbData = (DWORD)in_len;
    in_blob.pbData = (BYTE *)in_ptr;

    DATA_BLOB entropy_blob;
    entropy_blob.cbData = (DWORD)(sizeof(kEntropy) - 1);
    entropy_blob.pbData = (BYTE *)kEntropy;

    DATA_BLOB out_blob;
    out_blob.cbData = 0;
    out_blob.pbData = NULL;

    BOOL ok = CryptUnprotectData(
        &in_blob,
        NULL,
        &entropy_blob,
        NULL,
        NULL,
        CRYPTPROTECT_UI_FORBIDDEN,
        &out_blob
    );
    if (!ok) {
        DWORD err = GetLastError();
        if (err == ERROR_ACCESS_DENIED || err == NTE_BAD_KEY_STATE) {
            return ARAHKAN_DPAPI_ACCESS_DENIED;
        }
        return ARAHKAN_DPAPI_UNAVAILABLE;
    }

    size_t n = (size_t)out_blob.cbData;
    if (out_len) {
        *out_len = n;
    }
    if (out_cap < n) {
        if (out_blob.pbData) {
            SecureZeroMemory(out_blob.pbData, out_blob.cbData);
            LocalFree(out_blob.pbData);
        }
        return ARAHKAN_DPAPI_BUFFER_TOO_SMALL;
    }
    if (n > 0 && out_ptr) {
        memcpy(out_ptr, out_blob.pbData, n);
    }
    if (out_blob.pbData) {
        SecureZeroMemory(out_blob.pbData, out_blob.cbData);
        LocalFree(out_blob.pbData);
    }
    return ARAHKAN_DPAPI_OK;
}

int32_t arahkan_win_acl_write_owner(
    const uint8_t *path_ptr, size_t path_len, const uint8_t *data, size_t data_len
) {
    if (!path_ptr || path_len == 0 || path_len > 32768u || memchr(path_ptr, 0, path_len)
            || !data || data_len > 65536u) {
        return ARAHKAN_DPAPI_INVALID_ARG;
    }
    int wlen = MultiByteToWideChar(CP_UTF8, MB_ERR_INVALID_CHARS, (const char *)path_ptr, (int)path_len, NULL, 0);
    if (wlen <= 0) {
        return ARAHKAN_DPAPI_INVALID_ARG;
    }
    LPWSTR wpath = (LPWSTR)HeapAlloc(GetProcessHeap(), HEAP_ZERO_MEMORY, ((size_t)wlen + 1u) * sizeof(WCHAR));
    if (!wpath) {
        return ARAHKAN_DPAPI_UNAVAILABLE;
    }
    if (MultiByteToWideChar(CP_UTF8, MB_ERR_INVALID_CHARS, (const char *)path_ptr, (int)path_len, wpath, wlen) <= 0) {
        HeapFree(GetProcessHeap(), 0, wpath);
        return ARAHKAN_DPAPI_INVALID_ARG;
    }
    wpath[wlen] = L'\0';

    HANDLE token = NULL;
    if (!OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &token)) {
        HeapFree(GetProcessHeap(), 0, wpath);
        return ARAHKAN_DPAPI_ACCESS_DENIED;
    }
    DWORD user_size = 0;
    GetTokenInformation(token, TokenUser, NULL, 0, &user_size);
    if (user_size == 0) {
        CloseHandle(token);
        HeapFree(GetProcessHeap(), 0, wpath);
        return ARAHKAN_DPAPI_ACCESS_DENIED;
    }
    PTOKEN_USER token_user = (PTOKEN_USER)HeapAlloc(GetProcessHeap(), HEAP_ZERO_MEMORY, user_size);
    if (!token_user) {
        CloseHandle(token);
        HeapFree(GetProcessHeap(), 0, wpath);
        return ARAHKAN_DPAPI_UNAVAILABLE;
    }
    if (!GetTokenInformation(token, TokenUser, token_user, user_size, &user_size)) {
        HeapFree(GetProcessHeap(), 0, token_user);
        CloseHandle(token);
        HeapFree(GetProcessHeap(), 0, wpath);
        return ARAHKAN_DPAPI_ACCESS_DENIED;
    }

    EXPLICIT_ACCESSW ea;
    ZeroMemory(&ea, sizeof(ea));
    ea.grfAccessPermissions = GENERIC_ALL;
    ea.grfAccessMode = SET_ACCESS;
    ea.grfInheritance = NO_INHERITANCE;
    ea.Trustee.TrusteeForm = TRUSTEE_IS_SID;
    ea.Trustee.TrusteeType = TRUSTEE_IS_USER;
    ea.Trustee.ptstrName = (LPWSTR)token_user->User.Sid;

    PACL dacl = NULL;
    DWORD acl_rc = SetEntriesInAclW(1, &ea, NULL, &dacl);
    int32_t result = ARAHKAN_DPAPI_ACCESS_DENIED;
    SECURITY_DESCRIPTOR descriptor;
    if (acl_rc == ERROR_SUCCESS && dacl
            && InitializeSecurityDescriptor(&descriptor, SECURITY_DESCRIPTOR_REVISION)
            && SetSecurityDescriptorDacl(&descriptor, TRUE, dacl, FALSE)
            && SetSecurityDescriptorControl(&descriptor, SE_DACL_PROTECTED, SE_DACL_PROTECTED)) {
        SECURITY_ATTRIBUTES security = {sizeof(security), &descriptor, FALSE};
        size_t temp_capacity = (size_t)wlen + 64u;
        LPWSTR temp = (LPWSTR)HeapAlloc(GetProcessHeap(), 0, temp_capacity * sizeof(WCHAR));
        if (temp) {
            for (unsigned attempt = 0; attempt < 16; attempt++) {
                if (swprintf(temp, temp_capacity, L"%ls.%lu.%llu.%u.tmp", wpath,
                             (unsigned long)GetCurrentProcessId(),
                             (unsigned long long)GetTickCount64(), attempt) < 0) {
                    break;
                }
                HANDLE file = CreateFileW(temp, GENERIC_WRITE, 0, &security, CREATE_NEW, FILE_ATTRIBUTE_NORMAL, NULL);
                if (file == INVALID_HANDLE_VALUE) {
                    if (GetLastError() == ERROR_FILE_EXISTS) {
                        continue;
                    }
                    break;
                }
                DWORD written = 0;
                BOOL saved = WriteFile(file, data, (DWORD)data_len, &written, NULL)
                    && written == (DWORD)data_len && FlushFileBuffers(file);
                if (CloseHandle(file) && saved
                        && MoveFileExW(temp, wpath, MOVEFILE_REPLACE_EXISTING | MOVEFILE_WRITE_THROUGH)) {
                    result = ARAHKAN_DPAPI_OK;
                } else {
                    DeleteFileW(temp);
                }
                break;
            }
            HeapFree(GetProcessHeap(), 0, temp);
        }
    }
    if (dacl) {
        LocalFree(dacl);
    }
    HeapFree(GetProcessHeap(), 0, token_user);
    CloseHandle(token);
    HeapFree(GetProcessHeap(), 0, wpath);
    return result;
}
#endif

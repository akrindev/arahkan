#if defined(_WIN32)
#include <windows.h>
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
#endif

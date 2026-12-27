#if defined(__APPLE__)
#include <CoreFoundation/CoreFoundation.h>
#include <Security/Security.h>
#include <stddef.h>
#include <stdint.h>
#include <string.h>

#define ARAHKAN_KC_OK 0
#define ARAHKAN_KC_NOT_FOUND 1
#define ARAHKAN_KC_ACCESS_DENIED 2
#define ARAHKAN_KC_UNAVAILABLE 3
#define ARAHKAN_KC_BUFFER_TOO_SMALL 4
#define ARAHKAN_KC_INVALID_ARG -1
#define ARAHKAN_KC_MAX_SECRET_BYTES (1024u * 1024u)

static const char *kServiceName = "dev.akrin.arahkan";

static void zero_bytes(void *ptr, size_t len) {
    if (!ptr || len == 0) {
        return;
    }
    volatile uint8_t *p = (volatile uint8_t *)ptr;
    while (len-- > 0) {
        *p++ = 0;
    }
}

static int should_fallback_dp_status(OSStatus st) {
    return st == errSecMissingEntitlement
        || st == errSecNotAvailable
        || st == errSecInteractionNotAllowed;
}

static int32_t map_os_status(OSStatus st) {
    if (st == errSecSuccess) {
        return ARAHKAN_KC_OK;
    }
    if (st == errSecItemNotFound) {
        return ARAHKAN_KC_NOT_FOUND;
    }
    if (st == errSecAuthFailed || st == errSecInteractionNotAllowed || st == errSecUserCanceled || st == errSecNoAccessForItem || st == errSecMissingEntitlement) {
        return ARAHKAN_KC_ACCESS_DENIED;
    }
    return ARAHKAN_KC_UNAVAILABLE;
}

static CFMutableDictionaryRef make_base_query(const uint8_t *ref_ptr, size_t ref_len, int use_dp_keychain) {
    CFStringRef service = CFStringCreateWithCString(kCFAllocatorDefault, kServiceName, kCFStringEncodingUTF8);
    if (!service) {
        return NULL;
    }
    CFStringRef account = CFStringCreateWithBytes(
        kCFAllocatorDefault,
        ref_ptr,
        (CFIndex)ref_len,
        kCFStringEncodingUTF8,
        false
    );
    if (!account) {
        CFRelease(service);
        return NULL;
    }
    CFMutableDictionaryRef query = CFDictionaryCreateMutable(
        kCFAllocatorDefault,
        0,
        &kCFTypeDictionaryKeyCallBacks,
        &kCFTypeDictionaryValueCallBacks
    );
    if (!query) {
        CFRelease(account);
        CFRelease(service);
        return NULL;
    }
    CFDictionarySetValue(query, kSecClass, kSecClassGenericPassword);
    CFDictionarySetValue(query, kSecAttrService, service);
    CFDictionarySetValue(query, kSecAttrAccount, account);
    if (use_dp_keychain) {
        CFDictionarySetValue(query, kSecUseDataProtectionKeychain, kCFBooleanTrue);
    }
    CFRelease(account);
    CFRelease(service);
    return query;
}

static int32_t kc_get_impl(
    const uint8_t *ref_ptr,
    size_t ref_len,
    uint8_t *out_ptr,
    size_t out_cap,
    size_t *out_len,
    int use_dp_keychain,
    OSStatus *raw_status
) {
    CFMutableDictionaryRef query = make_base_query(ref_ptr, ref_len, use_dp_keychain);
    if (!query) {
        *raw_status = errSecAllocate;
        return ARAHKAN_KC_UNAVAILABLE;
    }
    CFDictionarySetValue(query, kSecReturnData, kCFBooleanTrue);
    CFDictionarySetValue(query, kSecMatchLimit, kSecMatchLimitOne);

    CFTypeRef result = NULL;
    OSStatus st = SecItemCopyMatching(query, &result);
    CFRelease(query);
    *raw_status = st;
    if (st != errSecSuccess) {
        return map_os_status(st);
    }
    if (!result || CFGetTypeID(result) != CFDataGetTypeID()) {
        if (result) {
            CFRelease(result);
        }
        return ARAHKAN_KC_UNAVAILABLE;
    }
    CFDataRef data = (CFDataRef)result;
    CFIndex data_len = CFDataGetLength(data);
    if (data_len < 0) {
        CFRelease(result);
        return ARAHKAN_KC_UNAVAILABLE;
    }
    size_t n = (size_t)data_len;
    if (out_len) {
        *out_len = n;
    }
    if (out_cap < n) {
        CFRelease(result);
        return ARAHKAN_KC_BUFFER_TOO_SMALL;
    }
    if (n > 0 && out_ptr) {
        const UInt8 *src = CFDataGetBytePtr(data);
        memcpy(out_ptr, src, n);
    }
    CFRelease(result);
    return ARAHKAN_KC_OK;
}

int32_t arahkan_macos_keychain_get(
    const uint8_t *ref_ptr,
    size_t ref_len,
    uint8_t *out_ptr,
    size_t out_cap,
    size_t *out_len
) {
    if (!ref_ptr || ref_len == 0 || memchr(ref_ptr, 0, ref_len) != NULL) {
        return ARAHKAN_KC_INVALID_ARG;
    }
    OSStatus st = errSecSuccess;
    int32_t rc = kc_get_impl(ref_ptr, ref_len, out_ptr, out_cap, out_len, 1, &st);
    if (st == errSecItemNotFound || should_fallback_dp_status(st)) {
        rc = kc_get_impl(ref_ptr, ref_len, out_ptr, out_cap, out_len, 0, &st);
    }
    return rc;
}

static int32_t kc_put_impl(
    const uint8_t *ref_ptr,
    size_t ref_len,
    const uint8_t *val_ptr,
    size_t val_len,
    int use_dp_keychain,
    OSStatus *raw_status
) {
    CFMutableDictionaryRef query = make_base_query(ref_ptr, ref_len, use_dp_keychain);
    if (!query) {
        *raw_status = errSecAllocate;
        return ARAHKAN_KC_UNAVAILABLE;
    }
    uint8_t *copy = NULL;
    if (val_len > 0) {
        copy = (uint8_t *)malloc(val_len);
        if (!copy) {
            CFRelease(query);
            *raw_status = errSecAllocate;
            return ARAHKAN_KC_UNAVAILABLE;
        }
        memcpy(copy, val_ptr, val_len);
    }
    CFDataRef data = CFDataCreateWithBytesNoCopy(
        kCFAllocatorDefault,
        copy ? copy : (const UInt8 *)"",
        (CFIndex)val_len,
        kCFAllocatorNull
    );
    if (!data) {
        if (copy) {
            zero_bytes(copy, val_len);
            free(copy);
        }
        CFRelease(query);
        *raw_status = errSecAllocate;
        return ARAHKAN_KC_UNAVAILABLE;
    }

    CFMutableDictionaryRef attrs = CFDictionaryCreateMutable(
        kCFAllocatorDefault,
        0,
        &kCFTypeDictionaryKeyCallBacks,
        &kCFTypeDictionaryValueCallBacks
    );
    if (!attrs) {
        CFRelease(data);
        if (copy) {
            zero_bytes(copy, val_len);
            free(copy);
        }
        CFRelease(query);
        *raw_status = errSecAllocate;
        return ARAHKAN_KC_UNAVAILABLE;
    }
    CFDictionarySetValue(attrs, kSecValueData, data);
    CFDictionarySetValue(attrs, kSecAttrAccessible, kSecAttrAccessibleAfterFirstUnlock);
    OSStatus st = SecItemUpdate(query, attrs);

    if (st == errSecItemNotFound) {
        CFDictionarySetValue(query, kSecValueData, data);
        CFDictionarySetValue(query, kSecAttrAccessible, kSecAttrAccessibleAfterFirstUnlock);
        st = SecItemAdd(query, NULL);
        if (st == errSecDuplicateItem) {
            CFDictionaryRemoveValue(query, kSecValueData);
            CFDictionaryRemoveValue(query, kSecAttrAccessible);
            st = SecItemUpdate(query, attrs);
        }
    }
    CFRelease(attrs);
    CFRelease(data);
    CFRelease(query);
    if (copy) {
        zero_bytes(copy, val_len);
        free(copy);
    }
    *raw_status = st;
    return map_os_status(st);
}

int32_t arahkan_macos_keychain_put(
    const uint8_t *ref_ptr,
    size_t ref_len,
    const uint8_t *val_ptr,
    size_t val_len
) {
    if (!ref_ptr || ref_len == 0 || memchr(ref_ptr, 0, ref_len) != NULL || val_len > ARAHKAN_KC_MAX_SECRET_BYTES || (val_len > 0 && !val_ptr)) {
        return ARAHKAN_KC_INVALID_ARG;
    }
    OSStatus st = errSecSuccess;
    int32_t rc = kc_put_impl(ref_ptr, ref_len, val_ptr, val_len, 1, &st);
    if (should_fallback_dp_status(st)) {
        rc = kc_put_impl(ref_ptr, ref_len, val_ptr, val_len, 0, &st);
    }
    return rc;
}

static int32_t kc_delete_impl(
    const uint8_t *ref_ptr,
    size_t ref_len,
    int use_dp_keychain,
    OSStatus *raw_status
) {
    CFMutableDictionaryRef query = make_base_query(ref_ptr, ref_len, use_dp_keychain);
    if (!query) {
        *raw_status = errSecAllocate;
        return ARAHKAN_KC_UNAVAILABLE;
    }
    OSStatus st = SecItemDelete(query);
    CFRelease(query);
    *raw_status = st;
    return map_os_status(st);
}

int32_t arahkan_macos_keychain_delete(const uint8_t *ref_ptr, size_t ref_len) {
    if (!ref_ptr || ref_len == 0 || memchr(ref_ptr, 0, ref_len) != NULL) {
        return ARAHKAN_KC_INVALID_ARG;
    }
    OSStatus st = errSecSuccess;
    int32_t rc = kc_delete_impl(ref_ptr, ref_len, 1, &st);
    if (st == errSecItemNotFound || should_fallback_dp_status(st)) {
        rc = kc_delete_impl(ref_ptr, ref_len, 0, &st);
    } else if (rc == ARAHKAN_KC_OK) {
        OSStatus legacy_st = errSecSuccess;
        (void)kc_delete_impl(ref_ptr, ref_len, 0, &legacy_st);
    }
    return rc;
}
#endif

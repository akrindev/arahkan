#if defined(__linux__)
#include <dlfcn.h>
#include <stddef.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>

#define ARAHKAN_LS_OK 0
#define ARAHKAN_LS_NOT_FOUND 1
#define ARAHKAN_LS_ACCESS_DENIED 2
#define ARAHKAN_LS_UNAVAILABLE 3
#define ARAHKAN_LS_BUFFER_TOO_SMALL 4
#define ARAHKAN_LS_INVALID_ARG -1

#define ARAHKAN_LS_MAX_SECRET_BYTES (1024u * 1024u)

typedef struct GHashTable GHashTable;
typedef struct SecretSchema SecretSchema;
typedef struct GError {
    uint32_t domain;
    int32_t code;
    char *message;
} GError;

typedef uint32_t (*GHashFunc)(const void *key);
typedef int (*GEqualFunc)(const void *a, const void *b);

typedef GHashTable *(*FnHashTableNew)(GHashFunc hash_func, GEqualFunc key_equal_func);
typedef int (*FnHashTableInsert)(GHashTable *hash_table, void *key, void *value);
typedef void (*FnHashTableUnref)(GHashTable *hash_table);
typedef void (*FnErrorFree)(GError *error);
typedef const char *(*FnQuarkToString)(uint32_t quark);
typedef SecretSchema *(*FnSchemaNewv)(const char *name, int32_t flags, GHashTable *attrs);
typedef void (*FnSchemaUnref)(SecretSchema *schema);
typedef int (*FnPasswordStorevSync)(
    const SecretSchema *schema,
    GHashTable *attributes,
    const char *collection,
    const char *label,
    const char *password,
    void *cancellable,
    GError **error
);
typedef char *(*FnPasswordLookupvSync)(
    const SecretSchema *schema,
    GHashTable *attributes,
    void *cancellable,
    GError **error
);
typedef int (*FnPasswordClearvSync)(
    const SecretSchema *schema,
    GHashTable *attributes,
    void *cancellable,
    GError **error
);
typedef void (*FnPasswordFree)(char *password);

typedef struct LibSecretSyms {
    void *handle;
    FnHashTableNew hash_table_new;
    FnHashTableInsert hash_table_insert;
    FnHashTableUnref hash_table_unref;
    GHashFunc str_hash;
    GEqualFunc str_equal;
    FnErrorFree error_free;
    FnQuarkToString quark_to_string;
    FnSchemaNewv schema_newv;
    FnSchemaUnref schema_unref;
    FnPasswordStorevSync password_storev_sync;
    FnPasswordLookupvSync password_lookupv_sync;
    FnPasswordClearvSync password_clearv_sync;
    FnPasswordFree password_free;
} LibSecretSyms;

static void zero_bytes(void *ptr, size_t len) {
    if (!ptr || len == 0) {
        return;
    }
    volatile uint8_t *p = (volatile uint8_t *)ptr;
    while (len-- > 0) {
        *p++ = 0;
    }
}

static int contains_ascii_ci(const char *haystack, const char *needle) {
    if (!haystack || !needle) {
        return 0;
    }
    size_t nlen = strlen(needle);
    if (nlen == 0) {
        return 1;
    }
    for (const char *p = haystack; *p != '\0'; p++) {
        size_t i = 0;
        while (i < nlen && p[i] != '\0') {
            unsigned char a = (unsigned char)p[i];
            unsigned char b = (unsigned char)needle[i];
            if (a >= 'A' && a <= 'Z') {
                a = (unsigned char)(a + 32);
            }
            if (b >= 'A' && b <= 'Z') {
                b = (unsigned char)(b + 32);
            }
            if (a != b) {
                break;
            }
            i++;
        }
        if (i == nlen) {
            return 1;
        }
    }
    return 0;
}

static int32_t map_gerror(const LibSecretSyms *syms, const GError *gerr) {
    if (!gerr) {
        return ARAHKAN_LS_UNAVAILABLE;
    }
    if (syms && syms->quark_to_string) {
        const char *domain = syms->quark_to_string(gerr->domain);
        if (domain) {
            if (strcmp(domain, "secret-error") == 0 && gerr->code == 2) {
                return ARAHKAN_LS_ACCESS_DENIED;
            }
            if (strcmp(domain, "g-io-error-quark") == 0 && gerr->code == 14) {
                return ARAHKAN_LS_ACCESS_DENIED;
            }
        }
    }
    if (contains_ascii_ci(gerr->message, "locked")
        || contains_ascii_ci(gerr->message, "denied")
        || contains_ascii_ci(gerr->message, "permission")) {
        return ARAHKAN_LS_ACCESS_DENIED;
    }
    return ARAHKAN_LS_UNAVAILABLE;
}

static int load_libsecret(LibSecretSyms *out) {
    memset(out, 0, sizeof(*out));
    void *h = dlopen("libsecret-1.so.0", RTLD_LAZY | RTLD_LOCAL);
    if (!h) {
        return 0;
    }
    out->handle = h;
    out->hash_table_new = (FnHashTableNew)dlsym(h, "g_hash_table_new");
    out->hash_table_insert = (FnHashTableInsert)dlsym(h, "g_hash_table_insert");
    out->hash_table_unref = (FnHashTableUnref)dlsym(h, "g_hash_table_unref");
    out->str_hash = (GHashFunc)dlsym(h, "g_str_hash");
    out->str_equal = (GEqualFunc)dlsym(h, "g_str_equal");
    out->error_free = (FnErrorFree)dlsym(h, "g_error_free");
    out->quark_to_string = (FnQuarkToString)dlsym(h, "g_quark_to_string");
    out->schema_newv = (FnSchemaNewv)dlsym(h, "secret_schema_newv");
    out->schema_unref = (FnSchemaUnref)dlsym(h, "secret_schema_unref");
    out->password_storev_sync = (FnPasswordStorevSync)dlsym(h, "secret_password_storev_sync");
    out->password_lookupv_sync = (FnPasswordLookupvSync)dlsym(h, "secret_password_lookupv_sync");
    out->password_clearv_sync = (FnPasswordClearvSync)dlsym(h, "secret_password_clearv_sync");
    out->password_free = (FnPasswordFree)dlsym(h, "secret_password_free");

    if (!out->hash_table_new || !out->hash_table_insert || !out->hash_table_unref ||
        !out->str_hash || !out->str_equal || !out->error_free ||
        !out->schema_newv || !out->schema_unref ||
        !out->password_storev_sync || !out->password_lookupv_sync ||
        !out->password_clearv_sync || !out->password_free) {
        dlclose(h);
        memset(out, 0, sizeof(*out));
        return 0;
    }
    return 1;
}

static char *dup_cstr_checked(const uint8_t *ptr, size_t len) {
    if (!ptr || len == 0 || len > ARAHKAN_LS_MAX_SECRET_BYTES) {
        return NULL;
    }
    if (memchr(ptr, 0, len) != NULL) {
        return NULL;
    }
    char *copy = (char *)malloc(len + 1);
    if (!copy) {
        return NULL;
    }
    memcpy(copy, ptr, len);
    copy[len] = '\0';
    return copy;
}

static int build_schema_and_attrs(
    const LibSecretSyms *syms,
    char *account_cstr,
    SecretSchema **out_schema,
    GHashTable **out_attrs
) {
    *out_schema = NULL;
    *out_attrs = NULL;

    GHashTable *schema_attrs = syms->hash_table_new(syms->str_hash, syms->str_equal);
    if (!schema_attrs) {
        return 0;
    }
    syms->hash_table_insert(schema_attrs, (void *)"account", (void *)0);
    SecretSchema *schema = syms->schema_newv("dev.akrin.arahkan.secret", 0, schema_attrs);
    syms->hash_table_unref(schema_attrs);
    if (!schema) {
        return 0;
    }

    GHashTable *attrs = syms->hash_table_new(syms->str_hash, syms->str_equal);
    if (!attrs) {
        syms->schema_unref(schema);
        return 0;
    }
    syms->hash_table_insert(attrs, (void *)"account", (void *)account_cstr);
    *out_schema = schema;
    *out_attrs = attrs;
    return 1;
}

int32_t arahkan_linux_libsecret_probe(void) {
    LibSecretSyms syms;
    if (!load_libsecret(&syms)) {
        return 0;
    }
    dlclose(syms.handle);
    return 1;
}

int32_t arahkan_linux_libsecret_get(
    const uint8_t *ref_ptr,
    size_t ref_len,
    uint8_t *out_ptr,
    size_t out_cap,
    size_t *out_len
) {
    if (out_len) {
        *out_len = 0;
    }
    if (!ref_ptr || ref_len == 0 || memchr(ref_ptr, 0, ref_len) != NULL) {
        return ARAHKAN_LS_INVALID_ARG;
    }
    char *ref_c = dup_cstr_checked(ref_ptr, ref_len);
    if (!ref_c) {
        return ARAHKAN_LS_UNAVAILABLE;
    }
    LibSecretSyms syms;
    if (!load_libsecret(&syms)) {
        free(ref_c);
        return ARAHKAN_LS_UNAVAILABLE;
    }
    SecretSchema *schema = NULL;
    GHashTable *attrs = NULL;
    if (!build_schema_and_attrs(&syms, ref_c, &schema, &attrs)) {
        dlclose(syms.handle);
        free(ref_c);
        return ARAHKAN_LS_UNAVAILABLE;
    }

    GError *gerr = NULL;
    char *pw = syms.password_lookupv_sync(schema, attrs, NULL, &gerr);
    syms.hash_table_unref(attrs);
    syms.schema_unref(schema);
    free(ref_c);

    if (gerr) {
        int32_t err_rc = map_gerror(&syms, gerr);
        syms.error_free(gerr);
        if (pw) {
            zero_bytes(pw, strlen(pw));
            syms.password_free(pw);
        }
        dlclose(syms.handle);
        return err_rc;
    }
    if (!pw) {
        dlclose(syms.handle);
        return ARAHKAN_LS_NOT_FOUND;
    }
    size_t n = strlen(pw);
    if (n > ARAHKAN_LS_MAX_SECRET_BYTES) {
        zero_bytes(pw, n);
        syms.password_free(pw);
        dlclose(syms.handle);
        return ARAHKAN_LS_UNAVAILABLE;
    }
    if (out_len) {
        *out_len = n;
    }
    if (out_cap < n) {
        zero_bytes(pw, n);
        syms.password_free(pw);
        dlclose(syms.handle);
        return ARAHKAN_LS_BUFFER_TOO_SMALL;
    }
    if (n > 0 && out_ptr) {
        memcpy(out_ptr, pw, n);
    }
    zero_bytes(pw, n);
    syms.password_free(pw);
    dlclose(syms.handle);
    return ARAHKAN_LS_OK;
}

int32_t arahkan_linux_libsecret_put(
    const uint8_t *ref_ptr,
    size_t ref_len,
    const uint8_t *val_ptr,
    size_t val_len
) {
    if (!ref_ptr || ref_len == 0 || memchr(ref_ptr, 0, ref_len) != NULL) {
        return ARAHKAN_LS_INVALID_ARG;
    }
    if (val_len > ARAHKAN_LS_MAX_SECRET_BYTES || (val_len > 0 && !val_ptr)) {
        return ARAHKAN_LS_INVALID_ARG;
    }
    if (val_len > 0 && memchr(val_ptr, 0, val_len) != NULL) {
        return ARAHKAN_LS_INVALID_ARG;
    }

    char *ref_c = dup_cstr_checked(ref_ptr, ref_len);
    if (!ref_c) {
        return ARAHKAN_LS_UNAVAILABLE;
    }
    char *pw_c = (char *)malloc(val_len + 1);
    if (!pw_c) {
        free(ref_c);
        return ARAHKAN_LS_UNAVAILABLE;
    }
    if (val_len > 0) {
        memcpy(pw_c, val_ptr, val_len);
    }
    pw_c[val_len] = '\0';

    LibSecretSyms syms;
    if (!load_libsecret(&syms)) {
        zero_bytes(pw_c, val_len);
        free(pw_c);
        free(ref_c);
        return ARAHKAN_LS_UNAVAILABLE;
    }
    SecretSchema *schema = NULL;
    GHashTable *attrs = NULL;
    if (!build_schema_and_attrs(&syms, ref_c, &schema, &attrs)) {
        dlclose(syms.handle);
        zero_bytes(pw_c, val_len);
        free(pw_c);
        free(ref_c);
        return ARAHKAN_LS_UNAVAILABLE;
    }

    GError *gerr = NULL;
    int ok = syms.password_storev_sync(
        schema,
        attrs,
        "default",
        "Arahkan credential",
        pw_c,
        NULL,
        &gerr
    );
    syms.hash_table_unref(attrs);
    syms.schema_unref(schema);
    zero_bytes(pw_c, val_len);
    free(pw_c);
    free(ref_c);

    if (gerr) {
        int32_t err_rc = map_gerror(&syms, gerr);
        syms.error_free(gerr);
        dlclose(syms.handle);
        return err_rc;
    }
    dlclose(syms.handle);
    return ok ? ARAHKAN_LS_OK : ARAHKAN_LS_UNAVAILABLE;
}

int32_t arahkan_linux_libsecret_delete(
    const uint8_t *ref_ptr,
    size_t ref_len
) {
    if (!ref_ptr || ref_len == 0 || memchr(ref_ptr, 0, ref_len) != NULL) {
        return ARAHKAN_LS_INVALID_ARG;
    }
    char *ref_c = dup_cstr_checked(ref_ptr, ref_len);
    if (!ref_c) {
        return ARAHKAN_LS_UNAVAILABLE;
    }
    LibSecretSyms syms;
    if (!load_libsecret(&syms)) {
        free(ref_c);
        return ARAHKAN_LS_UNAVAILABLE;
    }
    SecretSchema *schema = NULL;
    GHashTable *attrs = NULL;
    if (!build_schema_and_attrs(&syms, ref_c, &schema, &attrs)) {
        dlclose(syms.handle);
        free(ref_c);
        return ARAHKAN_LS_UNAVAILABLE;
    }

    GError *gerr = NULL;
    int cleared = syms.password_clearv_sync(schema, attrs, NULL, &gerr);
    syms.hash_table_unref(attrs);
    syms.schema_unref(schema);
    free(ref_c);

    if (gerr) {
        int32_t err_rc = map_gerror(&syms, gerr);
        syms.error_free(gerr);
        dlclose(syms.handle);
        return err_rc;
    }
    dlclose(syms.handle);
    return cleared ? ARAHKAN_LS_OK : ARAHKAN_LS_NOT_FOUND;
}
#endif

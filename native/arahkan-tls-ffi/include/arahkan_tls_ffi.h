#ifndef ARAHKAN_TLS_FFI_H
#define ARAHKAN_TLS_FFI_H

#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

#define ARAHKAN_TLS_OK 0
#define ARAHKAN_TLS_WOULD_BLOCK 1
#define ARAHKAN_TLS_CLEAN_EOF 2

#define ARAHKAN_TLS_ERR_INVALID_ARG -1
#define ARAHKAN_TLS_ERR_IO -2
#define ARAHKAN_TLS_ERR_CERT_VERIFY -3
#define ARAHKAN_TLS_ERR_HANDSHAKE -4
#define ARAHKAN_TLS_ERR_CLOSED -5
#define ARAHKAN_TLS_ERR_BUFFER_TOO_SMALL -6
#define ARAHKAN_TLS_ERR_CRYPTO -7
#define ARAHKAN_TLS_ERR_PANIC -8

typedef struct ArahkanTlsClientConfig ArahkanTlsClientConfig;
typedef struct ArahkanTlsServerConfig ArahkanTlsServerConfig;
typedef struct ArahkanTlsConn ArahkanTlsConn;

int32_t arahkan_tls_last_error(uint8_t *out_ptr, size_t out_cap, size_t *out_len);

ArahkanTlsClientConfig *arahkan_tls_client_config_new(
    const uint8_t *ca_bundle_path_ptr,
    size_t ca_bundle_path_len,
    uint8_t alpn_h2
);
void arahkan_tls_client_config_free(ArahkanTlsClientConfig *cfg);
void arahkan_tls_client_config_cache_clear(void);
int32_t arahkan_tls_client_config_cache_stats(
    size_t *out_hits,
    size_t *out_misses,
    size_t *out_entries
);

ArahkanTlsServerConfig *arahkan_tls_server_config_new(
    const uint8_t *cert_pem_ptr,
    size_t cert_pem_len,
    const uint8_t *key_pem_ptr,
    size_t key_pem_len,
    uint8_t alpn_h2
);
void arahkan_tls_server_config_free(ArahkanTlsServerConfig *cfg);
void arahkan_tls_server_config_cache_clear(void);
int32_t arahkan_tls_server_config_cache_stats(
    size_t *out_hits,
    size_t *out_misses,
    size_t *out_entries
);

ArahkanTlsConn *arahkan_tls_conn_new_client(
    const ArahkanTlsClientConfig *cfg,
    const uint8_t *server_name_ptr,
    size_t server_name_len
);
ArahkanTlsConn *arahkan_tls_conn_new_server(const ArahkanTlsServerConfig *cfg);
void arahkan_tls_conn_free(ArahkanTlsConn *conn);

int32_t arahkan_tls_conn_read_tls(
    ArahkanTlsConn *conn,
    const uint8_t *in_ptr,
    size_t in_len,
    size_t *out_consumed
);
int32_t arahkan_tls_conn_write_tls(
    ArahkanTlsConn *conn,
    uint8_t *out_ptr,
    size_t out_cap,
    size_t *out_written
);
int32_t arahkan_tls_conn_wants_write(const ArahkanTlsConn *conn);
int32_t arahkan_tls_conn_is_handshaking(const ArahkanTlsConn *conn);
int32_t arahkan_tls_conn_read_plain(
    ArahkanTlsConn *conn,
    uint8_t *out_ptr,
    size_t out_cap,
    size_t *out_read
);
int32_t arahkan_tls_conn_write_plain(
    ArahkanTlsConn *conn,
    const uint8_t *in_ptr,
    size_t in_len,
    size_t *out_written
);
int32_t arahkan_tls_conn_send_close_notify(ArahkanTlsConn *conn);
int32_t arahkan_tls_conn_alpn(
    const ArahkanTlsConn *conn,
    uint8_t *out_ptr,
    size_t out_cap,
    size_t *out_len
);

int32_t arahkan_aead_seal(
    const uint8_t *key_ptr,
    size_t key_len,
    const uint8_t *nonce_ptr,
    size_t nonce_len,
    const uint8_t *aad_ptr,
    size_t aad_len,
    const uint8_t *pt_ptr,
    size_t pt_len,
    uint8_t *out_ptr,
    size_t out_cap,
    size_t *out_len
);
int32_t arahkan_aead_open(
    const uint8_t *key_ptr,
    size_t key_len,
    const uint8_t *nonce_ptr,
    size_t nonce_len,
    const uint8_t *aad_ptr,
    size_t aad_len,
    const uint8_t *ct_ptr,
    size_t ct_len,
    uint8_t *out_ptr,
    size_t out_cap,
    size_t *out_len
);
int32_t arahkan_hkdf_sha256(
    const uint8_t *ikm_ptr,
    size_t ikm_len,
    const uint8_t *salt_ptr,
    size_t salt_len,
    const uint8_t *info_ptr,
    size_t info_len,
    uint8_t *out_ptr,
    size_t out_len
);
int32_t arahkan_tls_sha256(const uint8_t *input_ptr, size_t input_len, uint8_t *out_ptr, size_t out_len);
int32_t arahkan_random_bytes(uint8_t *out_ptr, size_t out_len);

#ifdef __cplusplus
}
#endif

#endif

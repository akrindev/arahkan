use std::cell::RefCell;
use std::fs::File;
use std::io::{BufReader, Cursor, ErrorKind, Read, Write};
use std::panic::{catch_unwind, AssertUnwindSafe};
use std::ptr;
use std::slice;
use std::sync::Arc;

use aws_lc_rs::aead::{Aad, LessSafeKey, Nonce, UnboundKey, AES_256_GCM, NONCE_LEN};
use aws_lc_rs::digest::{digest, SHA256};
use aws_lc_rs::hkdf::{KeyType, Salt, HKDF_SHA256};
use aws_lc_rs::rand::{SecureRandom, SystemRandom};
use rustls::client::WebPkiServerVerifier;
use rustls::crypto::aws_lc_rs::default_provider;
use rustls::{ClientConfig, ClientConnection, Error as RustlsError, RootCertStore, ServerConfig, ServerConnection};
use rustls_pki_types::{CertificateDer, PrivateKeyDer, ServerName};
use rustls_platform_verifier::BuilderVerifierExt;

pub const ARAHKAN_TLS_OK: i32 = 0;
pub const ARAHKAN_TLS_WOULD_BLOCK: i32 = 1;
pub const ARAHKAN_TLS_CLEAN_EOF: i32 = 2;

pub const ARAHKAN_TLS_ERR_INVALID_ARG: i32 = -1;
pub const ARAHKAN_TLS_ERR_IO: i32 = -2;
pub const ARAHKAN_TLS_ERR_CERT_VERIFY: i32 = -3;
pub const ARAHKAN_TLS_ERR_HANDSHAKE: i32 = -4;
pub const ARAHKAN_TLS_ERR_CLOSED: i32 = -5;
pub const ARAHKAN_TLS_ERR_BUFFER_TOO_SMALL: i32 = -6;
pub const ARAHKAN_TLS_ERR_CRYPTO: i32 = -7;
pub const ARAHKAN_TLS_ERR_PANIC: i32 = -8;

const AES256_KEY_LEN: usize = 32;
const AES256_GCM_TAG_LEN: usize = 16;

thread_local! {
    static LAST_ERROR: RefCell<String> = const { RefCell::new(String::new()) };
}

fn set_last_error(msg: impl Into<String>) {
    let text = msg.into();
    let _ = LAST_ERROR.try_with(|cell| {
        if let Ok(mut slot) = cell.try_borrow_mut() {
            *slot = text;
        }
    });
}

fn clear_last_error() {
    set_last_error(String::new());
}

fn panic_payload_message(payload: Box<dyn std::any::Any + Send>) -> String {
    if let Some(s) = payload.downcast_ref::<&str>() {
        (*s).to_owned()
    } else if let Some(s) = payload.downcast_ref::<String>() {
        s.clone()
    } else {
        "rust panic across FFI boundary".to_owned()
    }
}

fn guard_i32<F: FnOnce() -> i32>(f: F) -> i32 {
    match catch_unwind(AssertUnwindSafe(f)) {
        Ok(code) => code,
        Err(payload) => {
            set_last_error(panic_payload_message(payload));
            ARAHKAN_TLS_ERR_PANIC
        }
    }
}

fn guard_ptr<T, F: FnOnce() -> *mut T>(f: F) -> *mut T {
    match catch_unwind(AssertUnwindSafe(f)) {
        Ok(p) => p,
        Err(payload) => {
            set_last_error(panic_payload_message(payload));
            ptr::null_mut()
        }
    }
}

unsafe fn opt_slice<'a>(ptr: *const u8, len: usize) -> Option<&'a [u8]> {
    if len == 0 {
        return Some(&[]);
    }
    if ptr.is_null() {
        return None;
    }
    Some(slice::from_raw_parts(ptr, len))
}

unsafe fn opt_slice_mut<'a>(ptr: *mut u8, len: usize) -> Option<&'a mut [u8]> {
    if len == 0 {
        return Some(&mut []);
    }
    if ptr.is_null() {
        return None;
    }
    Some(slice::from_raw_parts_mut(ptr, len))
}

unsafe fn write_out_size(out_ptr: *mut usize, val: usize) {
    if !out_ptr.is_null() {
        *out_ptr = val;
    }
}

fn classify_rustls_error(err: &RustlsError) -> i32 {
    match err {
        RustlsError::InvalidCertificate(_) | RustlsError::InvalidCertRevocationList(_) => {
            ARAHKAN_TLS_ERR_CERT_VERIFY
        }
        _ => ARAHKAN_TLS_ERR_HANDSHAKE,
    }
}

fn alpn_protocols(alpn_h2: u8) -> Vec<Vec<u8>> {
    if alpn_h2 != 0 {
        vec![b"h2".to_vec(), b"http/1.1".to_vec()]
    } else {
        vec![b"http/1.1".to_vec()]
    }
}

pub struct ArahkanTlsClientConfig {
    inner: Arc<ClientConfig>,
}

pub struct ArahkanTlsServerConfig {
    inner: Arc<ServerConfig>,
}

enum ConnKind {
    Client(ClientConnection),
    Server(ServerConnection),
}

pub struct ArahkanTlsConn {
    kind: ConnKind,
}

impl ConnKind {
    fn read_tls(&mut self, rd: &mut dyn Read) -> std::io::Result<usize> {
        match self {
            ConnKind::Client(c) => c.read_tls(rd),
            ConnKind::Server(s) => s.read_tls(rd),
        }
    }

    fn write_tls(&mut self, wr: &mut dyn Write) -> std::io::Result<usize> {
        match self {
            ConnKind::Client(c) => c.write_tls(wr),
            ConnKind::Server(s) => s.write_tls(wr),
        }
    }

    fn process_new_packets(&mut self) -> Result<rustls::IoState, RustlsError> {
        match self {
            ConnKind::Client(c) => c.process_new_packets(),
            ConnKind::Server(s) => s.process_new_packets(),
        }
    }

    fn wants_write(&self) -> bool {
        match self {
            ConnKind::Client(c) => c.wants_write(),
            ConnKind::Server(s) => s.wants_write(),
        }
    }

    fn is_handshaking(&self) -> bool {
        match self {
            ConnKind::Client(c) => c.is_handshaking(),
            ConnKind::Server(s) => s.is_handshaking(),
        }
    }

    fn read_plain(&mut self, out: &mut [u8]) -> std::io::Result<usize> {
        match self {
            ConnKind::Client(c) => c.reader().read(out),
            ConnKind::Server(s) => s.reader().read(out),
        }
    }

    fn write_plain(&mut self, data: &[u8]) -> std::io::Result<usize> {
        match self {
            ConnKind::Client(c) => c.writer().write(data),
            ConnKind::Server(s) => s.writer().write(data),
        }
    }

    fn send_close_notify(&mut self) {
        match self {
            ConnKind::Client(c) => c.send_close_notify(),
            ConnKind::Server(s) => s.send_close_notify(),
        }
    }

    fn alpn_protocol(&self) -> Option<&[u8]> {
        match self {
            ConnKind::Client(c) => c.alpn_protocol(),
            ConnKind::Server(s) => s.alpn_protocol(),
        }
    }
}

struct ExactLen(usize);

impl KeyType for ExactLen {
    fn len(&self) -> usize {
        self.0
    }
}

#[no_mangle]
pub extern "C" fn arahkan_tls_last_error(
    out_ptr: *mut u8,
    out_cap: usize,
    out_len: *mut usize,
) -> i32 {
    guard_i32(|| {
        let msg = LAST_ERROR
            .try_with(|cell| cell.try_borrow().map(|s| s.clone()).unwrap_or_default())
            .unwrap_or_default();
        let bytes = msg.as_bytes();
        unsafe {
            write_out_size(out_len, bytes.len());
            if out_cap == 0 {
                return ARAHKAN_TLS_OK;
            }
            let Some(out) = opt_slice_mut(out_ptr, out_cap) else {
                return ARAHKAN_TLS_ERR_INVALID_ARG;
            };
            let n = bytes.len().min(out.len());
            out[..n].copy_from_slice(&bytes[..n]);
        }
        ARAHKAN_TLS_OK
    })
}

fn build_client_config(ca_bundle_path: &str, alpn_h2: u8) -> Result<ClientConfig, String> {
    let provider = Arc::new(default_provider());
    let mut cfg = if !ca_bundle_path.is_empty() {
        let file = File::open(ca_bundle_path)
            .map_err(|e| format!("failed to open CA bundle '{ca_bundle_path}': {e}"))?;
        let mut reader = BufReader::new(file);
        let mut store = RootCertStore::empty();
        let mut valid_count: usize = 0;
        for cert_res in rustls_pemfile::certs(&mut reader) {
            let cert = cert_res
                .map_err(|e| format!("failed to parse PEM certificate in '{ca_bundle_path}': {e}"))?;
            store
                .add(cert)
                .map_err(|e| format!("invalid certificate in '{ca_bundle_path}': {e}"))?;
            valid_count += 1;
        }
        if valid_count == 0 {
            return Err(format!("CA bundle '{ca_bundle_path}' contained no valid certificates"));
        }
        let verifier = WebPkiServerVerifier::builder_with_provider(Arc::new(store), Arc::clone(&provider))
            .build()
            .map_err(|e| format!("failed to build WebPkiServerVerifier: {e}"))?;
        ClientConfig::builder_with_provider(provider)
            .with_safe_default_protocol_versions()
            .map_err(|e| format!("failed to configure TLS protocol versions: {e}"))?
            .dangerous()
            .with_custom_certificate_verifier(verifier)
            .with_no_client_auth()
    } else {
        ClientConfig::builder_with_provider(provider)
            .with_safe_default_protocol_versions()
            .map_err(|e| format!("failed to configure TLS protocol versions: {e}"))?
            .with_platform_verifier()
            .with_no_client_auth()
    };
    cfg.alpn_protocols = alpn_protocols(alpn_h2);
    Ok(cfg)
}

#[no_mangle]
pub extern "C" fn arahkan_tls_client_config_new(
    ca_bundle_path_ptr: *const u8,
    ca_bundle_path_len: usize,
    alpn_h2: u8,
) -> *mut ArahkanTlsClientConfig {
    guard_ptr(|| {
        clear_last_error();
        let raw_path = unsafe { opt_slice(ca_bundle_path_ptr, ca_bundle_path_len) };
        let Some(path_bytes) = raw_path else {
            set_last_error("null CA bundle path pointer with non-zero length");
            return ptr::null_mut();
        };
        let path_str = match std::str::from_utf8(path_bytes) {
            Ok(s) => s,
            Err(_) => {
                set_last_error("CA bundle path is not valid UTF-8");
                return ptr::null_mut();
            }
        };
        match build_client_config(path_str, alpn_h2) {
            Ok(cfg) => Box::into_raw(Box::new(ArahkanTlsClientConfig { inner: Arc::new(cfg) })),
            Err(msg) => {
                set_last_error(msg);
                ptr::null_mut()
            }
        }
    })
}

#[no_mangle]
pub extern "C" fn arahkan_tls_client_config_free(cfg: *mut ArahkanTlsClientConfig) {
    let _ = catch_unwind(AssertUnwindSafe(|| {
        if !cfg.is_null() {
            unsafe {
                drop(Box::from_raw(cfg));
            }
        }
    }));
}

fn build_server_config(
    cert_pem: &[u8],
    key_pem: &[u8],
    alpn_h2: u8,
) -> Result<ServerConfig, String> {
    let mut cert_reader = BufReader::new(Cursor::new(cert_pem));
    let certs: Vec<CertificateDer<'static>> = rustls_pemfile::certs(&mut cert_reader)
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| format!("failed to parse server certificate PEM: {e}"))?;
    if certs.is_empty() {
        return Err("server certificate PEM contained no certificates".to_owned());
    }
    let mut key_reader = BufReader::new(Cursor::new(key_pem));
    let key: PrivateKeyDer<'static> = rustls_pemfile::private_key(&mut key_reader)
        .map_err(|e| format!("failed to parse server private key PEM: {e}"))?
        .ok_or_else(|| "server private key PEM contained no key".to_owned())?;

    let provider = Arc::new(default_provider());
    let mut cfg = ServerConfig::builder_with_provider(provider)
        .with_safe_default_protocol_versions()
        .map_err(|e| format!("failed to configure server TLS versions: {e}"))?
        .with_no_client_auth()
        .with_single_cert(certs, key)
        .map_err(|e| format!("invalid server certificate/key pair: {e}"))?;
    cfg.alpn_protocols = alpn_protocols(alpn_h2);
    Ok(cfg)
}

#[no_mangle]
pub extern "C" fn arahkan_tls_server_config_new(
    cert_pem_ptr: *const u8,
    cert_pem_len: usize,
    key_pem_ptr: *const u8,
    key_pem_len: usize,
    alpn_h2: u8,
) -> *mut ArahkanTlsServerConfig {
    guard_ptr(|| {
        clear_last_error();
        let (Some(cert_pem), Some(key_pem)) = (
            unsafe { opt_slice(cert_pem_ptr, cert_pem_len) },
            unsafe { opt_slice(key_pem_ptr, key_pem_len) },
        ) else {
            set_last_error("null PEM pointer with non-zero length");
            return ptr::null_mut();
        };
        match build_server_config(cert_pem, key_pem, alpn_h2) {
            Ok(cfg) => Box::into_raw(Box::new(ArahkanTlsServerConfig { inner: Arc::new(cfg) })),
            Err(msg) => {
                set_last_error(msg);
                ptr::null_mut()
            }
        }
    })
}

#[no_mangle]
pub extern "C" fn arahkan_tls_server_config_free(cfg: *mut ArahkanTlsServerConfig) {
    let _ = catch_unwind(AssertUnwindSafe(|| {
        if !cfg.is_null() {
            unsafe {
                drop(Box::from_raw(cfg));
            }
        }
    }));
}

#[no_mangle]
pub extern "C" fn arahkan_tls_conn_new_client(
    cfg: *const ArahkanTlsClientConfig,
    server_name_ptr: *const u8,
    server_name_len: usize,
) -> *mut ArahkanTlsConn {
    guard_ptr(|| {
        clear_last_error();
        if cfg.is_null() {
            set_last_error("null client TLS config");
            return ptr::null_mut();
        }
        let Some(name_bytes) = (unsafe { opt_slice(server_name_ptr, server_name_len) }) else {
            set_last_error("null server name pointer");
            return ptr::null_mut();
        };
        let name_str = match std::str::from_utf8(name_bytes) {
            Ok(s) if !s.is_empty() => s,
            _ => {
                set_last_error("invalid or empty server name");
                return ptr::null_mut();
            }
        };
        let server_name = match ServerName::try_from(name_str.to_owned()) {
            Ok(sn) => sn,
            Err(_) => {
                set_last_error(format!("invalid TLS server name '{name_str}'"));
                return ptr::null_mut();
            }
        };
        let cfg_ref = unsafe { &*cfg };
        match ClientConnection::new(Arc::clone(&cfg_ref.inner), server_name) {
            Ok(conn) => Box::into_raw(Box::new(ArahkanTlsConn {
                kind: ConnKind::Client(conn),
            })),
            Err(e) => {
                set_last_error(format!("failed to create TLS client connection: {e}"));
                ptr::null_mut()
            }
        }
    })
}

#[no_mangle]
pub extern "C" fn arahkan_tls_conn_new_server(
    cfg: *const ArahkanTlsServerConfig,
) -> *mut ArahkanTlsConn {
    guard_ptr(|| {
        clear_last_error();
        if cfg.is_null() {
            set_last_error("null server TLS config");
            return ptr::null_mut();
        }
        let cfg_ref = unsafe { &*cfg };
        match ServerConnection::new(Arc::clone(&cfg_ref.inner)) {
            Ok(conn) => Box::into_raw(Box::new(ArahkanTlsConn {
                kind: ConnKind::Server(conn),
            })),
            Err(e) => {
                set_last_error(format!("failed to create TLS server connection: {e}"));
                ptr::null_mut()
            }
        }
    })
}

#[no_mangle]
pub extern "C" fn arahkan_tls_conn_free(conn: *mut ArahkanTlsConn) {
    let _ = catch_unwind(AssertUnwindSafe(|| {
        if !conn.is_null() {
            unsafe {
                drop(Box::from_raw(conn));
            }
        }
    }));
}

#[no_mangle]
pub extern "C" fn arahkan_tls_conn_read_tls(
    conn: *mut ArahkanTlsConn,
    in_ptr: *const u8,
    in_len: usize,
    out_consumed: *mut usize,
) -> i32 {
    guard_i32(|| {
        clear_last_error();
        if conn.is_null() {
            set_last_error("null TLS connection");
            return ARAHKAN_TLS_ERR_INVALID_ARG;
        }
        let Some(input) = (unsafe { opt_slice(in_ptr, in_len) }) else {
            set_last_error("null input buffer");
            return ARAHKAN_TLS_ERR_INVALID_ARG;
        };
        let conn_ref = unsafe { &mut *conn };
        let mut cursor = Cursor::new(input);
        let consumed = match conn_ref.kind.read_tls(&mut cursor) {
            Ok(n) => n,
            Err(e) => {
                set_last_error(format!("read_tls failed: {e}"));
                return ARAHKAN_TLS_ERR_IO;
            }
        };
        unsafe {
            write_out_size(out_consumed, consumed);
        }
        if let Err(e) = conn_ref.kind.process_new_packets() {
            let code = classify_rustls_error(&e);
            set_last_error(format!("TLS packet processing failed: {e}"));
            return code;
        }
        ARAHKAN_TLS_OK
    })
}

#[no_mangle]
pub extern "C" fn arahkan_tls_conn_write_tls(
    conn: *mut ArahkanTlsConn,
    out_ptr: *mut u8,
    out_cap: usize,
    out_written: *mut usize,
) -> i32 {
    guard_i32(|| {
        clear_last_error();
        if conn.is_null() {
            set_last_error("null TLS connection");
            return ARAHKAN_TLS_ERR_INVALID_ARG;
        }
        let Some(output) = (unsafe { opt_slice_mut(out_ptr, out_cap) }) else {
            set_last_error("null output buffer");
            return ARAHKAN_TLS_ERR_INVALID_ARG;
        };
        let conn_ref = unsafe { &mut *conn };
        if !conn_ref.kind.wants_write() {
            unsafe {
                write_out_size(out_written, 0);
            }
            return ARAHKAN_TLS_OK;
        }
        let mut cursor = Cursor::new(output);
        match conn_ref.kind.write_tls(&mut cursor) {
            Ok(n) => {
                unsafe {
                    write_out_size(out_written, n);
                }
                ARAHKAN_TLS_OK
            }
            Err(e) => {
                set_last_error(format!("write_tls failed: {e}"));
                ARAHKAN_TLS_ERR_IO
            }
        }
    })
}

#[no_mangle]
pub extern "C" fn arahkan_tls_conn_wants_write(conn: *const ArahkanTlsConn) -> i32 {
    guard_i32(|| {
        if conn.is_null() {
            return 0;
        }
        let conn_ref = unsafe { &*conn };
        if conn_ref.kind.wants_write() { 1 } else { 0 }
    })
}

#[no_mangle]
pub extern "C" fn arahkan_tls_conn_is_handshaking(conn: *const ArahkanTlsConn) -> i32 {
    guard_i32(|| {
        if conn.is_null() {
            return 0;
        }
        let conn_ref = unsafe { &*conn };
        if conn_ref.kind.is_handshaking() { 1 } else { 0 }
    })
}

#[no_mangle]
pub extern "C" fn arahkan_tls_conn_read_plain(
    conn: *mut ArahkanTlsConn,
    out_ptr: *mut u8,
    out_cap: usize,
    out_read: *mut usize,
) -> i32 {
    guard_i32(|| {
        clear_last_error();
        if conn.is_null() {
            set_last_error("null TLS connection");
            return ARAHKAN_TLS_ERR_INVALID_ARG;
        }
        let Some(output) = (unsafe { opt_slice_mut(out_ptr, out_cap) }) else {
            set_last_error("null output buffer");
            return ARAHKAN_TLS_ERR_INVALID_ARG;
        };
        let conn_ref = unsafe { &mut *conn };
        unsafe {
            write_out_size(out_read, 0);
        }
        if output.is_empty() {
            return ARAHKAN_TLS_OK;
        }
        match conn_ref.kind.read_plain(output) {
            Ok(0) => ARAHKAN_TLS_CLEAN_EOF,
            Ok(n) => {
                unsafe {
                    write_out_size(out_read, n);
                }
                ARAHKAN_TLS_OK
            }
            Err(e) if e.kind() == ErrorKind::WouldBlock => ARAHKAN_TLS_WOULD_BLOCK,
            Err(e) if e.kind() == ErrorKind::UnexpectedEof => {
                set_last_error(format!("unexpected TLS EOF: {e}"));
                ARAHKAN_TLS_ERR_CLOSED
            }
            Err(e) => {
                set_last_error(format!("read_plain failed: {e}"));
                ARAHKAN_TLS_ERR_IO
            }
        }
    })
}

#[no_mangle]
pub extern "C" fn arahkan_tls_conn_write_plain(
    conn: *mut ArahkanTlsConn,
    in_ptr: *const u8,
    in_len: usize,
    out_written: *mut usize,
) -> i32 {
    guard_i32(|| {
        clear_last_error();
        if conn.is_null() {
            set_last_error("null TLS connection");
            return ARAHKAN_TLS_ERR_INVALID_ARG;
        }
        let Some(input) = (unsafe { opt_slice(in_ptr, in_len) }) else {
            set_last_error("null input buffer");
            return ARAHKAN_TLS_ERR_INVALID_ARG;
        };
        let conn_ref = unsafe { &mut *conn };
        match conn_ref.kind.write_plain(input) {
            Ok(n) => {
                unsafe {
                    write_out_size(out_written, n);
                }
                ARAHKAN_TLS_OK
            }
            Err(e) => {
                set_last_error(format!("write_plain failed: {e}"));
                ARAHKAN_TLS_ERR_IO
            }
        }
    })
}

#[no_mangle]
pub extern "C" fn arahkan_tls_conn_send_close_notify(conn: *mut ArahkanTlsConn) -> i32 {
    guard_i32(|| {
        clear_last_error();
        if conn.is_null() {
            set_last_error("null TLS connection");
            return ARAHKAN_TLS_ERR_INVALID_ARG;
        }
        let conn_ref = unsafe { &mut *conn };
        conn_ref.kind.send_close_notify();
        ARAHKAN_TLS_OK
    })
}

#[no_mangle]
pub extern "C" fn arahkan_tls_conn_alpn(
    conn: *const ArahkanTlsConn,
    out_ptr: *mut u8,
    out_cap: usize,
    out_len: *mut usize,
) -> i32 {
    guard_i32(|| {
        clear_last_error();
        if conn.is_null() {
            set_last_error("null TLS connection");
            return ARAHKAN_TLS_ERR_INVALID_ARG;
        }
        let conn_ref = unsafe { &*conn };
        let proto = conn_ref.kind.alpn_protocol().unwrap_or(&[]);
        unsafe {
            write_out_size(out_len, proto.len());
            if out_cap < proto.len() {
                if out_cap > 0 {
                    set_last_error("ALPN output buffer too small");
                    return ARAHKAN_TLS_ERR_BUFFER_TOO_SMALL;
                }
                return ARAHKAN_TLS_OK;
            }
            if !proto.is_empty() {
                let Some(output) = opt_slice_mut(out_ptr, out_cap) else {
                    set_last_error("null output buffer");
                    return ARAHKAN_TLS_ERR_INVALID_ARG;
                };
                output[..proto.len()].copy_from_slice(proto);
            }
        }
        ARAHKAN_TLS_OK
    })
}

#[no_mangle]
pub extern "C" fn arahkan_aead_seal(
    key_ptr: *const u8,
    key_len: usize,
    nonce_ptr: *const u8,
    nonce_len: usize,
    aad_ptr: *const u8,
    aad_len: usize,
    pt_ptr: *const u8,
    pt_len: usize,
    out_ptr: *mut u8,
    out_cap: usize,
    out_len: *mut usize,
) -> i32 {
    guard_i32(|| {
        clear_last_error();
        let (Some(key_bytes), Some(nonce_bytes), Some(aad_bytes), Some(pt_bytes)) = (
            unsafe { opt_slice(key_ptr, key_len) },
            unsafe { opt_slice(nonce_ptr, nonce_len) },
            unsafe { opt_slice(aad_ptr, aad_len) },
            unsafe { opt_slice(pt_ptr, pt_len) },
        ) else {
            set_last_error("null pointer in arahkan_aead_seal");
            return ARAHKAN_TLS_ERR_INVALID_ARG;
        };
        if key_bytes.len() != AES256_KEY_LEN || nonce_bytes.len() != NONCE_LEN {
            set_last_error("invalid AES-256-GCM key or nonce length");
            return ARAHKAN_TLS_ERR_INVALID_ARG;
        }
        let Some(needed) = pt_bytes.len().checked_add(AES256_GCM_TAG_LEN) else {
            set_last_error("plaintext length overflow");
            return ARAHKAN_TLS_ERR_INVALID_ARG;
        };
        if out_cap < needed {
            unsafe {
                write_out_size(out_len, needed);
            }
            set_last_error("AEAD seal output buffer too small");
            return ARAHKAN_TLS_ERR_BUFFER_TOO_SMALL;
        }
        let Some(out) = (unsafe { opt_slice_mut(out_ptr, needed) }) else {
            set_last_error("null output buffer in arahkan_aead_seal");
            return ARAHKAN_TLS_ERR_INVALID_ARG;
        };
        let unbound = match UnboundKey::new(&AES_256_GCM, key_bytes) {
            Ok(k) => k,
            Err(_) => {
                set_last_error("failed to initialize AES-256-GCM key");
                return ARAHKAN_TLS_ERR_CRYPTO;
            }
        };
        let key = LessSafeKey::new(unbound);
        let nonce = match Nonce::try_assume_unique_for_key(nonce_bytes) {
            Ok(n) => n,
            Err(_) => {
                set_last_error("invalid AES-256-GCM nonce");
                return ARAHKAN_TLS_ERR_INVALID_ARG;
            }
        };
        out[..pt_bytes.len()].copy_from_slice(pt_bytes);
        let tag = match key.seal_in_place_separate_tag(nonce, Aad::from(aad_bytes), &mut out[..pt_bytes.len()]) {
            Ok(t) => t,
            Err(_) => {
                set_last_error("AES-256-GCM seal failed");
                return ARAHKAN_TLS_ERR_CRYPTO;
            }
        };
        out[pt_bytes.len()..needed].copy_from_slice(tag.as_ref());
        unsafe {
            write_out_size(out_len, needed);
        }
        ARAHKAN_TLS_OK
    })
}

#[no_mangle]
pub extern "C" fn arahkan_aead_open(
    key_ptr: *const u8,
    key_len: usize,
    nonce_ptr: *const u8,
    nonce_len: usize,
    aad_ptr: *const u8,
    aad_len: usize,
    ct_ptr: *const u8,
    ct_len: usize,
    out_ptr: *mut u8,
    out_cap: usize,
    out_len: *mut usize,
) -> i32 {
    guard_i32(|| {
        clear_last_error();
        let (Some(key_bytes), Some(nonce_bytes), Some(aad_bytes), Some(ct_bytes)) = (
            unsafe { opt_slice(key_ptr, key_len) },
            unsafe { opt_slice(nonce_ptr, nonce_len) },
            unsafe { opt_slice(aad_ptr, aad_len) },
            unsafe { opt_slice(ct_ptr, ct_len) },
        ) else {
            set_last_error("null pointer in arahkan_aead_open");
            return ARAHKAN_TLS_ERR_INVALID_ARG;
        };
        if key_bytes.len() != AES256_KEY_LEN || nonce_bytes.len() != NONCE_LEN || ct_bytes.len() < AES256_GCM_TAG_LEN {
            set_last_error("invalid AES-256-GCM open arguments");
            return ARAHKAN_TLS_ERR_INVALID_ARG;
        }
        let pt_len = ct_bytes.len() - AES256_GCM_TAG_LEN;
        if out_cap < pt_len {
            unsafe {
                write_out_size(out_len, pt_len);
            }
            set_last_error("AEAD open output buffer too small");
            return ARAHKAN_TLS_ERR_BUFFER_TOO_SMALL;
        }
        let Some(out) = (unsafe { opt_slice_mut(out_ptr, pt_len) }) else {
            set_last_error("null output buffer in arahkan_aead_open");
            return ARAHKAN_TLS_ERR_INVALID_ARG;
        };
        let unbound = match UnboundKey::new(&AES_256_GCM, key_bytes) {
            Ok(k) => k,
            Err(_) => {
                set_last_error("failed to initialize AES-256-GCM key");
                return ARAHKAN_TLS_ERR_CRYPTO;
            }
        };
        let key = LessSafeKey::new(unbound);
        let nonce = match Nonce::try_assume_unique_for_key(nonce_bytes) {
            Ok(n) => n,
            Err(_) => {
                set_last_error("invalid AES-256-GCM nonce");
                return ARAHKAN_TLS_ERR_INVALID_ARG;
            }
        };
        let mut scratch = ct_bytes.to_vec();
        let res = key.open_in_place(nonce, Aad::from(aad_bytes), &mut scratch);
        match res {
            Ok(pt) => {
                out[..pt.len()].copy_from_slice(pt);
                for b in &mut scratch {
                    unsafe { ptr::write_volatile(b, 0) };
                }
                unsafe {
                    write_out_size(out_len, pt_len);
                }
                ARAHKAN_TLS_OK
            }
            Err(_) => {
                for b in &mut scratch {
                    unsafe { ptr::write_volatile(b, 0) };
                }
                set_last_error("AES-256-GCM authentication failed");
                ARAHKAN_TLS_ERR_CRYPTO
            }
        }
    })
}

#[no_mangle]
pub extern "C" fn arahkan_hkdf_sha256(
    ikm_ptr: *const u8,
    ikm_len: usize,
    salt_ptr: *const u8,
    salt_len: usize,
    info_ptr: *const u8,
    info_len: usize,
    out_ptr: *mut u8,
    out_len: usize,
) -> i32 {
    guard_i32(|| {
        clear_last_error();
        let (Some(ikm), Some(salt_bytes), Some(info), Some(out)) = (
            unsafe { opt_slice(ikm_ptr, ikm_len) },
            unsafe { opt_slice(salt_ptr, salt_len) },
            unsafe { opt_slice(info_ptr, info_len) },
            unsafe { opt_slice_mut(out_ptr, out_len) },
        ) else {
            set_last_error("null pointer in arahkan_hkdf_sha256");
            return ARAHKAN_TLS_ERR_INVALID_ARG;
        };
        if out_len == 0 || out_len > 255 * 32 {
            set_last_error("invalid HKDF-SHA256 output length");
            return ARAHKAN_TLS_ERR_INVALID_ARG;
        }
        let salt = Salt::new(HKDF_SHA256, salt_bytes);
        let prk = salt.extract(ikm);
        let info_slices = [info];
        let okm = match prk.expand(&info_slices, ExactLen(out_len)) {
            Ok(o) => o,
            Err(_) => {
                set_last_error("HKDF-SHA256 expand failed");
                return ARAHKAN_TLS_ERR_CRYPTO;
            }
        };
        if okm.fill(out).is_err() {
            set_last_error("HKDF-SHA256 fill failed");
            return ARAHKAN_TLS_ERR_CRYPTO;
        }
        ARAHKAN_TLS_OK
    })
}

#[no_mangle]
pub extern "C" fn arahkan_tls_sha256(
    input_ptr: *const u8,
    input_len: usize,
    out_ptr: *mut u8,
    out_len: usize,
) -> i32 {
    guard_i32(|| {
        clear_last_error();
        let Some(input) = (unsafe { opt_slice(input_ptr, input_len) }) else {
            set_last_error("null input buffer in arahkan_tls_sha256");
            return ARAHKAN_TLS_ERR_INVALID_ARG;
        };
        let hash = digest(&SHA256, input);
        let Some(out) = (unsafe { opt_slice_mut(out_ptr, out_len) }) else {
            set_last_error("null output buffer in arahkan_tls_sha256");
            return ARAHKAN_TLS_ERR_INVALID_ARG;
        };
        if out.len() != hash.as_ref().len() {
            set_last_error("invalid SHA-256 output length");
            return ARAHKAN_TLS_ERR_INVALID_ARG;
        }
        out.copy_from_slice(hash.as_ref());
        ARAHKAN_TLS_OK
    })
}

#[no_mangle]
pub extern "C" fn arahkan_random_bytes(out_ptr: *mut u8, out_len: usize) -> i32 {
    guard_i32(|| {
        clear_last_error();
        let Some(out) = (unsafe { opt_slice_mut(out_ptr, out_len) }) else {
            set_last_error("null output buffer in arahkan_random_bytes");
            return ARAHKAN_TLS_ERR_INVALID_ARG;
        };
        if out.is_empty() {
            return ARAHKAN_TLS_OK;
        }
        let rng = SystemRandom::new();
        if rng.fill(out).is_err() {
            set_last_error("CSPRNG fill failed");
            return ARAHKAN_TLS_ERR_CRYPTO;
        }
        ARAHKAN_TLS_OK
    })
}

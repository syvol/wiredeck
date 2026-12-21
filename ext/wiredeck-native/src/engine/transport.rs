//! Custom timed TCP / Proxy (HTTP CONNECT & SOCKS5 with optional Basic/Password auth,
//! system env proxy & bypass list) / TLS (`rustls` with custom CA roots & mTLS client certs).
//! Measures DNS, TCP, and TLS durations in microseconds and supports per-environment
//! and global SSL verification policies.

use std::{
    pin::Pin,
    sync::{Arc, OnceLock},
    task::{Context, Poll},
    time::{Duration, Instant},
};

use base64::{Engine as _, engine::general_purpose::STANDARD as BASE64};
use percent_encoding::percent_decode_str;
use rustls::{
    ClientConfig, DigitallySignedStruct, RootCertStore, SignatureScheme,
    client::danger::{HandshakeSignatureValid, ServerCertVerified, ServerCertVerifier},
    pki_types::{CertificateDer, PrivateKeyDer, ServerName, UnixTime, pem::PemObject},
};
use tokio::{
    io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt, ReadBuf},
    net::TcpStream,
};
use tokio_rustls::{TlsConnector, client::TlsStream};
use url::Url;

use crate::{
    model::{
        ClientCertificateEntry, EnvNetworkConfig, GlobalProxyConfig, GlobalSettings,
        TimingWaterfall,
    },
    storage,
};

static RUSTLS_INIT: OnceLock<()> = OnceLock::new();

/// Ensures the `ring` crypto provider is installed for `rustls`.
#[allow(deprecated)]
pub fn ensure_rustls_provider() {
    RUSTLS_INIT.get_or_init(|| {
        let _ = rustls::crypto::ring::default_provider().install_default();
    });
}

/// Validates X.509 PEM certificate text (and optional private key PEM) using `rustls-pki-types`.
/// Returns the number of certificates parsed from `cert_pem`.
pub fn validate_pem_bundle(cert_pem: &str, key_pem: Option<&str>) -> Result<u32, String> {
    let trimmed = cert_pem.trim();
    if trimmed.is_empty() {
        return Err("Certificate PEM content is empty".to_owned());
    }
    let mut count: u32 = 0;
    for item in CertificateDer::pem_slice_iter(trimmed.as_bytes()) {
        item.map_err(|e| format!("Invalid X.509 certificate PEM: {e}"))?;
        count += 1;
    }
    if count == 0 {
        return Err("No valid X.509 CERTIFICATE block found in PEM".to_owned());
    }
    if let Some(key_raw) = key_pem.map(str::trim).filter(|s| !s.is_empty()) {
        PrivateKeyDer::from_pem_slice(key_raw.as_bytes())
            .map_err(|e| format!("Invalid private key PEM: {e}"))?;
    }
    Ok(count)
}

/// Resolves effective network settings by combining per-environment overrides with global settings.
pub fn resolve_effective_network(
    env_net: Option<&EnvNetworkConfig>,
    settings: &GlobalSettings,
    fallback_timeout_ms: u32,
) -> EnvNetworkConfig {
    let proxy = env_net
        .map(|n| n.proxy.trim())
        .filter(|p| {
            !p.is_empty()
                && !p.eq_ignore_ascii_case("global")
                && !p.eq_ignore_ascii_case("inherit")
        })
        .map(str::to_owned)
        .unwrap_or_else(|| "global".to_owned());

    let insecure_tls = !settings.request.verify_ssl
        || env_net.map(|n| n.insecure_tls).unwrap_or(false);

    let timeout_ms = match env_net.map(|n| n.timeout_ms).unwrap_or(0) {
        ms if ms > 0 => ms,
        _ if settings.request.timeout_ms > 0 => settings.request.timeout_ms,
        _ => fallback_timeout_ms,
    };

    EnvNetworkConfig {
        proxy,
        insecure_tls,
        timeout_ms,
    }
}

/// Checks whether `host` matches any comma/semicolon-separated bypass or host pattern
/// (`*`, `*.example.com`, `.example.com`, or exact host match).
pub fn host_matches_pattern_list(host: &str, patterns: &str) -> bool {
    let h = host.trim().trim_matches(['[', ']']).to_ascii_lowercase();
    if h.is_empty() {
        return false;
    }
    for raw in patterns.split([',', ';', '\n']) {
        let mut pat = raw.trim().to_ascii_lowercase();
        if pat.is_empty() {
            continue;
        }
        if pat == "*" {
            return true;
        }
        // Strip optional trailing :port on non-IPv6 patterns
        if !pat.starts_with('[') && pat.matches(':').count() == 1 {
            if let Some((host_part, _)) = pat.split_once(':') {
                pat = host_part.to_owned();
            }
        }
        let pat = pat.trim_matches(['[', ']']);
        if let Some(suffix) = pat.strip_prefix("*.") {
            if h == suffix || h.ends_with(&format!(".{suffix}")) {
                return true;
            }
        } else if let Some(suffix) = pat.strip_prefix('.') {
            if h == suffix || h.ends_with(&format!(".{suffix}")) {
                return true;
            }
        } else if h == pat {
            return true;
        }
    }
    false
}

/// Unified stream wrapper supporting plain TCP and rustls TLS streams.
pub enum MaybeTlsStream {
    Plain(TcpStream),
    Tls(Box<TlsStream<TcpStream>>),
}

impl AsyncRead for MaybeTlsStream {
    fn poll_read(
        mut self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        buf: &mut ReadBuf<'_>,
    ) -> Poll<std::io::Result<()>> {
        match &mut *self {
            Self::Plain(s) => Pin::new(s).poll_read(cx, buf),
            Self::Tls(s) => Pin::new(s.as_mut()).poll_read(cx, buf),
        }
    }
}

impl AsyncWrite for MaybeTlsStream {
    fn poll_write(
        mut self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        buf: &[u8],
    ) -> Poll<std::io::Result<usize>> {
        match &mut *self {
            Self::Plain(s) => Pin::new(s).poll_write(cx, buf),
            Self::Tls(s) => Pin::new(s.as_mut()).poll_write(cx, buf),
        }
    }

    fn poll_flush(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<std::io::Result<()>> {
        match &mut *self {
            Self::Plain(s) => Pin::new(s).poll_flush(cx),
            Self::Tls(s) => Pin::new(s.as_mut()).poll_flush(cx),
        }
    }

    fn poll_shutdown(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<std::io::Result<()>> {
        match &mut *self {
            Self::Plain(s) => Pin::new(s).poll_shutdown(cx),
            Self::Tls(s) => Pin::new(s.as_mut()).poll_shutdown(cx),
        }
    }
}

/// Output of `connect_timed`.
pub struct ConnectedStream {
    pub stream: MaybeTlsStream,
    pub remote_addr: String,
    pub tls_summary: String,
    pub alpn_h2: bool,
    pub timing: TimingWaterfall,
}

/// Custom certificate verifier that skips chain validation when `insecure_tls` is enabled.
#[derive(Debug)]
struct InsecureServerCertVerifier;

impl ServerCertVerifier for InsecureServerCertVerifier {
    fn verify_server_cert(
        &self,
        _end_entity: &CertificateDer<'_>,
        _intermediates: &[CertificateDer<'_>],
        _server_name: &ServerName<'_>,
        _ocsp_response: &[u8],
        _now: UnixTime,
    ) -> Result<ServerCertVerified, rustls::Error> {
        Ok(ServerCertVerified::assertion())
    }

    fn verify_tls12_signature(
        &self,
        _message: &[u8],
        _cert: &CertificateDer<'_>,
        _dss: &DigitallySignedStruct,
    ) -> Result<HandshakeSignatureValid, rustls::Error> {
        Ok(HandshakeSignatureValid::assertion())
    }

    fn verify_tls13_signature(
        &self,
        _message: &[u8],
        _cert: &CertificateDer<'_>,
        _dss: &DigitallySignedStruct,
    ) -> Result<HandshakeSignatureValid, rustls::Error> {
        Ok(HandshakeSignatureValid::assertion())
    }

    fn supported_verify_schemes(&self) -> Vec<SignatureScheme> {
        vec![
            SignatureScheme::RSA_PKCS1_SHA256,
            SignatureScheme::RSA_PKCS1_SHA384,
            SignatureScheme::RSA_PKCS1_SHA512,
            SignatureScheme::ECDSA_NISTP256_SHA256,
            SignatureScheme::ECDSA_NISTP384_SHA384,
            SignatureScheme::ECDSA_NISTP521_SHA512,
            SignatureScheme::RSA_PSS_SHA256,
            SignatureScheme::RSA_PSS_SHA384,
            SignatureScheme::RSA_PSS_SHA512,
            SignatureScheme::ED25519,
        ]
    }
}

enum ProxyTarget {
    Direct,
    Http {
        url: Url,
        auth: Option<(String, String)>,
    },
    Socks5 {
        url: Url,
        auth: Option<(String, String)>,
    },
}

fn extract_url_auth(parsed: &Url) -> Option<(String, String)> {
    let raw_user = parsed.username();
    if raw_user.is_empty() {
        return None;
    }
    let user = percent_decode_str(raw_user).decode_utf8_lossy().into_owned();
    let pass = parsed
        .password()
        .map(|p| percent_decode_str(p).decode_utf8_lossy().into_owned())
        .unwrap_or_default();
    Some((user, pass))
}

fn parse_proxy_url(
    raw: &str,
    default_scheme: Option<&str>,
    override_auth: Option<(String, String)>,
) -> Result<ProxyTarget, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Ok(ProxyTarget::Direct);
    }
    let full = if trimmed.contains("://") {
        trimmed.to_owned()
    } else if let Some(scheme) = default_scheme {
        format!("{scheme}://{trimmed}")
    } else {
        format!("http://{trimmed}")
    };
    let parsed = Url::parse(&full).map_err(|e| format!("Invalid proxy URL `{trimmed}`: {e}"))?;
    let auth = override_auth.or_else(|| extract_url_auth(&parsed));
    match parsed.scheme().to_ascii_lowercase().as_str() {
        "socks5" | "socks5h" => Ok(ProxyTarget::Socks5 { url: parsed, auth }),
        "http" | "https" => Ok(ProxyTarget::Http { url: parsed, auth }),
        other => Err(format!("Unsupported proxy scheme `{other}`")),
    }
}

fn resolve_system_proxy(host: &str, use_tls: bool, global_bypass: &str) -> Result<ProxyTarget, String> {
    if host_matches_pattern_list(host, global_bypass) {
        return Ok(ProxyTarget::Direct);
    }
    let env_no_proxy = std::env::var("NO_PROXY")
        .or_else(|_| std::env::var("no_proxy"))
        .unwrap_or_default();
    if host_matches_pattern_list(host, &env_no_proxy) {
        return Ok(ProxyTarget::Direct);
    }

    let candidates: &[&str] = if use_tls {
        &["HTTPS_PROXY", "https_proxy", "ALL_PROXY", "all_proxy"]
    } else {
        &["HTTP_PROXY", "http_proxy", "ALL_PROXY", "all_proxy"]
    };
    for key in candidates {
        if let Ok(val) = std::env::var(key) {
            if !val.trim().is_empty() {
                return parse_proxy_url(&val, Some("http"), None);
            }
        }
    }
    Ok(ProxyTarget::Direct)
}

fn resolve_proxy_target(
    host: &str,
    use_tls: bool,
    env_proxy: &str,
    global: &GlobalProxyConfig,
) -> Result<ProxyTarget, String> {
    let trimmed = env_proxy.trim();
    let lower = trimmed.to_ascii_lowercase();
    if lower == "direct" {
        return Ok(ProxyTarget::Direct);
    }
    if lower == "system" {
        return resolve_system_proxy(host, use_tls, &global.bypass);
    }
    if trimmed.is_empty() || lower == "global" || lower == "inherit" {
        return match global.mode.trim().to_ascii_lowercase().as_str() {
            "" | "direct" => Ok(ProxyTarget::Direct),
            "system" => resolve_system_proxy(host, use_tls, &global.bypass),
            "http" => {
                if host_matches_pattern_list(host, &global.bypass) {
                    return Ok(ProxyTarget::Direct);
                }
                let auth = if global.auth_enabled && !global.username.is_empty() {
                    Some((global.username.clone(), global.password.clone()))
                } else {
                    None
                };
                parse_proxy_url(&global.url, Some("http"), auth)
            }
            "socks5" => {
                if host_matches_pattern_list(host, &global.bypass) {
                    return Ok(ProxyTarget::Direct);
                }
                let auth = if global.auth_enabled && !global.username.is_empty() {
                    Some((global.username.clone(), global.password.clone()))
                } else {
                    None
                };
                parse_proxy_url(&global.url, Some("socks5"), auth)
            }
            _ => Ok(ProxyTarget::Direct),
        };
    }

    // Explicit per-environment custom proxy URL (do not bypass with global bypass list).
    parse_proxy_url(trimmed, None, None)
}

fn find_matching_client_cert(
    host: &str,
    port: u16,
    entries: &[ClientCertificateEntry],
) -> Option<(Vec<CertificateDer<'static>>, PrivateKeyDer<'static>)> {
    for entry in entries {
        if !entry.enabled {
            continue;
        }
        if entry.port != 0 && entry.port != port as u32 {
            continue;
        }
        if !host_matches_pattern_list(host, &entry.host_pattern) {
            continue;
        }
        let certs: Vec<CertificateDer<'static>> =
            CertificateDer::pem_slice_iter(entry.cert_pem.as_bytes())
                .filter_map(Result::ok)
                .collect();
        if certs.is_empty() {
            continue;
        }
        if let Ok(key) = PrivateKeyDer::from_pem_slice(entry.key_pem.as_bytes()) {
            return Some((certs, key));
        }
    }
    None
}

/// Establishes a timed TCP + optional proxy + optional TLS connection using persisted global settings.
pub async fn connect_timed(
    host: &str,
    port: u16,
    use_tls: bool,
    alpn_protocols: Vec<Vec<u8>>,
    network: &EnvNetworkConfig,
) -> Result<ConnectedStream, String> {
    let settings = storage::load_global_settings();
    connect_timed_with_settings(host, port, use_tls, alpn_protocols, network, &settings).await
}

/// Establishes a timed TCP + optional proxy + optional TLS connection using explicit `GlobalSettings`.
pub async fn connect_timed_with_settings(
    host: &str,
    port: u16,
    use_tls: bool,
    alpn_protocols: Vec<Vec<u8>>,
    network: &EnvNetworkConfig,
    settings: &GlobalSettings,
) -> Result<ConnectedStream, String> {
    ensure_rustls_provider();

    let timeout_ms = if network.timeout_ms > 0 {
        network.timeout_ms as u64
    } else if settings.request.timeout_ms > 0 {
        settings.request.timeout_ms as u64
    } else {
        30_000
    };
    let timeout = Duration::from_millis(timeout_ms);

    let mut timing = TimingWaterfall::default();
    let proxy_target = resolve_proxy_target(host, use_tls, &network.proxy, &settings.proxy)?;

    let (tcp, remote_addr) =
        connect_tcp_with_proxy(host, port, proxy_target, timeout, &mut timing).await?;
    let _ = tcp.set_nodelay(true);

    if !use_tls {
        return Ok(ConnectedStream {
            stream: MaybeTlsStream::Plain(tcp),
            remote_addr,
            tls_summary: "Plaintext (No TLS)".to_owned(),
            alpn_h2: false,
            timing,
        });
    }

    let tls_start = Instant::now();
    let effective_insecure = network.insecure_tls || !settings.request.verify_ssl;
    let client_identity = find_matching_client_cert(host, port, &settings.certificates.client_certs);
    let has_mtls = client_identity.is_some();

    #[allow(deprecated)]
    let mut cfg = if effective_insecure {
        let builder = ClientConfig::builder()
            .dangerous()
            .with_custom_certificate_verifier(Arc::new(InsecureServerCertVerifier));
        match client_identity {
            Some((certs, key)) => builder
                .with_client_auth_cert(certs, key)
                .map_err(|e| format!("Invalid mTLS client certificate/key: {e}"))?,
            None => builder.with_no_client_auth(),
        }
    } else {
        let mut roots = RootCertStore {
            roots: webpki_roots::TLS_SERVER_ROOTS.to_vec(),
        };
        for ca in &settings.certificates.ca_certs {
            if !ca.enabled || ca.pem_content.trim().is_empty() {
                continue;
            }
            for cert in CertificateDer::pem_slice_iter(ca.pem_content.as_bytes()).flatten() {
                let _ = roots.add(cert);
            }
        }
        let builder = ClientConfig::builder().with_root_certificates(roots);
        match client_identity {
            Some((certs, key)) => builder
                .with_client_auth_cert(certs, key)
                .map_err(|e| format!("Invalid mTLS client certificate/key: {e}"))?,
            None => builder.with_no_client_auth(),
        }
    };
    cfg.alpn_protocols = alpn_protocols;

    let server_name = ServerName::try_from(host.to_owned())
        .map_err(|e| format!("Invalid TLS server name `{host}`: {e}"))?;
    let connector = TlsConnector::from(Arc::new(cfg));
    let tls_stream = tokio::time::timeout(timeout, connector.connect(server_name, tcp))
        .await
        .map_err(|_| format!("TLS handshake timed out after {timeout_ms}ms"))?
        .map_err(|e| format!("TLS handshake failed: {e}"))?;

    timing.tls_us = tls_start.elapsed().as_micros().max(1) as u64;

    let (_, conn) = tls_stream.get_ref();
    let alpn_h2 = conn
        .alpn_protocol()
        .is_some_and(|p| p == b"h2");
    let proto_label = conn
        .protocol_version()
        .map(|v| format!("{v:?}"))
        .unwrap_or_else(|| "TLS".to_owned());
    let cert_count = conn.peer_certificates().map(|c| c.len()).unwrap_or(0);
    let verify_mode = if effective_insecure {
        "insecure-skip-verify"
    } else {
        "verified"
    };
    let mtls_tag = if has_mtls { " · mTLS" } else { "" };
    let tls_summary = format!("{proto_label} · {cert_count} cert(s) · {verify_mode}{mtls_tag}");

    Ok(ConnectedStream {
        stream: MaybeTlsStream::Tls(Box::new(tls_stream)),
        remote_addr,
        tls_summary,
        alpn_h2,
        timing,
    })
}

async fn connect_tcp_with_proxy(
    host: &str,
    port: u16,
    proxy: ProxyTarget,
    timeout: Duration,
    timing: &mut TimingWaterfall,
) -> Result<(TcpStream, String), String> {
    match proxy {
        ProxyTarget::Socks5 { url: parsed, auth } => {
            let p_host = parsed.host_str().ok_or("Missing SOCKS5 host")?.to_owned();
            let p_port = parsed.port().unwrap_or(1080);

            let dns_start = Instant::now();
            let addrs: Vec<_> = tokio::net::lookup_host((p_host.as_str(), p_port))
                .await
                .map_err(|e| format!("Proxy DNS lookup failed: {e}"))?
                .collect();
            timing.dns_us = dns_start.elapsed().as_micros().max(1) as u64;
            let proxy_addr = *addrs.first().ok_or("No proxy addresses resolved")?;

            let tcp_start = Instant::now();
            let socks = match auth {
                Some((user, pass)) if !user.is_empty() => tokio::time::timeout(
                    timeout,
                    tokio_socks::tcp::Socks5Stream::connect_with_password(
                        proxy_addr,
                        (host, port),
                        &user,
                        &pass,
                    ),
                )
                .await
                .map_err(|_| "SOCKS5 connect timed out".to_owned())?
                .map_err(|e| format!("SOCKS5 connect failed: {e}"))?,
                _ => tokio::time::timeout(
                    timeout,
                    tokio_socks::tcp::Socks5Stream::connect(proxy_addr, (host, port)),
                )
                .await
                .map_err(|_| "SOCKS5 connect timed out".to_owned())?
                .map_err(|e| format!("SOCKS5 connect failed: {e}"))?,
            };
            timing.tcp_us = tcp_start.elapsed().as_micros().max(1) as u64;
            Ok((socks.into_inner(), format!("via socks5://{proxy_addr}")))
        }
        ProxyTarget::Http { url: parsed, auth } => {
            let p_host = parsed.host_str().ok_or("Missing HTTP proxy host")?.to_owned();
            let p_port = parsed.port().unwrap_or(8080);

            let dns_start = Instant::now();
            let addrs: Vec<_> = tokio::net::lookup_host((p_host.as_str(), p_port))
                .await
                .map_err(|e| format!("Proxy DNS lookup failed: {e}"))?
                .collect();
            timing.dns_us = dns_start.elapsed().as_micros().max(1) as u64;
            let proxy_addr = *addrs.first().ok_or("No proxy addresses resolved")?;

            let tcp_start = Instant::now();
            let mut stream = tokio::time::timeout(timeout, TcpStream::connect(proxy_addr))
                .await
                .map_err(|_| "HTTP proxy connect timed out".to_owned())?
                .map_err(|e| format!("HTTP proxy TCP failed: {e}"))?;
            let mut req = format!("CONNECT {host}:{port} HTTP/1.1\r\nHost: {host}:{port}\r\n");
            if let Some((user, pass)) = auth {
                if !user.is_empty() {
                    let encoded = BASE64.encode(format!("{user}:{pass}"));
                    req.push_str(&format!("Proxy-Authorization: Basic {encoded}\r\n"));
                }
            }
            req.push_str("\r\n");
            stream
                .write_all(req.as_bytes())
                .await
                .map_err(|e| format!("Proxy CONNECT write failed: {e}"))?;
            let mut buf = [0u8; 1024];
            let n = stream
                .read(&mut buf)
                .await
                .map_err(|e| format!("Proxy CONNECT read failed: {e}"))?;
            let head = String::from_utf8_lossy(&buf[..n]);
            if !head.contains("200") {
                return Err(format!(
                    "HTTP proxy rejected CONNECT: {}",
                    head.lines().next().unwrap_or("")
                ));
            }
            timing.tcp_us = tcp_start.elapsed().as_micros().max(1) as u64;
            Ok((stream, format!("via http://{proxy_addr}")))
        }
        ProxyTarget::Direct => {
            let dns_start = Instant::now();
            let addrs: Vec<_> =
                tokio::time::timeout(timeout, tokio::net::lookup_host((host, port)))
                    .await
                    .map_err(|_| format!("DNS lookup timed out for {host}:{port}"))?
                    .map_err(|e| format!("DNS lookup failed for {host}:{port}: {e}"))?
                    .collect();
            timing.dns_us = dns_start.elapsed().as_micros().max(1) as u64;

            let mut last_err = String::from("No IP addresses resolved");
            let tcp_start = Instant::now();
            for addr in addrs {
                match tokio::time::timeout(timeout, TcpStream::connect(addr)).await {
                    Ok(Ok(stream)) => {
                        timing.tcp_us = tcp_start.elapsed().as_micros().max(1) as u64;
                        return Ok((stream, addr.to_string()));
                    }
                    Ok(Err(e)) => last_err = e.to_string(),
                    Err(_) => last_err = "TCP connect timed out".to_owned(),
                }
            }
            Err(format!("TCP connect failed to {host}:{port}: {last_err}"))
        }
    }
}

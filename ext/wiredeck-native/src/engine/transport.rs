//! Custom timed TCP / Proxy (HTTP CONNECT & SOCKS5) / TLS (`rustls`) transport.
//! Measures DNS, TCP, and TLS durations in microseconds and supports per-environment
//! `insecure_tls` for local/staging self-signed certificates.

use std::{
    pin::Pin,
    sync::{Arc, OnceLock},
    task::{Context, Poll},
    time::{Duration, Instant},
};

use rustls::{
    ClientConfig, DigitallySignedStruct, RootCertStore, SignatureScheme,
    client::danger::{HandshakeSignatureValid, ServerCertVerified, ServerCertVerifier},
    pki_types::{CertificateDer, ServerName, UnixTime},
};
use tokio::{
    io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt, ReadBuf},
    net::TcpStream,
};
use tokio_rustls::{TlsConnector, client::TlsStream};
use url::Url;

use crate::model::{EnvNetworkConfig, TimingWaterfall};

static RUSTLS_INIT: OnceLock<()> = OnceLock::new();

/// Ensures the `ring` crypto provider is installed for `rustls`.
#[allow(deprecated)]
pub fn ensure_rustls_provider() {
    RUSTLS_INIT.get_or_init(|| {
        let _ = rustls::crypto::ring::default_provider().install_default();
    });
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

/// Custom certificate verifier that skips chain validation when an environment sets `insecure_tls: true`.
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

/// Establishes a timed TCP + optional proxy + optional TLS connection.
pub async fn connect_timed(
    host: &str,
    port: u16,
    use_tls: bool,
    alpn_protocols: Vec<Vec<u8>>,
    network: &EnvNetworkConfig,
) -> Result<ConnectedStream, String> {
    ensure_rustls_provider();

    let timeout_ms = if network.timeout_ms == 0 {
        30_000
    } else {
        network.timeout_ms as u64
    };
    let timeout = Duration::from_millis(timeout_ms);

    let mut timing = TimingWaterfall::default();

    let (tcp, remote_addr) = connect_tcp_with_proxy(host, port, &network.proxy, timeout, &mut timing).await?;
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
    #[allow(deprecated)]
    let mut cfg = if network.insecure_tls {
        ClientConfig::builder()
            .dangerous()
            .with_custom_certificate_verifier(Arc::new(InsecureServerCertVerifier))
            .with_no_client_auth()
    } else {
        let roots = RootCertStore {
            roots: webpki_roots::TLS_SERVER_ROOTS.to_vec(),
        };
        ClientConfig::builder()
            .with_root_certificates(roots)
            .with_no_client_auth()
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
    let verify_mode = if network.insecure_tls {
        "insecure-skip-verify"
    } else {
        "verified"
    };
    let tls_summary = format!("{proto_label} · {cert_count} cert(s) · {verify_mode}");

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
    proxy: &str,
    timeout: Duration,
    timing: &mut TimingWaterfall,
) -> Result<(TcpStream, String), String> {
    let proxy_trimmed = proxy.trim();
    if proxy_trimmed.starts_with("socks5://") {
        let parsed = Url::parse(proxy_trimmed).map_err(|e| format!("Invalid SOCKS5 proxy: {e}"))?;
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
        let socks = tokio::time::timeout(
            timeout,
            tokio_socks::tcp::Socks5Stream::connect(proxy_addr, (host, port)),
        )
        .await
        .map_err(|_| "SOCKS5 connect timed out".to_owned())?
        .map_err(|e| format!("SOCKS5 connect failed: {e}"))?;
        timing.tcp_us = tcp_start.elapsed().as_micros().max(1) as u64;
        return Ok((socks.into_inner(), format!("via socks5://{proxy_addr}")));
    }

    if proxy_trimmed.starts_with("http://") {
        let parsed = Url::parse(proxy_trimmed).map_err(|e| format!("Invalid HTTP proxy: {e}"))?;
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
        let req = format!("CONNECT {host}:{port} HTTP/1.1\r\nHost: {host}:{port}\r\n\r\n");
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
            return Err(format!("HTTP proxy rejected CONNECT: {}", head.lines().next().unwrap_or("")));
        }
        timing.tcp_us = tcp_start.elapsed().as_micros().max(1) as u64;
        return Ok((stream, format!("via http://{proxy_addr}")));
    }

    // Direct connection
    let dns_start = Instant::now();
    let addrs: Vec<_> = tokio::time::timeout(timeout, tokio::net::lookup_host((host, port)))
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

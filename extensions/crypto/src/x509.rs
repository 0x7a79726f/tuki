//! X.509 certificate parsing for `node:crypto`'s `X509Certificate`.

use std::net::IpAddr;
use std::str::FromStr;

use sha1::Sha1;
use sha2::{Digest as _, Sha256, Sha512};
use tuki_core::bytes::with_bytes;
use tuki_core::op;
use tuki_core::values::{Ctx, Error, NativeObject, Result, Uint8Array};
use x509_cert::Certificate;
use x509_cert::der::asn1::Any;
use x509_cert::der::{Decode, DecodePem, Encode, Tag, Tagged as _, pem};
use x509_cert::ext::pkix::name::GeneralName;
use x509_cert::ext::pkix::{
    AuthorityInfoAccessSyntax, BasicConstraints, ExtendedKeyUsage, SubjectAltName,
};

pub struct X509State {
    raw: Vec<u8>,
    subject: String,
    subject_cn: Option<String>,
    subject_emails: Vec<String>,
    issuer: String,
    issuer_der: Vec<u8>,
    subject_der: Vec<u8>,
    subject_alt_name: Option<String>,
    san_dns: Vec<String>,
    san_emails: Vec<String>,
    san_ips: Vec<Vec<u8>>,
    valid_from: String,
    valid_to: String,
    valid_from_ms: f64,
    valid_to_ms: f64,
    serial_number: String,
    signature_algorithm: String,
    signature_algorithm_oid: String,
    key_usage: Option<Vec<String>>,
    info_access: Option<Vec<String>>,
    ca: bool,
    spki_der: Vec<u8>,
    tbs_der: Vec<u8>,
    signature: Vec<u8>,
}

fn parse_error() -> Error {
    Error::message("no start line").with_code("ERR_OSSL_PEM_NO_START_LINE")
}

/// The DER-encoded SubjectPublicKeyInfo of a certificate's public key.
pub fn public_key_spki(data: &[u8]) -> Option<Vec<u8>> {
    let certificate = Certificate::from_der(data).ok()?;

    certificate
        .tbs_certificate()
        .subject_public_key_info()
        .to_der()
        .ok()
}

fn parse_certificate(data: &[u8]) -> Result<Certificate> {
    if data.starts_with(b"-----BEGIN") {
        Certificate::from_pem(data).map_err(|_| parse_error())
    } else if data.first().copied() == Some(0x30) {
        Certificate::from_der(data).map_err(|_| parse_error())
    } else {
        Err(parse_error())
    }
}

fn oid_name(oid: &str) -> &str {
    match oid {
        "2.5.4.3" => "CN",
        "2.5.4.4" => "SN",
        "2.5.4.5" => "serialNumber",
        "2.5.4.6" => "C",
        "2.5.4.7" => "L",
        "2.5.4.8" => "ST",
        "2.5.4.9" => "street",
        "2.5.4.10" => "O",
        "2.5.4.11" => "OU",
        "2.5.4.12" => "title",
        "2.5.4.42" => "GN",
        "1.2.840.113549.1.9.1" => "emailAddress",
        "0.9.2342.19200300.100.1.1" => "UID",
        "0.9.2342.19200300.100.1.25" => "DC",
        _ => "",
    }
}

fn value_string(value: &Any) -> String {
    let bytes = value.value();

    match value.tag() {
        Tag::BmpString => {
            let mut text = String::new();

            for chunk in bytes.as_chunks::<2>().0 {
                let code = u16::from_be_bytes(*chunk);

                if let Some(character) = char::from_u32(u32::from(code)) {
                    text.push(character);
                }
            }

            text
        }
        _ => String::from_utf8_lossy(bytes).into_owned(),
    }
}

fn name_string(name: &x509_cert::name::Name) -> (String, Option<String>, Vec<String>) {
    let mut parts = Vec::new();
    let mut common_name = None;
    let mut emails = Vec::new();

    for attribute in name.iter() {
        let oid = attribute.oid.to_string();
        let short = oid_name(&oid);
        let key = if short.is_empty() {
            oid.as_str()
        } else {
            short
        };
        let value = value_string(&attribute.value);

        if key == "CN" && common_name.is_none() {
            common_name = Some(value.clone());
        }

        if key == "emailAddress" {
            emails.push(value.clone());
        }

        parts.push(format!("{key}={value}"));
    }

    (parts.join("\n"), common_name, emails)
}

fn format_time(time: &x509_cert::time::Time) -> String {
    const MONTHS: [&str; 12] = [
        "Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
    ];
    let date = time.to_date_time();
    let month = MONTHS
        .get(date.month().saturating_sub(1) as usize)
        .copied()
        .unwrap_or("Jan");

    format!(
        "{month} {:>2} {:02}:{:02}:{:02} {} GMT",
        date.day(),
        date.hour(),
        date.minutes(),
        date.seconds(),
        date.year()
    )
}

fn signature_name(oid: &str) -> String {
    match oid {
        "1.2.840.10045.4.3.1" => "ecdsa-with-SHA224",
        "1.2.840.10045.4.3.2" => "ecdsa-with-SHA256",
        "1.2.840.10045.4.3.3" => "ecdsa-with-SHA384",
        "1.2.840.10045.4.3.4" => "ecdsa-with-SHA512",
        "1.2.840.113549.1.1.4" => "md5WithRSAEncryption",
        "1.2.840.113549.1.1.5" => "sha1WithRSAEncryption",
        "1.2.840.113549.1.1.10" => "rsassaPss",
        "1.2.840.113549.1.1.11" => "sha256WithRSAEncryption",
        "1.2.840.113549.1.1.12" => "sha384WithRSAEncryption",
        "1.2.840.113549.1.1.13" => "sha512WithRSAEncryption",
        "1.3.101.112" => "ED25519",
        "1.3.101.113" => "ED448",
        other => return other.to_owned(),
    }
    .to_owned()
}

fn general_name_ip(bytes: &[u8]) -> Option<IpAddr> {
    match bytes.len() {
        4 => Some(IpAddr::from([bytes[0], bytes[1], bytes[2], bytes[3]])),
        16 => {
            let mut octets = [0u8; 16];
            octets.copy_from_slice(bytes);
            Some(IpAddr::from(octets))
        }
        _ => None,
    }
}

fn ip_bytes(input: &str) -> Option<Vec<u8>> {
    let address = IpAddr::from_str(input).ok()?;

    Some(match address {
        IpAddr::V4(address) => address.octets().to_vec(),
        IpAddr::V6(address) => address.octets().to_vec(),
    })
}

fn serialize_ip(bytes: &[u8]) -> String {
    general_name_ip(bytes)
        .map(|address| address.to_string())
        .unwrap_or_else(|| "IP Address".to_owned())
}

fn parse_state(data: &[u8]) -> Result<X509State> {
    let certificate = parse_certificate(data)?;
    let raw = certificate.to_der().map_err(|_| parse_error())?;
    let tbs = certificate.tbs_certificate();
    let (subject, subject_cn, subject_emails) = name_string(tbs.subject());
    let (issuer, _, _) = name_string(tbs.issuer());
    let subject_der = tbs.subject().to_der().map_err(|_| parse_error())?;
    let issuer_der = tbs.issuer().to_der().map_err(|_| parse_error())?;
    let mut san_dns = Vec::new();
    let mut san_emails = Vec::new();
    let mut san_ips = Vec::new();
    let mut san_parts = Vec::new();

    if let Some(san) = tbs
        .get_extension::<SubjectAltName>()
        .ok()
        .flatten()
        .map(|(_, san)| san)
    {
        for name in &san.0 {
            match name {
                GeneralName::DnsName(name) => {
                    let text = name.as_str().to_owned();
                    san_parts.push(format!("DNS:{text}"));
                    san_dns.push(text);
                }
                GeneralName::Rfc822Name(name) => {
                    let text = name.as_str().to_owned();
                    san_parts.push(format!("email:{text}"));
                    san_emails.push(text);
                }
                GeneralName::IpAddress(address) => {
                    let bytes = address.as_bytes().to_vec();
                    san_parts.push(format!("IP Address:{}", serialize_ip(&bytes)));
                    san_ips.push(bytes);
                }
                GeneralName::UniformResourceIdentifier(uri) => {
                    san_parts.push(format!("URI:{}", uri.as_str()));
                }
                GeneralName::DirectoryName(name) => {
                    san_parts.push(format!(
                        "DirName:{}",
                        name_string(name).0.replace('\n', ", ")
                    ));
                }
                GeneralName::RegisteredId(oid) => {
                    san_parts.push(format!("Registered ID:{oid}"));
                }
                _ => {}
            }
        }
    }

    let subject_alt_name = if san_parts.is_empty() {
        None
    } else {
        Some(san_parts.join(", "))
    };

    let validity = tbs.validity();
    let valid_from = format_time(&validity.not_before);
    let valid_to = format_time(&validity.not_after);
    let valid_from_ms = validity.not_before.to_unix_duration().as_millis() as f64;
    let valid_to_ms = validity.not_after.to_unix_duration().as_millis() as f64;
    let serial_number = tbs
        .serial_number()
        .as_bytes()
        .iter()
        .map(|byte| format!("{byte:02X}"))
        .collect::<String>();
    let signature_algorithm_oid = certificate.signature_algorithm().oid.to_string();
    let signature_algorithm = signature_name(&signature_algorithm_oid);
    let key_usage = tbs
        .get_extension::<ExtendedKeyUsage>()
        .ok()
        .flatten()
        .map(|(_, usage)| usage.0.iter().map(ToString::to_string).collect());
    let info_access = tbs
        .get_extension::<AuthorityInfoAccessSyntax>()
        .ok()
        .flatten()
        .and_then(|(_, access)| {
            let mut pairs = Vec::new();

            for description in &access.0 {
                let method = match description.access_method.to_string().as_str() {
                    "1.3.6.1.5.5.7.48.1" => "OCSP - URI".to_owned(),
                    "1.3.6.1.5.5.7.48.2" => "CA Issuers - URI".to_owned(),
                    other => other.to_owned(),
                };
                let location = match &description.access_location {
                    GeneralName::UniformResourceIdentifier(uri) => uri.as_str().to_owned(),
                    other => format!("{other:?}"),
                };

                pairs.push(method);
                pairs.push(location);
            }

            (!pairs.is_empty()).then_some(pairs)
        });
    let ca = tbs
        .get_extension::<BasicConstraints>()
        .ok()
        .flatten()
        .is_some_and(|(_, constraints)| constraints.ca);
    let spki_der = tbs
        .subject_public_key_info()
        .to_der()
        .map_err(|_| parse_error())?;
    let tbs_der = tbs.to_der().map_err(|_| parse_error())?;
    let signature = certificate.signature().raw_bytes().to_vec();

    Ok(X509State {
        raw,
        subject,
        subject_cn,
        subject_emails,
        issuer,
        issuer_der,
        subject_der,
        subject_alt_name,
        san_dns,
        san_emails,
        san_ips,
        valid_from,
        valid_to,
        valid_from_ms,
        valid_to_ms,
        serial_number,
        signature_algorithm,
        signature_algorithm_oid,
        key_usage,
        info_access,
        ca,
        spki_der,
        tbs_der,
        signature,
    })
}

fn copy(array: &Uint8Array<'_>) -> Result<Vec<u8>> {
    // SAFETY: Callers pass private views of unshared memory, and copying runs Rust only.
    unsafe { with_bytes(array, <[u8]>::to_vec) }
}

fn bytes<'js>(ctx: Ctx<'js>, data: Vec<u8>) -> Result<Uint8Array<'js>> {
    Uint8Array::new(ctx, &data)
}

#[op]
pub fn x509_parse<'js>(
    ctx: Ctx<'js>,
    data: Uint8Array<'js>,
) -> Result<NativeObject<'js, X509State>> {
    let data = copy(&data)?;
    let state = parse_state(&data)?;

    NativeObject::new(ctx, state)
}

#[op]
pub fn x509_subject(state: NativeObject<'_, X509State>) -> Result<String> {
    Ok(state.borrow()?.subject.clone())
}

#[op]
pub fn x509_issuer(state: NativeObject<'_, X509State>) -> Result<String> {
    Ok(state.borrow()?.issuer.clone())
}

#[op]
pub fn x509_subject_alt_name(state: NativeObject<'_, X509State>) -> Result<Option<String>> {
    Ok(state.borrow()?.subject_alt_name.clone())
}

#[op]
pub fn x509_valid_from(state: NativeObject<'_, X509State>) -> Result<String> {
    Ok(state.borrow()?.valid_from.clone())
}

#[op]
pub fn x509_valid_to(state: NativeObject<'_, X509State>) -> Result<String> {
    Ok(state.borrow()?.valid_to.clone())
}

#[op]
pub fn x509_valid_from_ms(state: NativeObject<'_, X509State>) -> Result<f64> {
    Ok(state.borrow()?.valid_from_ms)
}

#[op]
pub fn x509_valid_to_ms(state: NativeObject<'_, X509State>) -> Result<f64> {
    Ok(state.borrow()?.valid_to_ms)
}

#[op]
pub fn x509_serial_number(state: NativeObject<'_, X509State>) -> Result<String> {
    Ok(state.borrow()?.serial_number.clone())
}

#[op]
pub fn x509_signature_algorithm(state: NativeObject<'_, X509State>) -> Result<String> {
    Ok(state.borrow()?.signature_algorithm.clone())
}

#[op]
pub fn x509_signature_algorithm_oid(state: NativeObject<'_, X509State>) -> Result<String> {
    Ok(state.borrow()?.signature_algorithm_oid.clone())
}

#[op]
pub fn x509_key_usage(state: NativeObject<'_, X509State>) -> Result<Option<Vec<String>>> {
    Ok(state.borrow()?.key_usage.clone())
}

#[op]
pub fn x509_info_access(state: NativeObject<'_, X509State>) -> Result<Option<Vec<String>>> {
    Ok(state.borrow()?.info_access.clone())
}

#[op]
pub fn x509_ca(state: NativeObject<'_, X509State>) -> Result<bool> {
    Ok(state.borrow()?.ca)
}

#[op]
pub fn x509_raw<'js>(
    ctx: Ctx<'js>,
    state: NativeObject<'js, X509State>,
) -> Result<Uint8Array<'js>> {
    let raw = state.borrow()?.raw.clone();

    bytes(ctx, raw)
}

#[op]
pub fn x509_spki<'js>(
    ctx: Ctx<'js>,
    state: NativeObject<'js, X509State>,
) -> Result<Uint8Array<'js>> {
    let spki = state.borrow()?.spki_der.clone();

    bytes(ctx, spki)
}

#[op]
pub fn x509_tbs<'js>(
    ctx: Ctx<'js>,
    state: NativeObject<'js, X509State>,
) -> Result<Uint8Array<'js>> {
    let tbs = state.borrow()?.tbs_der.clone();

    bytes(ctx, tbs)
}

#[op]
pub fn x509_signature<'js>(
    ctx: Ctx<'js>,
    state: NativeObject<'js, X509State>,
) -> Result<Uint8Array<'js>> {
    let signature = state.borrow()?.signature.clone();

    bytes(ctx, signature)
}

#[op]
pub fn x509_pem(state: NativeObject<'_, X509State>) -> Result<String> {
    let raw = &state.borrow()?.raw;

    pem::encode_string("CERTIFICATE", pem::LineEnding::LF, raw)
        .map_err(|_| Error::message("Failed to encode certificate"))
}

#[op]
pub fn x509_subject_cn(state: NativeObject<'_, X509State>) -> Result<Option<String>> {
    Ok(state.borrow()?.subject_cn.clone())
}

#[op]
pub fn x509_san_dns(state: NativeObject<'_, X509State>) -> Result<Vec<String>> {
    Ok(state.borrow()?.san_dns.clone())
}

#[op]
pub fn x509_san_emails(state: NativeObject<'_, X509State>) -> Result<Vec<String>> {
    Ok(state.borrow()?.san_emails.clone())
}

#[op]
pub fn x509_subject_emails(state: NativeObject<'_, X509State>) -> Result<Vec<String>> {
    Ok(state.borrow()?.subject_emails.clone())
}

#[op]
pub fn x509_fingerprint(state: NativeObject<'_, X509State>, algorithm: String) -> Result<String> {
    let raw = &state.borrow()?.raw;
    let hash = match algorithm.to_ascii_lowercase().as_str() {
        "sha1" => Sha1::digest(raw).to_vec(),
        "sha256" => Sha256::digest(raw).to_vec(),
        "sha512" => Sha512::digest(raw).to_vec(),
        _ => return Err(Error::message("Unsupported digest")),
    };

    Ok(hash
        .iter()
        .map(|byte| format!("{byte:02X}"))
        .collect::<Vec<_>>()
        .join(":"))
}

#[op]
pub fn x509_check_ip(state: NativeObject<'_, X509State>, ip: String) -> Result<Option<String>> {
    let Some(address) = ip_bytes(&ip) else {
        return Ok(None);
    };
    let state = state.borrow()?;

    if state.san_ips.iter().any(|candidate| candidate == &address) {
        return Ok(Some(ip));
    }

    Ok(None)
}

#[op]
pub fn x509_check_issued(
    state: NativeObject<'_, X509State>,
    other: NativeObject<'_, X509State>,
) -> Result<bool> {
    let state = state.borrow()?;
    let other = other.borrow()?;

    Ok(state.issuer_der == other.subject_der)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_fixture_certificates() {
        let data = include_str!("../../../crates/tuki-runtime/tests/tls-fixtures/server.pem");
        let pem = data.split("-----BEGIN CERTIFICATE-----").nth(1).unwrap();
        let pem = format!("-----BEGIN CERTIFICATE-----{pem}");
        let state = parse_state(pem.as_bytes()).unwrap();

        assert_eq!(state.subject, "CN=localhost");
        assert_eq!(state.issuer, "CN=Tuki TLS Test CA");
        assert_eq!(state.serial_number, "02");
        assert_eq!(
            state.subject_alt_name.as_deref(),
            Some("DNS:localhost, IP Address:127.0.0.1")
        );
        assert_eq!(state.signature_algorithm, "ecdsa-with-SHA256");
        assert!(!state.ca);
    }
}

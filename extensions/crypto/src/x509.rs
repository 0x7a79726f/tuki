//! X.509 certificate parsing for `node:crypto`'s `X509Certificate`.

use std::net::IpAddr;
use std::str::FromStr;

use rsa::pkcs1::RsaPssParamsOwned;
use rsa::traits::PublicKeyParts;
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
    AuthorityInfoAccessSyntax, AuthorityKeyIdentifier, BasicConstraints, ExtendedKeyUsage,
    KeyUsage, SubjectAltName, SubjectKeyIdentifier,
};

use crate::asymmetric::{Curve, Key};

type CanonicalName = Vec<Vec<(String, Vec<u8>)>>;

pub struct X509State {
    raw: Vec<u8>,
    subject: String,
    subject_cns: Vec<String>,
    subject_emails: Vec<String>,
    subject_entries: Vec<String>,
    issuer: String,
    issuer_entries: Vec<String>,
    subject_canon: CanonicalName,
    issuer_canon: CanonicalName,
    subject_alt_name: Option<String>,
    san_dns: Vec<String>,
    san_emails: Vec<String>,
    san_ips: Vec<Vec<u8>>,
    valid_from: String,
    valid_to: String,
    valid_from_ms: f64,
    valid_to_ms: f64,
    serial_number: String,
    serial_bytes: Vec<u8>,
    signature_algorithm: String,
    signature_algorithm_oid: String,
    key_usage: Option<Vec<String>>,
    key_cert_sign_allowed: bool,
    extensions_valid: bool,
    san_format_failed: bool,
    subject_key_id: Option<Vec<u8>>,
    authority_key_id: Option<Vec<u8>>,
    authority_serial: Option<Vec<u8>>,
    authority_issuer_name: Option<CanonicalName>,
    info_access: Option<String>,
    ca: bool,
    spki_der: Vec<u8>,
    tbs_der: Vec<u8>,
    signature: Vec<u8>,
    public_key_kind: String,
    modulus: Option<String>,
    exponent: Option<String>,
    legacy_pubkey: Vec<u8>,
    bits: Option<u32>,
    asn1_curve: Option<String>,
    nist_curve: Option<String>,
    pss_hash: Option<String>,
    pss_mgf_hash: Option<String>,
    pss_salt_length: Option<u32>,
}

struct ParsedName {
    display: String,
    cns: Vec<String>,
    emails: Vec<String>,
    entries: Vec<String>,
    canonical: CanonicalName,
}

fn parse_error() -> Error {
    Error::message("no start line").with_code("ERR_OSSL_PEM_NO_START_LINE")
}

fn bad_end_line() -> Error {
    Error::message("bad end line").with_code("ERR_OSSL_PEM_BAD_END_LINE")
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
    const BEGIN: &[u8] = b"-----BEGIN CERTIFICATE-----";
    const END: &[u8] = b"-----END CERTIFICATE-----";

    let mut begin = None;
    let mut end = None;
    let mut position = 0usize;

    while position < data.len() {
        let line_end = data[position..]
            .iter()
            .position(|&byte| byte == b'\n')
            .map_or(data.len(), |offset| position + offset);
        let mut content_end = line_end;

        if content_end > position && data[content_end - 1] == b'\r' {
            content_end -= 1;
        }

        let line = &data[position..content_end];

        if begin.is_none() {
            if let Some(rest) = line.strip_prefix(BEGIN)
                && rest.iter().all(|byte| *byte == b' ' || *byte == b'\t')
            {
                begin = Some(position);
            }
        } else if end.is_none()
            && let Some(rest) = line.strip_prefix(END)
            && rest.iter().all(|byte| *byte == b' ' || *byte == b'\t')
        {
            end = Some(content_end);
        }

        if line_end == data.len() {
            break;
        }

        position = line_end + 1;
    }

    if let Some(start) = begin {
        let Some(finish) = end else {
            return Err(bad_end_line());
        };

        return Certificate::from_pem(&data[start..finish]).map_err(|_| parse_error());
    }

    if data.first().copied() == Some(0x30) {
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

fn canonicalize_name_string(value: &str) -> String {
    let mut result = String::new();
    let mut pending_space = false;

    for character in value.chars() {
        if character.is_ascii_whitespace() {
            if !result.is_empty() {
                pending_space = true;
            }

            continue;
        }

        if pending_space {
            result.push(' ');
            pending_space = false;
        }

        if character.is_ascii_uppercase() {
            result.push(character.to_ascii_lowercase());
        } else {
            result.push(character);
        }
    }

    result
}

fn canonical_attribute_value(value: &Any) -> Vec<u8> {
    let canonical = matches!(
        value.tag(),
        Tag::Utf8String
            | Tag::PrintableString
            | Tag::TeletexString
            | Tag::Ia5String
            | Tag::VisibleString
            | Tag::BmpString
    );

    if canonical {
        let text = canonicalize_name_string(&value_string(value));
        let mut encoded = vec![0];
        encoded.extend_from_slice(text.as_bytes());
        encoded
    } else {
        let mut encoded = vec![1];
        encoded.extend_from_slice(&value.to_der().unwrap_or_else(|_| value.value().to_vec()));
        encoded
    }
}

fn canonical_name(name: &x509_cert::name::Name) -> CanonicalName {
    let mut rdns = Vec::new();

    for rdn in name.iter_rdn() {
        let mut entries = Vec::new();

        for attribute in rdn.iter() {
            entries.push((
                attribute.oid.to_string(),
                canonical_attribute_value(&attribute.value),
            ));
        }

        entries.sort();
        rdns.push(entries);
    }

    rdns
}

fn parse_name(name: &x509_cert::name::Name) -> ParsedName {
    let mut parts = Vec::new();
    let mut entries = Vec::new();
    let mut cns = Vec::new();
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

        if key == "CN" {
            cns.push(value.clone());
        }

        if key == "emailAddress" {
            emails.push(value.clone());
        }

        parts.push(format!("{key}={value}"));
        entries.push(key.to_owned());
        entries.push(value);
    }

    ParsedName {
        display: parts.join("\n"),
        cns,
        emails,
        entries,
        canonical: canonical_name(name),
    }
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
        "1.2.840.10045.4.1" => "ecdsa-with-SHA1",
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

fn ip_bytes(input: &str) -> Option<Vec<u8>> {
    let address = IpAddr::from_str(input).ok()?;

    Some(match address {
        IpAddr::V4(address) => address.octets().to_vec(),
        IpAddr::V6(address) => address.octets().to_vec(),
    })
}

fn is_safe_alt_name(name: &[u8], utf8: bool) -> bool {
    for &byte in name {
        match byte {
            b'"' | b'\\' | b',' | b'\'' => return false,
            _ if utf8 => {
                if byte < b' ' || byte == 0x7f {
                    return false;
                }
            }
            _ if !(b' '..=b'~').contains(&byte) => return false,
            _ => {}
        }
    }

    true
}

fn print_alt_name(out: &mut Vec<u8>, name: &[u8], utf8: bool) {
    if is_safe_alt_name(name, utf8) {
        out.extend_from_slice(name);
        return;
    }

    out.push(b'"');

    for &byte in name {
        if byte == b'\\' {
            out.extend_from_slice(b"\\\\");
        } else if byte == b'"' {
            out.extend_from_slice(b"\\\"");
        } else if (byte >= b' ' && byte != b',' && byte <= b'~') || (utf8 && byte >= 0x80) {
            out.push(byte);
        } else {
            const HEX: &[u8; 16] = b"0123456789abcdef";
            out.extend_from_slice(b"\\u00");
            out.push(HEX[(byte >> 4) as usize]);
            out.push(HEX[(byte & 0xf) as usize]);
        }
    }

    out.push(b'"');
}

fn append_ip(out: &mut Vec<u8>, bytes: &[u8]) {
    if bytes.len() == 4 {
        out.extend_from_slice(
            format!("{}.{}.{}.{}", bytes[0], bytes[1], bytes[2], bytes[3]).as_bytes(),
        );
    } else if bytes.len() == 16 {
        for index in 0..8 {
            let pair = u16::from_be_bytes([bytes[2 * index], bytes[2 * index + 1]]);
            if index == 0 {
                out.extend_from_slice(format!("{pair:X}").as_bytes());
            } else {
                out.extend_from_slice(format!(":{pair:X}").as_bytes());
            }
        }
    } else {
        out.extend_from_slice(b"<invalid>");
    }
}

fn append_general_name(out: &mut Vec<u8>, name: &GeneralName) {
    match name {
        GeneralName::DnsName(name) => {
            out.extend_from_slice(b"DNS:");
            print_alt_name(out, name.as_str().as_bytes(), false);
        }
        GeneralName::Rfc822Name(name) => {
            out.extend_from_slice(b"email:");
            print_alt_name(out, name.as_str().as_bytes(), false);
        }
        GeneralName::UniformResourceIdentifier(name) => {
            out.extend_from_slice(b"URI:");
            print_alt_name(out, name.as_str().as_bytes(), false);
        }
        GeneralName::IpAddress(address) => {
            out.extend_from_slice(b"IP Address:");
            append_ip(out, address.as_bytes());
        }
        GeneralName::DirectoryName(name) => {
            out.extend_from_slice(b"DirName:");
            let text = parse_name(name).display.replace('\n', ", ");
            print_alt_name(out, text.as_bytes(), true);
        }
        GeneralName::RegisteredId(oid) => {
            out.extend_from_slice(b"Registered ID:");
            out.extend_from_slice(oid.to_string().as_bytes());
        }
        _ => out.extend_from_slice(b"othername:<unsupported>"),
    }
}

fn format_general_name(name: &GeneralName) -> String {
    let mut out = Vec::new();
    append_general_name(&mut out, name);
    String::from_utf8_lossy(&out).into_owned()
}

fn digest_name_for_oid(oid: &str) -> Option<&'static str> {
    match oid {
        "1.2.840.113549.2.5" => Some("md5"),
        "1.3.14.3.2.26" => Some("sha1"),
        "2.16.840.1.101.3.4.2.1" => Some("sha256"),
        "2.16.840.1.101.3.4.2.2" => Some("sha384"),
        "2.16.840.1.101.3.4.2.3" => Some("sha512"),
        _ => None,
    }
}

fn parse_pss_params(params: Option<&Any>) -> (Option<String>, Option<String>, Option<u32>) {
    let Some(params) = params else {
        return (Some("sha1".to_owned()), Some("sha1".to_owned()), Some(20));
    };
    let Ok(der) = params.to_der() else {
        return (None, None, None);
    };
    let Ok(pss) = RsaPssParamsOwned::from_der(&der) else {
        return (None, None, None);
    };
    let hash = digest_name_for_oid(&pss.hash.oid.to_string()).map(str::to_owned);
    let mgf = if pss.mask_gen.oid.to_string() == "1.2.840.113549.1.1.8" {
        pss.mask_gen
            .parameters
            .as_ref()
            .and_then(|inner| digest_name_for_oid(&inner.oid.to_string()))
            .map(str::to_owned)
    } else {
        None
    };

    (hash, mgf, Some(u32::from(pss.salt_len)))
}

fn signature_key_family(oid: &str) -> &'static str {
    if oid.starts_with("1.2.840.113549.1.1.") {
        "rsa"
    } else if oid.starts_with("1.2.840.10045.4.") {
        "ec"
    } else if oid == "1.3.101.112" {
        "ed25519"
    } else if oid == "1.3.101.113" {
        "ed448"
    } else {
        "other"
    }
}

fn hex_upper(bytes: &[u8]) -> String {
    bytes.iter().map(|byte| format!("{byte:02X}")).collect()
}

fn hex_upper_trimmed(bytes: &[u8]) -> String {
    let text = hex_upper(bytes);
    let trimmed = text.trim_start_matches('0');

    if trimmed.is_empty() {
        "0".to_owned()
    } else {
        trimmed.to_owned()
    }
}

fn access_method_name(oid: &str) -> String {
    match oid {
        "1.3.6.1.5.5.7.48.1" => "OCSP".to_owned(),
        "1.3.6.1.5.5.7.48.2" => "CA Issuers".to_owned(),
        "1.3.6.1.5.5.7.48.3" => "Time Stamping".to_owned(),
        "1.3.6.1.5.5.7.48.5" => "CA Repository".to_owned(),
        other => other.to_owned(),
    }
}

fn parse_state(data: &[u8]) -> Result<X509State> {
    let certificate = parse_certificate(data)?;
    let raw = certificate.to_der().map_err(|_| parse_error())?;
    let tbs = certificate.tbs_certificate();
    let subject = parse_name(tbs.subject());
    let issuer = parse_name(tbs.issuer());
    let mut extensions_valid = true;
    let mut seen_extensions = Vec::new();

    if let Some(extensions) = tbs.extensions() {
        for extension in extensions {
            if seen_extensions.iter().any(|oid| oid == &extension.extn_id) {
                extensions_valid = false;
            } else {
                seen_extensions.push(extension.extn_id);
            }
        }
    }

    let mut san_dns = Vec::new();
    let mut san_emails = Vec::new();
    let mut san_ips = Vec::new();
    let mut san_parts = Vec::new();
    let mut san_format_failed = false;
    let mut san_iter = tbs.filter_extensions::<SubjectAltName>();
    let first_san = san_iter.next();

    if san_iter.next().is_some() {
        extensions_valid = false;
    }

    let san = match first_san {
        Some(Ok((_, san))) => Some(san),
        Some(Err(_)) => {
            extensions_valid = false;
            san_format_failed = true;
            None
        }
        None => None,
    };

    if let Some(san) = san {
        for name in &san.0 {
            match name {
                GeneralName::DnsName(name) => {
                    san_dns.push(name.as_str().to_owned());
                }
                GeneralName::Rfc822Name(name) => {
                    san_emails.push(name.as_str().to_owned());
                }
                GeneralName::IpAddress(address) => {
                    san_ips.push(address.as_bytes().to_vec());
                }
                _ => {}
            }

            let mut formatted = Vec::new();
            append_general_name(&mut formatted, name);
            san_parts.push(String::from_utf8_lossy(&formatted).into_owned());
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
    let serial_bytes = tbs.serial_number().as_bytes().to_vec();
    let serial_number = hex_upper(&serial_bytes);
    let signature_algorithm_oid = certificate.signature_algorithm().oid.to_string();
    let signature_algorithm = signature_name(&signature_algorithm_oid);
    let key_usage = match tbs.get_extension::<ExtendedKeyUsage>() {
        Ok(value) => value.map(|(_, usage)| usage.0.iter().map(ToString::to_string).collect()),
        Err(_) => {
            extensions_valid = false;
            None
        }
    };
    let key_usage_bits = match tbs.get_extension::<KeyUsage>() {
        Ok(value) => value.map(|(_, usage)| usage),
        Err(_) => {
            extensions_valid = false;
            None
        }
    };
    let subject_key_id = match tbs.get_extension::<SubjectKeyIdentifier>() {
        Ok(value) => value.map(|(_, value)| value.0.as_bytes().to_vec()),
        Err(_) => {
            extensions_valid = false;
            None
        }
    };
    let authority_key = match tbs.get_extension::<AuthorityKeyIdentifier>() {
        Ok(value) => value.map(|(_, value)| value),
        Err(_) => {
            extensions_valid = false;
            None
        }
    };
    let authority_key_id = authority_key
        .as_ref()
        .and_then(|value| value.key_identifier.as_ref())
        .map(|value| value.as_bytes().to_vec());
    let authority_serial = authority_key
        .as_ref()
        .and_then(|value| value.authority_cert_serial_number.as_ref())
        .map(|value| value.as_bytes().to_vec());
    let authority_issuer_name = authority_key
        .as_ref()
        .and_then(|value| value.authority_cert_issuer.as_ref())
        .and_then(|names| {
            names.iter().find_map(|name| match name {
                GeneralName::DirectoryName(name) => Some(canonical_name(name)),
                _ => None,
            })
        });
    let mut access_iter = tbs.filter_extensions::<AuthorityInfoAccessSyntax>();
    let first_access = access_iter.next();

    if access_iter.next().is_some() {
        extensions_valid = false;
    }

    let info_access = match first_access {
        Some(Ok((_, access))) => {
            let mut lines = Vec::new();

            for description in &access.0 {
                let method = access_method_name(&description.access_method.to_string());
                let location = format_general_name(&description.access_location);
                lines.push(format!("{method} - {location}"));
            }

            (!lines.is_empty()).then(|| lines.join("\n"))
        }
        Some(Err(_)) => {
            extensions_valid = false;
            None
        }
        None => None,
    };
    let basic_constraints = match tbs.get_extension::<BasicConstraints>() {
        Ok(value) => value.map(|(_, constraints)| constraints.ca),
        Err(_) => {
            extensions_valid = false;
            None
        }
    };
    let key_cert_sign_allowed = extensions_valid
        && match key_usage_bits {
            Some(usage) => usage.key_cert_sign(),
            None => true,
        };
    let ca = extensions_valid
        && match basic_constraints {
            Some(ca) => ca && key_cert_sign_allowed,
            None => key_usage_bits.is_some() && key_cert_sign_allowed,
        };
    let spki = tbs.subject_public_key_info();
    let spki_der = spki.to_der().map_err(|_| parse_error())?;
    let spki_key_bytes = spki.subject_public_key.raw_bytes().to_vec();
    let tbs_der = tbs.to_der().map_err(|_| parse_error())?;
    let signature = certificate.signature().raw_bytes().to_vec();
    let parsed_key = Key::from_spki(&spki_der).ok();
    let (public_key_kind, modulus, exponent, legacy_pubkey, bits, asn1_curve, nist_curve) =
        match &parsed_key {
            Some(Key::RsaPublic(key)) => (
                "rsa".to_owned(),
                Some(hex_upper_trimmed(&key.n_bytes())),
                Some(format!("0x{}", hex_upper_trimmed(&key.e_bytes()))),
                spki_der.clone(),
                Some(key.n().bit_width_vartime()),
                None,
                None,
            ),
            Some(Key::EcPublic(_)) => {
                let curve = parsed_key.as_ref().and_then(Key::curve);
                let asn1_curve = curve.map(|curve| curve.openssl_name().to_owned());
                let nist_curve = curve.map(|curve| match curve {
                    Curve::P256 => "P-256",
                    Curve::P384 => "P-384",
                    Curve::P521 => "P-521",
                });
                let bits = curve.map(|curve| match curve {
                    Curve::P256 => 256,
                    Curve::P384 => 384,
                    Curve::P521 => 521,
                });

                (
                    "ec".to_owned(),
                    None,
                    None,
                    spki_key_bytes,
                    bits,
                    asn1_curve,
                    nist_curve.map(str::to_owned),
                )
            }
            Some(key) => (
                key.kind().to_owned(),
                None,
                None,
                Vec::new(),
                None,
                None,
                None,
            ),
            None => ("other".to_owned(), None, None, Vec::new(), None, None, None),
        };
    let pss_params = if signature_algorithm_oid == "1.2.840.113549.1.1.10" {
        parse_pss_params(certificate.signature_algorithm().parameters.as_ref())
    } else {
        (None, None, None)
    };

    Ok(X509State {
        raw,
        subject: subject.display,
        subject_cns: subject.cns,
        subject_emails: subject.emails,
        subject_entries: subject.entries,
        issuer: issuer.display,
        issuer_entries: issuer.entries,
        subject_canon: subject.canonical,
        issuer_canon: issuer.canonical,
        subject_alt_name,
        san_dns,
        san_emails,
        san_ips,
        valid_from,
        valid_to,
        valid_from_ms,
        valid_to_ms,
        serial_number,
        serial_bytes,
        signature_algorithm,
        signature_algorithm_oid,
        key_usage,
        key_cert_sign_allowed,
        extensions_valid,
        san_format_failed,
        subject_key_id,
        authority_key_id,
        authority_serial,
        authority_issuer_name,
        info_access,
        ca,
        spki_der,
        tbs_der,
        signature,
        public_key_kind,
        modulus,
        exponent,
        legacy_pubkey,
        bits,
        asn1_curve,
        nist_curve,
        pss_hash: pss_params.0,
        pss_mgf_hash: pss_params.1,
        pss_salt_length: pss_params.2,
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
pub fn x509_subject_entries(state: NativeObject<'_, X509State>) -> Result<Vec<String>> {
    Ok(state.borrow()?.subject_entries.clone())
}

#[op]
pub fn x509_issuer_entries(state: NativeObject<'_, X509State>) -> Result<Vec<String>> {
    Ok(state.borrow()?.issuer_entries.clone())
}

#[op]
pub fn x509_subject_alt_name(state: NativeObject<'_, X509State>) -> Result<Option<String>> {
    let state = state.borrow()?;

    if state.san_format_failed {
        return Err(Error::message("Failed to format subject alternative name")
            .with_code("ERR_CRYPTO_OPERATION_FAILED"));
    }

    Ok(state.subject_alt_name.clone())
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
pub fn x509_info_access(state: NativeObject<'_, X509State>) -> Result<Option<String>> {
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
pub fn x509_subject_cns(state: NativeObject<'_, X509State>) -> Result<Vec<String>> {
    Ok(state.borrow()?.subject_cns.clone())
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
        return Err(Error::type_error("Invalid name").with_code("ERR_INVALID_ARG_VALUE"));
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
    let subject = state.borrow()?;
    let issuer = other.borrow()?;

    if !subject.extensions_valid || !issuer.extensions_valid {
        return Ok(false);
    }

    if issuer.subject_canon != subject.issuer_canon {
        return Ok(false);
    }

    if let Some(akid) = &subject.authority_key_id
        && let Some(skid) = &issuer.subject_key_id
        && akid != skid
    {
        return Ok(false);
    }

    if let Some(serial) = &subject.authority_serial
        && serial != &issuer.serial_bytes
    {
        return Ok(false);
    }

    if let Some(name) = &subject.authority_issuer_name
        && name != &issuer.issuer_canon
    {
        return Ok(false);
    }

    if !issuer.key_cert_sign_allowed {
        return Ok(false);
    }

    let signature_family = signature_key_family(&subject.signature_algorithm_oid);
    let key_kind = issuer.public_key_kind.as_str();
    let matches = match signature_family {
        "rsa" => key_kind == "rsa",
        "ec" => key_kind == "ec",
        "ed25519" => key_kind == "ed25519",
        "ed448" => key_kind == "ed448",
        _ => false,
    };

    Ok(matches)
}

#[op]
pub fn x509_public_key_kind(state: NativeObject<'_, X509State>) -> Result<String> {
    Ok(state.borrow()?.public_key_kind.clone())
}

#[op]
pub fn x509_modulus(state: NativeObject<'_, X509State>) -> Result<Option<String>> {
    Ok(state.borrow()?.modulus.clone())
}

#[op]
pub fn x509_exponent(state: NativeObject<'_, X509State>) -> Result<Option<String>> {
    Ok(state.borrow()?.exponent.clone())
}

#[op]
pub fn x509_legacy_pubkey<'js>(
    ctx: Ctx<'js>,
    state: NativeObject<'js, X509State>,
) -> Result<Uint8Array<'js>> {
    let value = state.borrow()?.legacy_pubkey.clone();

    bytes(ctx, value)
}

#[op]
pub fn x509_bits(state: NativeObject<'_, X509State>) -> Result<Option<u32>> {
    Ok(state.borrow()?.bits)
}

#[op]
pub fn x509_asn1_curve(state: NativeObject<'_, X509State>) -> Result<Option<String>> {
    Ok(state.borrow()?.asn1_curve.clone())
}

#[op]
pub fn x509_nist_curve(state: NativeObject<'_, X509State>) -> Result<Option<String>> {
    Ok(state.borrow()?.nist_curve.clone())
}

#[op]
pub fn x509_pss_hash(state: NativeObject<'_, X509State>) -> Result<Option<String>> {
    Ok(state.borrow()?.pss_hash.clone())
}

#[op]
pub fn x509_pss_mgf_hash(state: NativeObject<'_, X509State>) -> Result<Option<String>> {
    Ok(state.borrow()?.pss_mgf_hash.clone())
}

#[op]
pub fn x509_pss_salt_length(state: NativeObject<'_, X509State>) -> Result<Option<u32>> {
    Ok(state.borrow()?.pss_salt_length)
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

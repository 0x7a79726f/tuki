use base64::{
    Engine,
    engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD},
};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum Encoding {
    #[default]
    Utf8,
    Utf16Le,
    Latin1,
    Ascii,
    Base64,
    Base64Url,
    Hex,
}

impl Encoding {
    pub fn parse(value: &str) -> Option<Self> {
        Some(match value.to_ascii_lowercase().as_str() {
            "utf8" | "utf-8" => Self::Utf8,
            "utf16le" | "utf-16le" | "ucs2" | "ucs-2" => Self::Utf16Le,
            "latin1" | "binary" => Self::Latin1,
            "ascii" => Self::Ascii,
            "base64" => Self::Base64,
            "base64url" => Self::Base64Url,
            "hex" => Self::Hex,
            _ => return None,
        })
    }

    // Bytes -> String
    pub fn decode(self, bytes: &[u8]) -> String {
        match self {
            Self::Utf8 => String::from_utf8_lossy(bytes).into_owned(),

            Self::Utf16Le => {
                let units: Vec<u16> = bytes
                    .as_chunks::<2>()
                    .0
                    .iter()
                    .map(|b| u16::from_le_bytes(*b))
                    .collect();

                String::from_utf16_lossy(&units)
            }

            Self::Latin1 => bytes.iter().map(|&b| char::from(b)).collect(),

            Self::Ascii => bytes.iter().map(|&b| char::from(b & 0x7f)).collect(),

            Self::Base64 => STANDARD.encode(bytes),

            Self::Base64Url => URL_SAFE_NO_PAD.encode(bytes),

            Self::Hex => hex::encode(bytes),
        }
    }

    // String -> Bytes
    pub fn encode(self, value: &str) -> Result<Vec<u8>, String> {
        match self {
            Self::Utf8 => Ok(value.as_bytes().to_vec()),

            Self::Utf16Le => Ok(value.encode_utf16().flat_map(u16::to_le_bytes).collect()),

            Self::Latin1 | Self::Ascii => Ok(value.encode_utf16().map(|c| c as u8).collect()),

            Self::Base64 | Self::Base64Url => {
                // Node ignores non-alphabet bytes and stops at the first padding.
                let mut output = Vec::with_capacity(value.len() * 3 / 4);
                let mut bits = 0u32;
                let mut count = 0;
                for unit in value.encode_utf16() {
                    let byte = unit as u8;
                    let digit = match byte {
                        b'A'..=b'Z' => byte - b'A',
                        b'a'..=b'z' => byte - b'a' + 26,
                        b'0'..=b'9' => byte - b'0' + 52,
                        b'+' | b'-' => 62,
                        b'/' | b'_' => 63,
                        b'=' => break,
                        _ => continue,
                    };
                    bits = (bits << 6) | u32::from(digit);
                    count += 6;
                    if count >= 8 {
                        count -= 8;
                        output.push((bits >> count) as u8);
                    }
                }
                Ok(output)
            }

            Self::Hex => {
                let mut bytes = Vec::with_capacity(value.len() / 2);

                for pair in value.as_bytes().as_chunks::<2>().0 {
                    let Some(high) = (pair[0] as char).to_digit(16) else {
                        break;
                    };

                    let Some(low) = (pair[1] as char).to_digit(16) else {
                        break;
                    };

                    bytes.push(((high << 4) | low) as u8);
                }

                Ok(bytes)
            }
        }
    }
}

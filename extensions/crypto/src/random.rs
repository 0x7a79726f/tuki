//! Randomness from the operating system's CSPRNG through `getrandom`.

pub use getrandom::Error;

pub fn fill(bytes: &mut [u8]) -> Result<(), Error> {
    getrandom::fill(bytes)
}

/// Allocate and fill `len` bytes without zeroing them first.
pub fn bytes(len: usize) -> Result<Vec<u8>, String> {
    let mut bytes = Vec::new();

    bytes
        .try_reserve_exact(len)
        .map_err(|_| "Array buffer allocation failed".to_owned())?;

    let filled = getrandom::fill_uninit(&mut bytes.spare_capacity_mut()[..len])
        .map_err(|error| error.to_string())?
        .len();

    // SAFETY: `fill_uninit` initialized exactly `filled` bytes of the spare capacity.
    unsafe { bytes.set_len(filled) };

    Ok(bytes)
}

/// Node's `randomInt()` range limit: values come from 48-bit samples.
pub const MAX_RANGE: u64 = 0xffff_ffff_ffff;

/// Return a uniform integer in `0..range`, or `None` when `range` is outside
/// `1..=MAX_RANGE`. Samples at or above the largest multiple of `range` below
/// `MAX_RANGE` are rejected, so the modulo has no bias.
pub fn int_below(range: u64) -> Result<Option<u64>, Error> {
    if !(1..=MAX_RANGE).contains(&range) {
        return Ok(None);
    }

    let limit = MAX_RANGE - (MAX_RANGE % range);

    loop {
        let sample = getrandom::u64()? & MAX_RANGE;

        if sample < limit {
            return Ok(Some(sample % range));
        }
    }
}

/// A version 4 UUID from RFC 9562, in lowercase hyphenated form. `Uuid::new_v4()`
/// panics when the system generator fails, so the bytes come from `fill` instead.
pub fn uuid_v4() -> Result<String, Error> {
    let mut bytes = [0u8; 16];

    fill(&mut bytes)?;

    Ok(format_uuid_v4(bytes))
}

fn format_uuid_v4(bytes: [u8; 16]) -> String {
    let uuid = uuid::Builder::from_random_bytes(bytes).into_uuid();
    let mut text = [0u8; uuid::fmt::Hyphenated::LENGTH];

    uuid.hyphenated().encode_lower(&mut text).to_owned()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn uuid_sets_version_and_variant_bits() {
        assert_eq!(
            format_uuid_v4([0xff; 16]),
            "ffffffff-ffff-4fff-bfff-ffffffffffff"
        );
        assert_eq!(
            format_uuid_v4([0; 16]),
            "00000000-0000-4000-8000-000000000000"
        );

        let uuid = uuid_v4().unwrap();

        assert_eq!(uuid.len(), 36);
        assert_eq!(&uuid[14..15], "4");
        assert!(matches!(&uuid[19..20], "8" | "9" | "a" | "b"));
    }

    #[test]
    fn integers_stay_below_the_range() {
        for range in [1, 2, 3, 7, 1000, MAX_RANGE] {
            for _ in 0..256 {
                assert!(int_below(range).unwrap().unwrap() < range);
            }
        }

        assert_eq!(int_below(0).unwrap(), None);
        assert_eq!(int_below(MAX_RANGE + 1).unwrap(), None);
    }

    #[test]
    fn small_ranges_produce_every_value() {
        let mut seen = [false; 3];

        for _ in 0..1000 {
            seen[int_below(3).unwrap().unwrap() as usize] = true;
        }

        assert_eq!(seen, [true; 3]);
    }

    #[test]
    fn allocated_bytes_have_the_requested_length() {
        assert!(bytes(0).unwrap().is_empty());
        assert_eq!(bytes(1024).unwrap().len(), 1024);

        // A 64-byte buffer of zeros from a working CSPRNG has negligible probability.
        assert!(bytes(64).unwrap().iter().any(|byte| *byte != 0));
    }
}

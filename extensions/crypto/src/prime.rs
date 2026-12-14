//! Prime generation and testing for `crypto.generatePrime()` and `crypto.checkPrime()`.
//!
//! The candidate selection follows OpenSSL's `BN_generate_prime_ex2`, which Node calls:
//! plain primes have their top two bits set, so the product of two primes of `bits` bits
//! has exactly `2 * bits` bits, and safe primes are primes `p` where `(p - 1) / 2` is
//! also prime. Candidates go through trial division and then Miller-Rabin.

use std::sync::OnceLock;

use num_bigint::BigUint;

use crate::random;

/// OpenSSL's reasons for the generation failures Node reports. Like other crypto
/// errors in Tuki, they omit OpenSSL's `error:<code>:<library>::` prefix.
const BITS_TOO_SMALL: &str = "bits too small";
const DIV_BY_ZERO: &str = "div by zero";

/// How many small primes to sieve with, matching OpenSSL's `calc_trial_divisions`.
fn trial_divisions(bits: u64) -> usize {
    match bits {
        0..=512 => 64,
        513..=1024 => 128,
        1025..=2048 => 384,
        2049..=4096 => 1024,
        _ => 2048,
    }
}

/// Miller-Rabin rounds when the caller does not choose, matching OpenSSL's
/// `bn_mr_min_checks`. These keep the error probability below 2^-128.
fn default_rounds(bits: u64) -> u32 {
    if bits > 2048 { 128 } else { 64 }
}

/// The first 2048 primes, as in OpenSSL's table.
fn small_primes() -> &'static [u32] {
    static PRIMES: OnceLock<Vec<u32>> = OnceLock::new();

    PRIMES.get_or_init(|| {
        // The 2048th prime is 17863.
        const LIMIT: usize = 17_864;

        let mut composite = vec![false; LIMIT];
        let mut primes = Vec::with_capacity(2048);

        for candidate in 2..LIMIT {
            if composite[candidate] {
                continue;
            }

            primes.push(candidate as u32);

            for multiple in (candidate * candidate..LIMIT).step_by(candidate) {
                composite[multiple] = true;
            }
        }

        primes
    })
}

fn residue(value: &BigUint, divisor: u32) -> u32 {
    let divisor = u128::from(divisor);

    value
        .iter_u64_digits()
        .rev()
        .fold(0u128, |remainder, digit| {
            ((remainder << 64) | u128::from(digit)) % divisor
        }) as u32
}

fn random_bits(bits: u64) -> Result<BigUint, String> {
    let mut bytes = vec![0; bits.div_ceil(8) as usize];

    random::fill(&mut bytes).map_err(|error| error.to_string())?;

    let excess = bytes.len() as u64 * 8 - bits;
    bytes[0] &= 0xff >> excess;

    Ok(BigUint::from_bytes_be(&bytes))
}

/// A uniform integer in `low..=high`, where `low <= high`.
fn random_between(low: &BigUint, high: &BigUint) -> Result<BigUint, String> {
    let span = high - low + 1u32;
    let bits = span.bits();

    loop {
        let sample = random_bits(bits)?;

        if sample < span {
            return Ok(low + sample);
        }
    }
}

/// Run `rounds` Miller-Rabin tests with random bases. `candidate` must be odd and
/// greater than 3.
fn miller_rabin(candidate: &BigUint, rounds: u32) -> Result<bool, String> {
    let one = BigUint::from(1u32);
    let two = BigUint::from(2u32);
    let candidate_minus_one = candidate - 1u32;
    let shift = candidate_minus_one
        .trailing_zeros()
        .expect("an odd candidate above 3 has a nonzero predecessor");
    let odd_part = &candidate_minus_one >> shift;
    let highest_base = candidate - 2u32;

    'rounds: for _ in 0..rounds {
        let base = random_between(&two, &highest_base)?;
        let mut value = base.modpow(&odd_part, candidate);

        if value == one || value == candidate_minus_one {
            continue;
        }

        for _ in 1..shift {
            value = &value * &value % candidate;

            if value == candidate_minus_one {
                continue 'rounds;
            }

            if value == one {
                return Ok(false);
            }
        }

        return Ok(false);
    }

    Ok(true)
}

/// Probabilistic primality test. `rounds` of zero uses OpenSSL's default.
pub fn is_prime(candidate: &BigUint, rounds: u32) -> Result<bool, String> {
    let bits = candidate.bits();

    if bits <= 1 {
        return Ok(false);
    }

    let primes = small_primes();

    for &prime in &primes[..trial_divisions(bits)] {
        if *candidate == BigUint::from(prime) {
            return Ok(true);
        }

        if residue(candidate, prime) == 0 {
            return Ok(false);
        }
    }

    let rounds = if rounds == 0 {
        default_rounds(bits)
    } else {
        rounds
    };

    miller_rabin(candidate, rounds)
}

/// Check a candidate that already passed trial division.
fn passes_tests(candidate: &BigUint, safe: bool, bits: u64) -> Result<bool, String> {
    let rounds = default_rounds(bits);

    if !is_prime(candidate, rounds)? {
        return Ok(false);
    }

    if !safe {
        return Ok(true);
    }

    is_prime(&(candidate >> 1u32), rounds)
}

/// Whether trial division rules out `candidate`, which is `base + delta` where
/// `residues` holds `base` modulo each small prime. For safe primes this also rules
/// out candidates where `(candidate - 1) / 2` has a small factor, which happens
/// exactly when the candidate is 1 modulo that factor.
fn sieved_out(candidate: &BigUint, residues: &[u32], delta: u64, safe: bool, bits: u64) -> bool {
    let small_candidate = if bits <= 31 {
        u64::try_from(candidate).ok()
    } else {
        None
    };

    for (&prime, &base_residue) in small_primes().iter().skip(1).zip(&residues[1..]) {
        // Small candidates may be one of the sieving primes, so stop at the square root.
        if let Some(value) = small_candidate
            && u64::from(prime) * u64::from(prime) > value
        {
            break;
        }

        let remainder = (u64::from(base_residue) + delta) % u64::from(prime);

        if remainder == 0 || (safe && remainder == 1) {
            return true;
        }
    }

    false
}

fn generate_unconstrained(bits: u64, safe: bool) -> Result<BigUint, String> {
    let count = trial_divisions(bits);
    let step = if safe { 4 } else { 2 };

    loop {
        // Set the top two bits and the low bit, plus bit 1 for safe primes, so that
        // safe candidates are 3 modulo 4 and `(p - 1) / 2` is odd.
        let mut base = random_bits(bits)?;
        base.set_bit(bits - 1, true);

        if bits >= 2 {
            base.set_bit(bits - 2, true);
        }

        base.set_bit(0, true);

        if safe {
            base.set_bit(1, true);
        }

        let residues = small_primes()[..count]
            .iter()
            .map(|&prime| residue(&base, prime))
            .collect::<Vec<_>>();
        let mut delta = 0u64;

        loop {
            let candidate = &base + delta;

            if candidate.bits() != bits {
                break;
            }

            if !sieved_out(&candidate, &residues, delta, safe, bits)
                && passes_tests(&candidate, safe, bits)?
            {
                return Ok(candidate);
            }

            delta += step;
        }
    }
}

/// Generate a prime congruent to `remainder` modulo `modulus`, as OpenSSL's
/// `probable_prime_dh` does. Like OpenSSL, this does not terminate when no prime of
/// `bits` bits satisfies the constraint.
fn generate_congruent(
    bits: u64,
    safe: bool,
    modulus: &BigUint,
    remainder: Option<&BigUint>,
) -> Result<BigUint, String> {
    let default_remainder = BigUint::from(if safe { 3u32 } else { 1u32 });
    let remainder = remainder.unwrap_or(&default_remainder);
    let smallest = BigUint::from(if safe { 5u32 } else { 3u32 });

    loop {
        let mut base = random_bits(bits)?;
        base.set_bit(bits - 1, true);
        base.set_bit(0, true);

        let mut candidate = &base - (&base % modulus) + remainder;

        if candidate.bits() < bits || candidate < smallest {
            candidate += modulus;
        }

        while candidate.bits() == bits {
            if passes_tests(&candidate, safe, bits)? {
                return Ok(candidate);
            }

            candidate += modulus;
        }
    }
}

/// Generate a random prime of exactly `bits` bits. The caller has checked that `add`
/// has at most `bits` bits and that `rem` is less than `add`.
pub fn generate(
    bits: u32,
    safe: bool,
    add: Option<&BigUint>,
    rem: Option<&BigUint>,
) -> Result<BigUint, String> {
    let bits = u64::from(bits);

    if bits < 2 || (add.is_none() && safe && bits < 6 && bits != 3) {
        return Err(BITS_TOO_SMALL.to_owned());
    }

    match add {
        None => generate_unconstrained(bits, safe),
        Some(modulus) if modulus.bits() == 0 => Err(DIV_BY_ZERO.to_owned()),
        Some(modulus) => generate_congruent(bits, safe, modulus, rem),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn classifies_small_numbers() {
        let primes = (0u32..200)
            .filter(|&value| is_prime(&BigUint::from(value), 0).unwrap())
            .collect::<Vec<_>>();

        assert_eq!(primes.len(), 46);
        assert_eq!(&primes[..8], &[2, 3, 5, 7, 11, 13, 17, 19]);
    }

    #[test]
    fn rejects_carmichael_numbers_and_accepts_mersenne_primes() {
        let carmichael = BigUint::from(3_215_031_751u64);
        let mersenne = (BigUint::from(1u32) << 127u32) - 1u32;

        assert!(!is_prime(&carmichael, 0).unwrap());
        assert!(is_prime(&mersenne, 0).unwrap());
        assert!(!is_prime(&(mersenne * 3u32), 0).unwrap());
    }

    #[test]
    fn generates_primes_of_the_requested_size() {
        for bits in [2, 3, 4, 8, 31, 32, 64, 256] {
            let prime = generate(bits, false, None, None).unwrap();

            assert_eq!(prime.bits(), u64::from(bits));
            assert!(prime.bit(u64::from(bits) - 2));
            assert!(is_prime(&prime, 0).unwrap());
        }
    }

    #[test]
    fn generates_safe_primes() {
        for bits in [3, 6, 16, 64] {
            let prime = generate(bits, true, None, None).unwrap();

            assert_eq!(prime.bits(), u64::from(bits));
            assert!(is_prime(&(&prime >> 1u32), 0).unwrap());
        }
    }

    #[test]
    fn honors_add_and_rem() {
        let modulus = BigUint::from(12u32);
        let remainder = BigUint::from(11u32);

        let prime = generate(8, false, Some(&modulus), Some(&remainder)).unwrap();
        assert_eq!(&prime % &modulus, remainder);

        let prime = generate(8, false, Some(&modulus), None).unwrap();
        assert_eq!(&prime % &modulus, BigUint::from(1u32));
    }

    #[test]
    fn reports_openssl_errors() {
        let zero = BigUint::from(0u32);

        assert_eq!(generate(1, false, None, None).unwrap_err(), BITS_TOO_SMALL);
        assert_eq!(generate(4, true, None, None).unwrap_err(), BITS_TOO_SMALL);
        assert_eq!(
            generate(8, false, Some(&zero), None).unwrap_err(),
            DIV_BY_ZERO
        );
    }
}

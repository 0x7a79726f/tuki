/*
 * Copyright (c) 2022, Daniel Ehrenberg <dan@littledan.dev>
 * Copyright (c) 2022, Andrew Kaster <akaster@serenityos.org>
 * Copyright (c) 2023-2024, Kenneth Myhra <kennethmyhra@serenityos.org>
 * Copyright (c) 2023, Idan Horowitz <idan.horowitz@serenityos.org>
 * Copyright (c) 2026-present, the Ladybird developers.
 *
 * SPDX-License-Identifier: BSD-2-Clause
 */

//! The byte encoding of a serialization record.
//!
//! The format is private to a build of Tuki and may change. Portable IPC records are
//! transported only between compatible Tuki executables. Numbers are little-endian. The reader
//! still checks every length and tag, so a malformed record fails with an error instead of
//! reading out of bounds.
//!
//! Adapted from the `writer.rs` and `reader.rs` files of Ladybird's `structured_serialize`
//! module at revision 6a723286c2e4fe07ae6b2029812530e47e8799e7.

use libjs_sys::ak::Utf16String;
use libjs_sys::libjs_rust::api::{BigInt, Gc, PrimitiveString, Utf16View, Vm};

/// A string is stored as one byte per code unit when every unit fits in a byte.
const LATIN1_STRING: u8 = 0;
const UTF16_STRING: u8 = 1;

#[derive(Default)]
pub(super) struct Writer {
    bytes: Vec<u8>,
}

impl Writer {
    pub(super) fn into_bytes(self) -> Vec<u8> {
        self.bytes
    }

    pub(super) fn u8(&mut self, value: u8) {
        self.bytes.push(value);
    }

    pub(super) fn bool(&mut self, value: bool) {
        self.u8(u8::from(value));
    }

    pub(super) fn i32(&mut self, value: i32) {
        self.bytes.extend_from_slice(&value.to_le_bytes());
    }

    pub(super) fn u32(&mut self, value: u32) {
        self.bytes.extend_from_slice(&value.to_le_bytes());
    }

    pub(super) fn u64(&mut self, value: u64) {
        self.bytes.extend_from_slice(&value.to_le_bytes());
    }

    pub(super) fn usize(&mut self, value: usize) {
        self.u64(value as u64);
    }

    pub(super) fn f64(&mut self, value: f64) {
        self.bytes.extend_from_slice(&value.to_le_bytes());
    }

    pub(super) fn optional_f64(&mut self, value: Option<f64>) {
        self.bool(value.is_some());

        if let Some(value) = value {
            self.f64(value);
        }
    }

    /// Reserve a `u32` that [`Writer::patch_u32`] fills in once its value is known.
    pub(super) fn reserve_u32(&mut self) -> usize {
        let position = self.bytes.len();

        self.u32(0);

        position
    }

    pub(super) fn patch_u32(&mut self, position: usize, value: u32) {
        self.bytes[position..position + 4].copy_from_slice(&value.to_le_bytes());
    }

    pub(super) fn string(&mut self, string: &PrimitiveString) {
        self.utf16_view(string.resolved_utf16_string_view());
    }

    pub(super) fn utf16_string(&mut self, string: &Utf16String) {
        self.utf16_view(Utf16View::of_string(string));
    }

    fn utf16_view(&mut self, view: Utf16View<'_>) {
        match view {
            Utf16View::Ascii(bytes) | Utf16View::Latin1(bytes) => {
                self.u8(LATIN1_STRING);
                self.usize(bytes.len());
                self.bytes.extend_from_slice(bytes);
            }
            Utf16View::Utf16(units) => {
                self.u8(UTF16_STRING);
                self.usize(units.len());
                self.bytes.reserve(units.len() * 2);

                for unit in units {
                    self.bytes.extend_from_slice(&unit.to_le_bytes());
                }
            }
        }
    }

    pub(super) fn big_int(&mut self, big_int: &BigInt) {
        self.bool(big_int.is_negative());
        self.bytes(&big_int.magnitude_to_bytes_be());
    }

    pub(super) fn bytes(&mut self, bytes: &[u8]) {
        self.usize(bytes.len());
        self.bytes.extend_from_slice(bytes);
    }

    /// Append `length` bytes that `fill` initializes, failing instead of aborting when the
    /// record cannot grow.
    pub(super) fn try_bytes_written_by(
        &mut self,
        length: usize,
        fill: impl FnOnce(&mut [std::mem::MaybeUninit<u8>]),
    ) -> Result<(), std::collections::TryReserveError> {
        self.bytes.try_reserve(length.saturating_add(8))?;
        self.usize(length);

        let start = self.bytes.len();

        fill(&mut self.bytes.spare_capacity_mut()[..length]);

        // SAFETY: `fill` received exactly the `length` bytes past the end of the vector,
        // which the reservation above made available, and initializes all of them.
        unsafe { self.bytes.set_len(start + length) };

        Ok(())
    }
}

/// The record is malformed: it ends early, or holds a value no serialization writes.
pub(super) struct Malformed;

pub(super) type Read<T> = Result<T, Malformed>;

pub(super) struct Reader<'a> {
    bytes: &'a [u8],
    position: usize,
}

impl<'a> Reader<'a> {
    pub(super) fn new(bytes: &'a [u8]) -> Self {
        Self { bytes, position: 0 }
    }

    pub(super) fn is_at_end(&self) -> bool {
        self.position == self.bytes.len()
    }

    fn take(&mut self, length: usize) -> Read<&'a [u8]> {
        let end = self.position.checked_add(length).ok_or(Malformed)?;
        let bytes = self.bytes.get(self.position..end).ok_or(Malformed)?;

        self.position = end;

        Ok(bytes)
    }

    fn array<const N: usize>(&mut self) -> Read<[u8; N]> {
        self.take(N)?.try_into().map_err(|_| Malformed)
    }

    pub(super) fn u8(&mut self) -> Read<u8> {
        Ok(self.array::<1>()?[0])
    }

    pub(super) fn bool(&mut self) -> Read<bool> {
        match self.u8()? {
            0 => Ok(false),
            1 => Ok(true),
            _ => Err(Malformed),
        }
    }

    pub(super) fn i32(&mut self) -> Read<i32> {
        Ok(i32::from_le_bytes(self.array()?))
    }

    pub(super) fn u32(&mut self) -> Read<u32> {
        Ok(u32::from_le_bytes(self.array()?))
    }

    pub(super) fn u64(&mut self) -> Read<u64> {
        Ok(u64::from_le_bytes(self.array()?))
    }

    pub(super) fn usize(&mut self) -> Read<usize> {
        usize::try_from(self.u64()?).map_err(|_| Malformed)
    }

    pub(super) fn f64(&mut self) -> Read<f64> {
        Ok(f64::from_le_bytes(self.array()?))
    }

    pub(super) fn optional_f64(&mut self) -> Read<Option<f64>> {
        if self.bool()? {
            Ok(Some(self.f64()?))
        } else {
            Ok(None)
        }
    }

    pub(super) fn utf16_string(&mut self) -> Read<Utf16String> {
        let kind = self.u8()?;
        let length = self.usize()?;

        match kind {
            LATIN1_STRING => Ok(Utf16String::from_latin1(self.take(length)?)),
            UTF16_STRING => {
                let bytes = self.take(length.checked_mul(2).ok_or(Malformed)?)?;
                let (pairs, _) = bytes.as_chunks::<2>();
                let units: Vec<u16> = pairs.iter().copied().map(u16::from_le_bytes).collect();

                Ok(Utf16String::from_utf16(&units))
            }
            _ => Err(Malformed),
        }
    }

    pub(super) fn string(&mut self, vm: &Vm) -> Read<Gc<PrimitiveString>> {
        Ok(PrimitiveString::create(vm, self.utf16_string()?))
    }

    pub(super) fn big_int(&mut self, vm: &Vm) -> Read<Gc<BigInt>> {
        let is_negative = self.bool()?;
        let magnitude = self.bytes()?;

        Ok(BigInt::create_from_magnitude_bytes_be(
            vm,
            is_negative,
            magnitude,
        ))
    }

    pub(super) fn bytes(&mut self) -> Read<&'a [u8]> {
        let length = self.usize()?;

        self.take(length)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn values_round_trip() {
        let mut writer = Writer::default();

        writer.bool(true);
        writer.i32(-7);
        writer.u64(u64::MAX);
        writer.optional_f64(Some(-0.0));
        writer.optional_f64(None);
        writer.utf16_string(&Utf16String::from_utf8("caf\u{e9}"));
        writer.utf16_string(&Utf16String::from_utf16(&[0xd800, 0x61]));
        writer.bytes(&[1, 2, 3]);

        let position = writer.reserve_u32();

        writer.patch_u32(position, 42);

        let bytes = writer.into_bytes();
        let mut reader = Reader::new(&bytes);

        assert!(reader.bool().is_ok_and(|value| value));
        assert!(reader.i32().is_ok_and(|value| value == -7));
        assert!(reader.u64().is_ok_and(|value| value == u64::MAX));
        assert!(reader.optional_f64().is_ok_and(|value| {
            value.is_some_and(|value| value == 0.0 && value.is_sign_negative())
        }));
        assert!(reader.optional_f64().is_ok_and(|value| value.is_none()));
        assert!(
            reader
                .utf16_string()
                .is_ok_and(|value| value == Utf16String::from_utf8("caf\u{e9}"))
        );
        assert!(
            reader
                .utf16_string()
                .is_ok_and(|value| value == Utf16String::from_utf16(&[0xd800, 0x61]))
        );
        assert!(reader.bytes().is_ok_and(|value| value == [1, 2, 3]));
        assert!(reader.u32().is_ok_and(|value| value == 42));
        assert!(reader.is_at_end());
    }

    #[test]
    fn truncated_records_are_malformed() {
        let mut writer = Writer::default();

        writer.bytes(&[1, 2, 3, 4]);

        let bytes = writer.into_bytes();

        for length in 0..bytes.len() {
            assert!(Reader::new(&bytes[..length]).bytes().is_err(), "{length}");
        }
    }

    #[test]
    fn invalid_values_are_malformed() {
        assert!(Reader::new(&[2]).bool().is_err());
        assert!(
            Reader::new(&[7, 0, 0, 0, 0, 0, 0, 0, 0])
                .utf16_string()
                .is_err()
        );

        // A length that overflows when converted to UTF-16 bytes.
        let mut writer = Writer::default();

        writer.u8(UTF16_STRING);
        writer.u64(u64::MAX);

        assert!(Reader::new(&writer.into_bytes()).utf16_string().is_err());
    }
}

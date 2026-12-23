use libjs_sys::libregex_compiler::ast::Flags;
use libjs_sys::libregex_rust::{regex::Regex, vm::VmResult};
use std::{
    ffi::c_void,
    marker::PhantomData,
    panic::{AssertUnwindSafe, catch_unwind},
    ptr::NonNull,
    rc::Rc,
};

#[cfg(test)]
thread_local! {
    static LIVE_REGEXES: std::cell::Cell<usize> = const { std::cell::Cell::new(0) };
}

#[repr(C)]
#[derive(Clone, Copy)]
struct Text {
    data: *const u8,
    size: usize,
}

impl Text {
    fn new(value: Option<&str>) -> Self {
        value.map_or(
            Self {
                data: std::ptr::null(),
                size: 0,
            },
            |value| Self {
                data: value.as_ptr(),
                size: value.len(),
            },
        )
    }

    // SAFETY: Every caller receives a live, valid UTF-8 view from the synchronous
    // C++ bridge, or the borrowed Rust input it originally passed to that bridge.
    unsafe fn as_str<'a>(self) -> Result<&'a str, PatternError> {
        if self.size == 0 {
            return Ok("");
        }
        if self.data.is_null() {
            return Err(PatternError::NativeFailure);
        }
        // SAFETY: The enclosing call guarantees this slice's storage is live.
        let bytes = unsafe { std::slice::from_raw_parts(self.data, self.size) };

        std::str::from_utf8(bytes).map_err(|_| PatternError::NativeFailure)
    }
}

#[repr(C)]
struct RawInput {
    is_string: bool,
    string: Text,
    components: [Text; 9],
}

/// Dictionary members are protocol, username, password, hostname, port,
/// pathname, search, hash and baseURL, in that order.
pub enum Input<'a> {
    String(&'a str),
    Init([Option<&'a str>; 9]),
}

impl Input<'_> {
    fn raw(&self) -> RawInput {
        match self {
            Self::String(value) => RawInput {
                is_string: true,
                string: Text::new(Some(value)),
                components: [Text::new(None); 9],
            },
            Self::Init(fields) => RawInput {
                is_string: false,
                string: Text::new(None),
                components: fields.map(Text::new),
            },
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PatternError {
    InvalidPattern,
    ExecutionLimit,
    NativeFailure,
}

impl std::fmt::Display for PatternError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str(match self {
            Self::InvalidPattern => "Invalid URLPattern",
            Self::ExecutionLimit => "RegExp execution limit exceeded",
            Self::NativeFailure => "Native URLPattern operation failed",
        })
    }
}

impl std::error::Error for PatternError {}

fn error(status: i32) -> PatternError {
    match status {
        -1 => PatternError::InvalidPattern,
        -2 => PatternError::ExecutionLimit,
        _ => PatternError::NativeFailure,
    }
}

#[derive(Default)]
pub struct ComponentMatch {
    pub input: String,
    pub groups: Vec<(String, Option<String>)>,
}

/// Owns the Ada pattern and its Rust regex allocations on the calling thread.
/// Neither callbacks nor the native object retain a VM or context-bound value.
pub struct Pattern {
    raw: NonNull<c_void>,
    _thread: PhantomData<Rc<()>>,
}

type CaptureCallback = extern "C" fn(*mut c_void, Text, bool) -> bool;
type ResultCallback = extern "C" fn(*mut c_void, u32, Text, Text, bool) -> bool;

unsafe extern "C" {
    fn tuki_pattern_create(
        input: *const RawInput,
        base: Text,
        ignore_case: bool,
        status: *mut i32,
    ) -> *mut c_void;
    fn tuki_pattern_free(pattern: *mut c_void);
    fn tuki_pattern_component(pattern: *const c_void, index: u32) -> Text;
    fn tuki_pattern_has_groups(pattern: *const c_void) -> bool;
    fn tuki_pattern_match(
        pattern: *mut c_void,
        input: *const RawInput,
        base: Text,
        test_only: bool,
        context: *mut c_void,
        emit: Option<ResultCallback>,
    ) -> i32;
}

impl Pattern {
    pub fn new(
        input: Input<'_>,
        base: Option<&str>,
        ignore_case: bool,
    ) -> Result<Self, PatternError> {
        let input = input.raw();
        let mut status = 0;
        // SAFETY: Input strings and the status slot outlive this synchronous call.
        let pointer =
            unsafe { tuki_pattern_create(&input, Text::new(base), ignore_case, &mut status) };
        let raw = NonNull::new(pointer).ok_or_else(|| error(status))?;

        Ok(Self {
            raw,
            _thread: PhantomData,
        })
    }

    pub fn components(&self) -> Result<[String; 8], PatternError> {
        let mut result = std::array::from_fn(|_| String::new());

        for (index, component) in result.iter_mut().enumerate() {
            // SAFETY: The pattern is live and each index is in bounds. Copy the
            // native string before another call or the pattern's destruction.
            *component =
                unsafe { tuki_pattern_component(self.raw.as_ptr(), index as u32).as_str()? }
                    .to_owned();
        }

        Ok(result)
    }

    pub fn has_regexp_groups(&self) -> bool {
        // SAFETY: This pattern owns a live native allocation.
        unsafe { tuki_pattern_has_groups(self.raw.as_ptr()) }
    }

    pub fn test(&mut self, input: Input<'_>, base: Option<&str>) -> Result<bool, PatternError> {
        // SAFETY: The native bridge borrows inputs for the call and does not
        // invoke result callbacks in test-only mode.
        let status = unsafe {
            tuki_pattern_match(
                self.raw.as_ptr(),
                &input.raw(),
                Text::new(base),
                true,
                std::ptr::null_mut(),
                None,
            )
        };

        match status {
            0 => Ok(false),
            1 => Ok(true),
            status => Err(error(status)),
        }
    }

    pub fn exec(
        &mut self,
        input: Input<'_>,
        base: Option<&str>,
    ) -> Result<Option<[ComponentMatch; 8]>, PatternError> {
        let mut result: [ComponentMatch; 8] = std::array::from_fn(|_| ComponentMatch::default());
        // SAFETY: The context points to a live result array for the duration of
        // this synchronous call. The callback copies every borrowed string.
        let status = unsafe {
            tuki_pattern_match(
                self.raw.as_ptr(),
                &input.raw(),
                Text::new(base),
                false,
                (&mut result as *mut [ComponentMatch; 8]).cast(),
                Some(emit_result),
            )
        };

        match status {
            0 => Ok(None),
            1 => Ok(Some(result)),
            status => Err(error(status)),
        }
    }
}

impl Drop for Pattern {
    fn drop(&mut self) {
        // SAFETY: Only this owner frees the native allocation, exactly once.
        unsafe { tuki_pattern_free(self.raw.as_ptr()) };
    }
}

extern "C" fn emit_result(
    context: *mut c_void,
    index: u32,
    first: Text,
    second: Text,
    is_input: bool,
) -> bool {
    catch_unwind(AssertUnwindSafe(|| {
        // SAFETY: Pattern::exec provides a live, exclusively borrowed array.
        let result = unsafe { &mut *context.cast::<[ComponentMatch; 8]>() };
        let component = result
            .get_mut(index as usize)
            .ok_or(PatternError::NativeFailure)?;
        // SAFETY: The C++ result remains alive until this callback returns.
        let first = unsafe { first.as_str()? }.to_owned();

        if is_input {
            component.input = first;
        } else {
            let value = if second.data.is_null() {
                None
            } else {
                // SAFETY: The same enclosing result owns the capture string.
                Some(unsafe { second.as_str()? }.to_owned())
            };

            component.groups.push((first, value));
        }

        Ok::<_, PatternError>(())
    }))
    .is_ok_and(|result| result.is_ok())
}

#[unsafe(no_mangle)]
extern "C" fn tuki_regex_compile(source: Text, ignore_case: bool, status: *mut i32) -> *mut c_void {
    let result = catch_unwind(AssertUnwindSafe(|| {
        // SAFETY: Ada passes live UTF-8 generated pattern source.
        let source = unsafe { source.as_str() }?;
        let flags = Flags {
            unicode_sets: true,
            ignore_case,
            ..Flags::default()
        };
        let regex =
            Regex::compile(source, flags, |_| ()).map_err(|_| PatternError::InvalidPattern)?;

        #[cfg(test)]
        LIVE_REGEXES.with(|count| count.set(count.get() + 1));

        Ok::<_, PatternError>(Box::into_raw(Box::new(regex)).cast())
    }));
    let (pointer, code) = match result {
        Ok(Ok(pointer)) => (pointer, 0),
        Ok(Err(PatternError::InvalidPattern)) => (std::ptr::null_mut(), -1),
        _ => (std::ptr::null_mut(), -3),
    };

    // SAFETY: The C++ caller supplies a live, exclusively borrowed status slot.
    unsafe { *status = code };

    pointer
}

#[unsafe(no_mangle)]
extern "C" fn tuki_regex_free(pointer: *mut c_void) {
    // SAFETY: Each pointer comes from Box::into_raw above. C++ shared ownership
    // calls this deleter once, and only after the last native regex reference.
    unsafe { drop(Box::from_raw(pointer.cast::<Regex>())) };

    #[cfg(test)]
    LIVE_REGEXES.with(|count| count.set(count.get() - 1));
}

#[unsafe(no_mangle)]
extern "C" fn tuki_regex_match(
    pointer: *mut c_void,
    input: Text,
    test_only: bool,
    context: *mut c_void,
    emit: Option<CaptureCallback>,
) -> i32 {
    catch_unwind(AssertUnwindSafe(|| {
        // SAFETY: Ada retains the compiled regex and UTF-8 input for this call.
        let regex = unsafe { &*pointer.cast::<Regex>() };
        let input = unsafe { input.as_str() }?;
        let units: Vec<u16> = input.encode_utf16().collect();
        let mut offsets = if test_only {
            Vec::new()
        } else {
            vec![-1; (regex.capture_count() as usize + 1) * 2]
        };
        let outcome = if test_only {
            regex.test(&units, 0)
        } else {
            regex.exec_into(&units, 0, &mut offsets)
        };

        match outcome {
            VmResult::NoMatch => return Ok(0),
            VmResult::Interrupted | VmResult::LimitExceeded => {
                return Err(PatternError::ExecutionLimit);
            }
            VmResult::Match => {}
        }

        if let Some(emit) = emit {
            let mut byte_offsets = Vec::new();

            if !input.is_ascii() {
                for (index, character) in input.char_indices() {
                    byte_offsets.push(index);
                    if character.len_utf16() == 2 {
                        byte_offsets.push(index);
                    }
                }
                byte_offsets.push(input.len());
            }

            for &[start, end] in offsets[2..].as_chunks::<2>().0 {
                let capture = if start < 0 || end < 0 {
                    None
                } else {
                    let (start, end) = if byte_offsets.is_empty() {
                        (start as usize, end as usize)
                    } else {
                        (
                            *byte_offsets
                                .get(start as usize)
                                .ok_or(PatternError::NativeFailure)?,
                            *byte_offsets
                                .get(end as usize)
                                .ok_or(PatternError::NativeFailure)?,
                        )
                    };
                    Some(input.get(start..end).ok_or(PatternError::NativeFailure)?)
                };

                if !emit(context, Text::new(capture), capture.is_some()) {
                    return Err(PatternError::NativeFailure);
                }
            }
        }

        Ok(1)
    }))
    .map_or(-3, |result| match result {
        Ok(status) => status,
        Err(PatternError::ExecutionLimit) => -2,
        Err(_) => -3,
    })
}

#[cfg(test)]
mod tests {
    use super::{Input, LIVE_REGEXES, Pattern, PatternError};
    // Link the pinned native Unicode archives without linking another copy of this crate.
    use libjs_sys as _;
    use libjs_sys::libunicode_rust as _;

    // AK prints and aborts after this optional embedding hook returns.
    #[unsafe(no_mangle)]
    extern "C" fn ak_assertion_handler(_: *const std::ffi::c_char) {}

    #[test]
    fn compiled_regexes_are_released_after_success_and_partial_failure() {
        for _ in 0..100 {
            let pattern =
                Pattern::new(Input::String("https://:host.test/:id(\\d+)"), None, false).unwrap();

            assert!(LIVE_REGEXES.get() > 0);

            drop(pattern);

            assert_eq!(LIVE_REGEXES.get(), 0);

            let mut fields = [None; 9];

            fields[0] = Some("https");
            fields[3] = Some(":host.test");
            fields[5] = Some("/:bad([)");

            assert!(matches!(
                Pattern::new(Input::Init(fields), None, false),
                Err(PatternError::InvalidPattern)
            ));
            assert_eq!(LIVE_REGEXES.get(), 0);
        }
    }

    #[test]
    fn regex_callback_keeps_utf16_offsets_and_unmatched_values() {
        use super::{Text, tuki_regex_compile, tuki_regex_free, tuki_regex_match};
        use std::ffi::c_void;

        extern "C" fn capture(context: *mut c_void, text: Text, present: bool) -> bool {
            // SAFETY: This test passes its live result vector to the synchronous
            // callback. The bridge retains each capture until the callback returns.
            let captures = unsafe { &mut *context.cast::<Vec<Option<String>>>() };
            let value = if present {
                Some(unsafe { text.as_str().unwrap() }.to_owned())
            } else {
                None
            };

            captures.push(value);

            true
        }

        let mut status = 0;
        let pointer = tuki_regex_compile(Text::new(Some("^(.)(x)?$")), false, &mut status);

        assert_eq!(status, 0);
        assert!(!pointer.is_null());

        let mut captures: Vec<Option<String>> = Vec::new();
        let matched = tuki_regex_match(
            pointer,
            Text::new(Some("💩")),
            false,
            (&mut captures as *mut Vec<Option<String>>).cast(),
            Some(capture),
        );

        tuki_regex_free(pointer);

        assert_eq!(matched, 1);
        assert_eq!(captures, [Some("💩".into()), None]);
        assert_eq!(LIVE_REGEXES.get(), 0);
    }
}

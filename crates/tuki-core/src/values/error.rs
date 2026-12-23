use std::fmt;

use libjs_sys::libjs_rust::api::{self, ErrorKind, Throw};

use super::{Ctx, Value, persistent::RootedValue, utf16};

pub type Result<T> = std::result::Result<T, Error>;

/// A JavaScript exception, or a description of one that native code throws.
///
/// Native operations return this error to throw. A thrown value stays rooted until
/// the error is dropped or its runtime shuts down. Restoring a stale exception or
/// one from another runtime produces a TypeError in the target context.
pub enum Error {
    /// A value thrown by JavaScript or by the engine.
    Exception(Exception),
    /// An error object that is created when the error is thrown.
    Native {
        kind: NativeErrorKind,
        message: String,
        /// A Node-style `code` property, such as `ERR_INVALID_ARG_TYPE`.
        code: Option<&'static str>,
    },
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum NativeErrorKind {
    Error,
    TypeError,
    RangeError,
    SyntaxError,
}

/// A thrown JavaScript value.
pub struct Exception(RootedValue);

impl Exception {
    pub fn value<'js>(&self, ctx: Ctx<'js>) -> Result<Value<'js>> {
        Ok(Value::from_raw(ctx, self.0.value(ctx)?))
    }
}

impl Error {
    fn native(kind: NativeErrorKind, message: impl Into<String>) -> Self {
        Self::Native {
            kind,
            message: message.into(),
            code: None,
        }
    }

    /// An `Error` with `message`.
    pub fn message(message: impl Into<String>) -> Self {
        Self::native(NativeErrorKind::Error, message)
    }

    pub fn type_error(message: impl Into<String>) -> Self {
        Self::native(NativeErrorKind::TypeError, message)
    }

    pub fn range_error(message: impl Into<String>) -> Self {
        Self::native(NativeErrorKind::RangeError, message)
    }

    pub fn syntax_error(message: impl Into<String>) -> Self {
        Self::native(NativeErrorKind::SyntaxError, message)
    }

    /// Add a Node-style `code` property. Has no effect on thrown values.
    pub fn with_code(mut self, value: &'static str) -> Self {
        if let Self::Native { code, .. } = &mut self {
            *code = Some(value);
        }

        self
    }

    /// Throw an existing JavaScript value.
    pub fn throw(value: Value<'_>) -> Self {
        Self::Exception(Exception(value.root()))
    }

    pub(crate) fn from_raw(ctx: Ctx<'_>, value: api::Value) -> Self {
        Self::Exception(Exception(RootedValue::new(ctx, value)))
    }

    /// The JavaScript value to throw, creating an error object when needed.
    pub fn into_value<'js>(self, ctx: Ctx<'js>) -> Value<'js> {
        match self {
            Self::Exception(exception) => exception
                .value(ctx)
                .unwrap_or_else(|error| error.into_value(ctx)),
            Self::Native {
                kind,
                message,
                code,
            } => create_error(ctx, kind, &message, code),
        }
    }

    pub(crate) fn into_throw(self, ctx: Ctx<'_>) -> Throw {
        Throw::new(self.into_value(ctx).raw())
    }

    /// Whether this error is the engine's uncatchable interrupt, which stops all
    /// execution in the VM after an exit request.
    pub(crate) fn is_interrupt(&self, ctx: Ctx<'_>) -> bool {
        match self {
            Self::Exception(exception) => {
                ctx.vm().interrupt_requested()
                    && exception
                        .0
                        .value(ctx)
                        .is_ok_and(|value| value == ctx.vm().interrupt_exception())
            }
            Self::Native { .. } => false,
        }
    }
}

fn create_error<'js>(
    ctx: Ctx<'js>,
    kind: NativeErrorKind,
    message: &str,
    code: Option<&'static str>,
) -> Value<'js> {
    let vm = ctx.vm();
    let Ok(realm) = ctx.realm() else {
        // Without a realm there is no constructor to create an error with.
        return ctx.string(message);
    };
    let kind = match kind {
        NativeErrorKind::Error => ErrorKind::Error,
        NativeErrorKind::TypeError => ErrorKind::TypeError,
        NativeErrorKind::RangeError => ErrorKind::RangeError,
        NativeErrorKind::SyntaxError => ErrorKind::SyntaxError,
    };
    let error = kind.create(vm, realm, utf16(message));
    let object = super::Object::from_raw(ctx, error.upcast());

    if let Some(code) = code {
        // A fresh error object has no setters that could fail.
        let _ = object.define_hidden("code", code);
    }

    object.as_value()
}

impl Error {
    pub(crate) fn from_throw(ctx: Ctx<'_>, thrown: Throw) -> Self {
        Self::from_raw(ctx, thrown.value())
    }
}

impl From<std::io::Error> for Error {
    fn from(error: std::io::Error) -> Self {
        Self::message(error.to_string())
    }
}

impl From<crate::module_loader::resolver::ResolutionError> for Error {
    fn from(error: crate::module_loader::resolver::ResolutionError) -> Self {
        error.into_js_error()
    }
}

impl fmt::Debug for Error {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Exception(_) => f.write_str("Error::Exception"),
            Self::Native {
                kind,
                message,
                code,
            } => f
                .debug_struct("Error::Native")
                .field("kind", kind)
                .field("message", message)
                .field("code", code)
                .finish(),
        }
    }
}

impl fmt::Display for Error {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Exception(_) => f.write_str("JavaScript exception"),
            Self::Native { message, .. } => f.write_str(message),
        }
    }
}

impl std::error::Error for Error {}

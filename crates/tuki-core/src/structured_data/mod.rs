/*
 * Copyright (c) 2022, Daniel Ehrenberg <dan@littledan.dev>
 * Copyright (c) 2022, Andrew Kaster <akaster@serenityos.org>
 * Copyright (c) 2023-2024, Kenneth Myhra <kennethmyhra@serenityos.org>
 * Copyright (c) 2023, Idan Horowitz <idan.horowitz@serenityos.org>
 * Copyright (c) 2026-present, the Ladybird developers.
 *
 * SPDX-License-Identifier: BSD-2-Clause
 */

//! Structured serialization and deserialization of JavaScript values:
//! https://html.spec.whatwg.org/multipage/structured-data.html
//!
//! Adapted from Ladybird's `Libraries/LibWeb/Bindings/Rust/src/html/structured_serialize`
//! at revision 6a723286c2e4fe07ae6b2029812530e47e8799e7. Tuki has no storage records and one
//! agent, so this keeps the algorithms for ECMAScript values, `DOMException`, `ArrayBuffer`
//! transfer, and the serializable interfaces that extensions register, such as `Blob`.
//!
//! Serialization writes a byte record in the format of [`record`]. Shared and transferred
//! buffers travel beside it, so a future message channel can carry the same record.

mod record;
mod shared;

use std::collections::HashMap;

use libjs_sys::ak::Utf16String;
use libjs_sys::libjs_rust::api::{
    self, Array, ArrayBuffer, ArrayBufferOrder, ArrayBufferShared, BigIntObject, BooleanObject,
    ByteLength, DataBlock, DataBlockStorage, DataView, Date, ErrorKind, ErrorType,
    ExternalPrimitiveStorage, ForeignCellSlot, GC_PRIMITIVE_STORAGE_NULL_HANDLE, Gc, Map,
    MarkedVec, Must, NumberObject, Object, PrimitiveString, PropertyKey, PropertyKind, Realm,
    RegExpObject, Set, StringObject, Throw, TypedArrayBase, TypedArrayKind, Vm,
    is_typed_array_out_of_bounds, is_view_out_of_bounds, length_of_array_like,
    make_data_view_with_buffer_witness_record, make_typed_array_with_buffer_witness_record,
    regexp_create,
};
use record::{Reader, Writer};
use shared::Carried;
pub use shared::{SharedInterface, SharedState, register_shared_interface};

use crate::{
    runtime::host::{DomExceptionInterfaces, HostState},
    values::{Ctx, Error, Result, Value, Values},
};

/// The type of each value in a record.
#[derive(Clone, Copy, PartialEq, Eq)]
#[repr(u8)]
enum Tag {
    Undefined = 1,
    Null,
    False,
    True,
    Int32,
    Number,
    BigInt,
    String,
    BooleanObject,
    NumberObject,
    BigIntObject,
    StringObject,
    Date,
    RegExp,
    ArrayBuffer,
    ResizableArrayBuffer,
    SharedArrayBuffer,
    GrowableSharedArrayBuffer,
    ArrayBufferView,
    Map,
    Set,
    Array,
    Object,
    Error,
    DomException,
    QuotaExceededError,
    /// A value that the record holds earlier, by its position in the memory.
    Reference,
    /// An instance of an interface that an extension registered as serializable.
    PlatformObject,
    /// An object over state that a [`SharedInterface`] shares, by its position in the
    /// carried list.
    SharedObject,
}

const TAGS: [Tag; 29] = [
    Tag::Undefined,
    Tag::Null,
    Tag::False,
    Tag::True,
    Tag::Int32,
    Tag::Number,
    Tag::BigInt,
    Tag::String,
    Tag::BooleanObject,
    Tag::NumberObject,
    Tag::BigIntObject,
    Tag::StringObject,
    Tag::Date,
    Tag::RegExp,
    Tag::ArrayBuffer,
    Tag::ResizableArrayBuffer,
    Tag::SharedArrayBuffer,
    Tag::GrowableSharedArrayBuffer,
    Tag::ArrayBufferView,
    Tag::Map,
    Tag::Set,
    Tag::Array,
    Tag::Object,
    Tag::Error,
    Tag::DomException,
    Tag::QuotaExceededError,
    Tag::Reference,
    Tag::PlatformObject,
    Tag::SharedObject,
];

impl Tag {
    fn from_u8(value: u8) -> Option<Self> {
        TAGS.get(usize::from(value).checked_sub(1)?).copied()
    }
}

/// The error constructors that serialization preserves. Every other name becomes `Error`.
const ERROR_TYPES: [(ErrorKind, &str); 7] = [
    (ErrorKind::Error, "Error"),
    (ErrorKind::EvalError, "EvalError"),
    (ErrorKind::RangeError, "RangeError"),
    (ErrorKind::ReferenceError, "ReferenceError"),
    (ErrorKind::SyntaxError, "SyntaxError"),
    (ErrorKind::TypeError, "TypeError"),
    (ErrorKind::URIError, "URIError"),
];

/// The typed array constructors. A view records its constructor as an index into this
/// list, and a DataView as [`DATA_VIEW`].
const TYPED_ARRAY_KINDS: [TypedArrayKind; 12] = [
    TypedArrayKind::Uint8Array,
    TypedArrayKind::Uint8ClampedArray,
    TypedArrayKind::Uint16Array,
    TypedArrayKind::Uint32Array,
    TypedArrayKind::BigUint64Array,
    TypedArrayKind::Int8Array,
    TypedArrayKind::Int16Array,
    TypedArrayKind::Int32Array,
    TypedArrayKind::BigInt64Array,
    TypedArrayKind::Float16Array,
    TypedArrayKind::Float32Array,
    TypedArrayKind::Float64Array,
];

const DATA_VIEW: u8 = u8::MAX;

/// The result of StructuredSerializeWithTransfer: a record, and the data holders of the
/// objects that the serialization transferred and detached.
///
/// The record refers to `SharedArrayBuffer` objects of its runtime, so it can only be
/// deserialized there.
pub struct SerializedTransfer<'js> {
    ctx: Ctx<'js>,
    record: Vec<u8>,
    shared_buffers: MarkedVec<'js, Gc<ArrayBuffer>>,
    platform_objects: MarkedVec<'js, Gc<Object>>,
    carried: Vec<Carried>,
    transferred: Vec<TransferDataHolder>,
}

/// The data holder of a transferred object, in transfer list order.
enum TransferDataHolder {
    /// An `ArrayBuffer`, whose data block moves to the new buffer without being copied.
    ArrayBuffer {
        block: DataBlock,
        max_byte_length: Option<usize>,
    },
    /// An object of an extension interface, such as a `MessagePort`.
    Interface(Carried),
}

/// A transfer list entry that passed the checks before serialization.
enum PendingTransfer {
    /// The position of the buffer in the list of buffers.
    ArrayBuffer(usize),
    /// The position of the object in the list of interface objects, and its interface.
    Interface(usize, shared::Transferable),
}

/// StructuredSerializeWithTransfer: serialize `value`, then detach the `ArrayBuffer`
/// objects and the transferable interface objects of `transfer`. Values that cannot be
/// serialized throw a "DataCloneError" `DOMException`, and exceptions from getters
/// propagate.
pub fn serialize_with_transfer<'js>(
    value: &Value<'js>,
    transfer: &Values<'js>,
) -> Result<SerializedTransfer<'js>> {
    let ctx = value.ctx();
    let mut serializer = Serializer::new(ctx, false)?;
    let buffers = MarkedVec::<Gc<ArrayBuffer>>::with_capacity(ctx.vm(), transfer.len());
    let objects = MarkedVec::<Gc<Object>>::new(ctx.vm());
    let mut pending = Vec::with_capacity(transfer.len());

    // 2. For each transferable of transferList:
    for index in 0..transfer.len() {
        let Some(transferable) = transfer.get(index) else {
            break;
        };

        ctx.ensure_same_vm(transferable.ctx())?;

        let raw = transferable.raw();

        let buffer = raw
            .is_object()
            .then(|| raw.as_object().downcast::<ArrayBuffer>())
            .flatten();

        // 1. If transferable has neither an [[ArrayBufferData]] internal slot nor a
        //    [[Detached]] internal slot, then throw a "DataCloneError" DOMException.
        //    An interface object that is already detached is not transferable either.
        let entry = if let Some(buffer) = buffer {
            // 2. If IsSharedArrayBuffer(transferable) is true, then throw a "DataCloneError".
            if buffer.is_shared_array_buffer() {
                return Err(
                    serializer.data_clone_error("A SharedArrayBuffer cannot be transferred")
                );
            }

            buffers.push(buffer);
            PendingTransfer::ArrayBuffer(buffers.len() - 1)
        } else if let Some(interface) = raw
            .is_object()
            .then(|| crate::values::Object::from_raw(ctx, raw.as_object()))
            .map(|object| shared::Transferable::find(ctx, &object))
            .transpose()?
            .flatten()
        {
            objects.push(raw.as_object());
            PendingTransfer::Interface(objects.len() - 1, interface)
        } else {
            return Err(serializer.data_clone_error(&format!(
                "Value at index {index} does not have a transferable type"
            )));
        };

        // 3. If memory[transferable] exists, then throw a "DataCloneError" DOMException.
        if serializer.memory.contains(raw) {
            return Err(serializer
                .data_clone_error("The transfer list contains the same object more than once"));
        }

        // 4. Set memory[transferable] to { [[Type]]: an uninitialized value }.
        serializer.memory.insert(raw);
        pending.push(entry);
    }

    // 3. Let serialized be ? StructuredSerializeInternal(value, false, memory).
    serializer.serialize(value.raw())?;

    // 5. For each transferable of transferList:
    let mut transferred = Vec::with_capacity(pending.len());

    for entry in pending {
        let holder = match entry {
            PendingTransfer::ArrayBuffer(position) => {
                let buffer = buffers.values()[position];

                // 1. If IsDetachedBuffer(transferable) is true, then throw a "DataCloneError".
                if buffer.is_detached() {
                    return Err(
                        serializer.data_clone_error("A detached ArrayBuffer cannot be transferred")
                    );
                }

                // 4. Set dataHolder.[[ArrayBufferData]], [[ArrayBufferByteLength]], and
                //    [[ArrayBufferMaxByteLength]] for a resizable buffer, then
                //    perform ? DetachArrayBuffer(transferable).
                let max_byte_length = (!buffer.is_fixed_length()).then(|| buffer.max_byte_length());
                let block = buffer
                    .detach_and_take_data_block(ctx.vm())
                    .map_err(|thrown| Error::from_throw(ctx, thrown))?;

                TransferDataHolder::ArrayBuffer {
                    block,
                    max_byte_length,
                }
            }
            // 3. Otherwise, perform the transfer steps of the interface, which detach the
            //    object.
            PendingTransfer::Interface(position, interface) => {
                let object = crate::values::Object::from_raw(ctx, objects.values()[position]);

                TransferDataHolder::Interface(interface.transfer(ctx, &object)?)
            }
        };

        transferred.push(holder);
    }

    Ok(SerializedTransfer {
        ctx,
        record: serializer.record.into_bytes(),
        shared_buffers: serializer.shared_buffers,
        platform_objects: serializer.platform_objects,
        carried: serializer.carried,
        transferred,
    })
}

/// Serialize an ECMAScript value into an owned, VM-independent message record, for a
/// message that leaves the process. Shared memory and platform objects cannot be sent.
pub fn serialize_message(value: &Value<'_>) -> Result<Vec<u8>> {
    let ctx = value.ctx();
    let mut serializer = Serializer::new(ctx, true)?;
    serializer.serialize(value.raw())?;
    if !serializer.carried.is_empty() || !serializer.platform_objects.values().is_empty() {
        return Err(serializer.data_clone_error("This value cannot be sent to another process"));
    }
    Ok(serializer.record.into_bytes())
}

/// Reconstruct a message from [`serialize_message`] on the receiving VM's owning thread.
pub fn deserialize_message<'js>(ctx: Ctx<'js>, record: &[u8]) -> Result<Value<'js>> {
    deserialize_agent_record(ctx, record, &[])
}

/// A message for another runtime of this process. It names the shared memory and the
/// shared objects of its value, and keeps them alive until it is dropped.
pub struct AgentMessage {
    record: Vec<u8>,
    carried: Vec<Carried>,
}

impl AgentMessage {
    /// Whether the message shares memory or objects with its sender.
    pub fn is_shared(&self) -> bool {
        !self.carried.is_empty()
    }
}

/// Serialize an ECMAScript value for another runtime of this process. SharedArrayBuffer
/// objects and the objects of [`SharedInterface`]s are shared with the receiver.
pub fn serialize_agent_message(value: &Value<'_>) -> Result<AgentMessage> {
    let ctx = value.ctx();
    let mut serializer = Serializer::new(ctx, true)?;
    serializer.serialize(value.raw())?;
    if !serializer.platform_objects.values().is_empty() {
        return Err(serializer.data_clone_error("This value cannot yet be sent between runtimes"));
    }
    Ok(AgentMessage {
        record: serializer.record.into_bytes(),
        carried: serializer.carried,
    })
}

/// Reconstruct an [`AgentMessage`] on the receiving VM's owning thread. A message can be
/// deserialized more than once, as a broadcast is.
pub fn deserialize_agent_message<'js>(ctx: Ctx<'js>, message: &AgentMessage) -> Result<Value<'js>> {
    deserialize_agent_record(ctx, &message.record, &message.carried)
}

fn deserialize_agent_record<'js>(
    ctx: Ctx<'js>,
    record: &[u8],
    carried: &[Carried],
) -> Result<Value<'js>> {
    let shared = MarkedVec::new(ctx.vm());
    let platform = MarkedVec::new(ctx.vm());
    let mut deserializer = Deserializer::new(ctx, record, &shared, &platform, carried, true)?;
    let value = deserializer.deserialize()?;
    if !deserializer.reader.is_at_end() {
        return Err(deserializer.malformed());
    }
    Ok(Value::from_raw(ctx, value))
}

/// StructuredDeserializeWithTransfer in the current realm. Returns the deserialized value.
pub fn deserialize_with_transfer<'js>(serialized: SerializedTransfer<'js>) -> Result<Value<'js>> {
    let SerializedTransfer {
        ctx,
        record,
        shared_buffers,
        platform_objects,
        carried,
        transferred,
    } = serialized;
    let mut deserializer = Deserializer::new(
        ctx,
        &record,
        &shared_buffers,
        &platform_objects,
        &carried,
        false,
    )?;
    let vm = ctx.vm();

    // 5. For each transferDataHolder of serializeWithTransferResult.[[TransferDataHolders]]:
    for holder in transferred {
        let value = match holder {
            TransferDataHolder::ArrayBuffer {
                block,
                max_byte_length,
            } => {
                // 2. Set value to a new ArrayBuffer object in targetRealm whose
                //    [[ArrayBufferData]] is transferDataHolder.[[ArrayBufferData]].
                let buffer = ArrayBuffer::create_from_data_block(vm, deserializer.realm, block);

                // 3. A resizable buffer also keeps its [[ArrayBufferMaxByteLength]].
                if let Some(max_byte_length) = max_byte_length {
                    buffer.set_max_byte_length(max_byte_length);
                }

                api::Value::from_object(buffer)
            }
            // 3. Otherwise, perform the transfer-receiving steps of the interface.
            TransferDataHolder::Interface(carried) => shared::revive_object(ctx, &carried)?
                .ok_or_else(|| {
                    deserializer
                        .data_clone_error("This object cannot be transferred to this runtime")
                })?
                .raw(),
        };

        // 5. Set memory[transferDataHolder] to value.
        deserializer.memory.push(value);
    }

    // 6. Let deserialized be ? StructuredDeserialize(serialized, targetRealm, memory).
    let value = deserializer.deserialize()?;

    if !deserializer.reader.is_at_end() {
        return Err(deserializer.malformed());
    }

    Ok(Value::from_raw(ctx, value))
}

/// A "DataCloneError" `DOMException`, or an `Error` when core has not registered the
/// interface, which only happens before bootstrap.
/// A deserialized value, and whether its contents still follow in the record.
enum Shallow {
    /// A primitive, a reference to an earlier value, or a value read completely.
    Done(api::Value),
    /// A new value, which `deserialize` records and fills.
    Created(api::Value),
}

fn data_clone_error(
    ctx: Ctx<'_>,
    interfaces: Option<DomExceptionInterfaces>,
    message: &str,
) -> Error {
    let Some(interfaces) = interfaces else {
        return Error::message(format!("DataCloneError: {message}"));
    };
    let vm = ctx.vm();
    let arguments = [
        api::Value::from_string(PrimitiveString::create_from_utf8(vm, message)),
        api::Value::from_string(PrimitiveString::create_from_utf8(vm, "DataCloneError")),
    ];

    match api::construct(vm, interfaces.dom_exception, &arguments, None) {
        Ok(exception) => Error::throw(Value::from_raw(ctx, api::Value::from_object(exception))),
        Err(thrown) => Error::from_throw(ctx, thrown),
    }
}

/// A "DataCloneError" `DOMException`, for extensions whose objects cannot be cloned.
pub fn data_clone_exception(ctx: Ctx<'_>, message: &str) -> Error {
    let interfaces = HostState::get(ctx.vm())
        .ok()
        .and_then(|state| state.dom_exception.get());

    data_clone_error(ctx, interfaces, message)
}

fn stack_overflow(ctx: Ctx<'_>) -> Error {
    let thrown = ctx
        .vm()
        .throw_completion::<()>(
            ErrorKind::InternalError,
            ErrorType::CallStackSizeExceeded,
            &[],
        )
        .err();

    match thrown {
        Some(thrown) => Error::from_throw(ctx, thrown),
        None => Error::range_error("Maximum call stack size exceeded"),
    }
}

/// The fields of a `DOMException` or `QuotaExceededError` instance.
struct DomExceptionFields {
    name: Gc<PrimitiveString>,
    message: Gc<PrimitiveString>,
    /// `Some` for a `QuotaExceededError`, with its quota and requested values.
    quota: Option<(Option<f64>, Option<f64>)>,
}

/// The internal slots of a `DOMException`, when `object` is one. They are a plain object
/// that core creates, so reading its own data properties runs no user code.
fn dom_exception_fields(
    vm: &Vm,
    interfaces: DomExceptionInterfaces,
    object: Gc<Object>,
) -> Option<DomExceptionFields> {
    let fields = interfaces.fields.weak_map_get(object.upcast())?;

    if !fields.is_object() {
        return None;
    }

    let fields = fields.as_object();
    let own = |name: &str| -> Option<api::Value> {
        let descriptor = fields
            .internal_get_own_property(vm, &PropertyKey::from_utf8(name))
            .ok()??;

        descriptor
            .is_data_descriptor()
            .then_some(descriptor.value)
            .flatten()
    };
    let string = |name: &str| {
        own(name)
            .filter(|value| value.is_string())
            .map(|value| value.as_string())
    };
    let number = |value: api::Value| value.is_number().then(|| value.as_f64());

    let quota = own("quota").map(|quota| {
        let requested = own("requested").and_then(number);

        (number(quota), requested)
    });

    Some(DomExceptionFields {
        name: string("name")?,
        message: string("message")?,
        quota,
    })
}

/// Positions of the values already serialized. Values are keyed by their bits, which are
/// stable because cells do not move, and kept alive by the marked list.
struct SerializationMemory<'js> {
    values: MarkedVec<'js, api::Value>,
    positions: HashMap<u64, u32>,
}

impl<'js> SerializationMemory<'js> {
    fn new(vm: &'js Vm) -> Self {
        Self {
            values: MarkedVec::new(vm),
            positions: HashMap::new(),
        }
    }

    fn get(&self, value: api::Value) -> Option<u32> {
        self.positions.get(&value.to_raw()).copied()
    }

    fn contains(&self, value: api::Value) -> bool {
        self.positions.contains_key(&value.to_raw())
    }

    fn insert(&mut self, value: api::Value) {
        let position = self.values.len() as u32;

        if self.positions.insert(value.to_raw(), position).is_none() {
            self.values.push(value);
        }
    }
}

struct Serializer<'js> {
    ctx: Ctx<'js>,
    vm: &'js Vm,
    record: Writer,
    memory: SerializationMemory<'js>,
    shared_buffers: MarkedVec<'js, Gc<ArrayBuffer>>,
    platform_objects: MarkedVec<'js, Gc<Object>>,
    /// The shared state that the record names beside its bytes.
    carried: Vec<Carried>,
    /// Whether the record goes to another runtime, which cannot use the buffers in
    /// `shared_buffers` and so gets their shared state instead.
    between_runtimes: bool,
    dom_exception: Option<DomExceptionInterfaces>,
}

/// The serializable interfaces of a runtime. `instances` is a WeakMap from each instance to
/// the index of its interface in `deserializers`.
struct SerializableInterfaces {
    instances: crate::values::Persistent,
    deserializers: Vec<crate::values::Persistent>,
}

fn serializable_instances<'js>(ctx: Ctx<'js>) -> Result<Gc<api::WeakMap>> {
    let map = crate::state::with_state(ctx, |state| {
        if !state.contains::<SerializableInterfaces>()? {
            let map = api::WeakMap::create(ctx.vm(), ctx.realm()?);
            let map = crate::values::Object::from_raw(ctx, map.upcast());

            state.insert(SerializableInterfaces {
                instances: crate::values::Persistent::save(map.as_value()),
                deserializers: Vec::new(),
            })?;
        }

        state
            .get::<SerializableInterfaces>()?
            .instances
            .restore::<crate::values::Object<'_>>(ctx)
    })?;

    map.raw()
        .downcast::<api::WeakMap>()
        .ok_or_else(|| Error::message("Invalid serializable object registry"))
}

/// Register a serializable platform interface of an extension and return its identifier.
///
/// Structured serialization records instances that [`mark_serializable`] marked with this
/// identifier. Deserialization calls `deserialize` with the original instance and uses
/// its result as the copy. Records never leave their runtime, so the interface must only
/// copy state that cannot change, such as the bytes and type of a `Blob`.
pub fn register_serializable(deserialize: crate::values::Function<'_>) -> Result<u32> {
    let ctx = deserialize.ctx();

    serializable_instances(ctx)?;
    crate::state::with_state(ctx, |state| {
        let mut interfaces = state.get_mut::<SerializableInterfaces>()?;
        let identifier = u32::try_from(interfaces.deserializers.len())
            .map_err(|_| Error::range_error("Too many serializable interfaces"))?;

        interfaces
            .deserializers
            .push(crate::values::Persistent::save(deserialize.as_value()));

        Ok(identifier)
    })
}

/// Mark `object` as an instance of the serializable interface `identifier`. The mark is an
/// internal brand, so changing the object's prototype does not remove it.
pub fn mark_serializable(object: crate::values::Object<'_>, identifier: u32) -> Result<()> {
    let map = serializable_instances(object.ctx())?;

    map.weak_map_set(
        object.ctx().vm(),
        object.raw().upcast(),
        api::Value::from_i32(identifier as i32),
    );

    Ok(())
}

fn serializable_interface(ctx: Ctx<'_>, object: Gc<Object>) -> Result<Option<u32>> {
    let registered =
        crate::state::with_state(ctx, |state| state.contains::<SerializableInterfaces>())?;

    if !registered {
        return Ok(None);
    }

    let identifier = serializable_instances(ctx)?.weak_map_get(object.upcast());

    Ok(identifier
        .filter(|value| value.is_number())
        .map(|value| value.as_f64() as u32))
}

fn serializable_deserializer<'js>(
    ctx: Ctx<'js>,
    identifier: u32,
) -> Result<crate::values::Persistent> {
    crate::state::with_state(ctx, |state| {
        state
            .get::<SerializableInterfaces>()?
            .deserializers
            .get(identifier as usize)
            .cloned()
            .ok_or_else(|| Error::message("Unknown serializable interface"))
    })
}

struct UncloneableObjects(crate::values::Persistent);

/// Mark an extension's platform object as ineligible for structured cloning.
/// The registry holds weak keys and belongs to the object's runtime. Changing the
/// object's prototype or @@toStringTag cannot remove this internal brand.
pub fn mark_uncloneable(object: crate::values::Object<'_>) -> Result<()> {
    let ctx = object.ctx();
    let registry = crate::state::with_state(ctx, |state| {
        if !state.contains::<UncloneableObjects>()? {
            let map = api::WeakMap::create(ctx.vm(), ctx.realm()?);
            let map = crate::values::Object::from_raw(ctx, map.upcast());

            state.insert(UncloneableObjects(crate::values::Persistent::save(
                map.as_value(),
            )))?;
        }

        Ok(state.get::<UncloneableObjects>()?.0.clone())
    })?;
    let map = registry
        .restore::<crate::values::Object<'_>>(ctx)?
        .raw()
        .downcast::<api::WeakMap>()
        .ok_or_else(|| Error::message("Invalid platform object registry"))?;

    map.weak_map_set(ctx.vm(), object.raw().upcast(), api::Value::UNDEFINED);

    Ok(())
}

fn is_uncloneable(ctx: Ctx<'_>, object: Gc<Object>) -> Result<bool> {
    crate::state::with_state(ctx, |state| {
        if !state.contains::<UncloneableObjects>()? {
            return Ok(false);
        }

        let registry = state
            .get::<UncloneableObjects>()?
            .0
            .restore::<crate::values::Object<'_>>(ctx)?;
        let map = registry
            .raw()
            .downcast::<api::WeakMap>()
            .ok_or_else(|| Error::message("Invalid platform object registry"))?;

        Ok(map.weak_map_has(object.upcast()))
    })
}

impl<'js> Serializer<'js> {
    fn new(ctx: Ctx<'js>, between_runtimes: bool) -> Result<Self> {
        let vm = ctx.vm();

        Ok(Self {
            ctx,
            vm,
            record: Writer::default(),
            memory: SerializationMemory::new(vm),
            shared_buffers: MarkedVec::new(vm),
            platform_objects: MarkedVec::new(vm),
            carried: Vec::new(),
            between_runtimes,
            dom_exception: HostState::get(vm)?.dom_exception.get(),
        })
    }

    fn data_clone_error(&self, message: &str) -> Error {
        data_clone_error(self.ctx, self.dom_exception, message)
    }

    fn thrown(&self, thrown: Throw) -> Error {
        Error::from_throw(self.ctx, thrown)
    }

    fn tag(&mut self, tag: Tag) {
        self.record.u8(tag as u8);
    }

    /// Carry shared state beside the record, and return its position there.
    fn carry(&mut self, carried: Carried) -> Result<u32> {
        let index = u32::try_from(self.carried.len())
            .map_err(|_| self.data_clone_error("Too many shared objects"))?;

        self.carried.push(carried);

        Ok(index)
    }

    // https://html.spec.whatwg.org/multipage/structured-data.html#structuredserializeinternal
    fn serialize(&mut self, value: api::Value) -> Result<()> {
        if self.vm.did_reach_stack_space_limit() {
            return Err(stack_overflow(self.ctx));
        }

        // 2. If memory[value] exists, then return memory[value].
        if let Some(position) = self.memory.get(value) {
            self.tag(Tag::Reference);
            self.record.u32(position);

            return Ok(());
        }

        // 5. If value is undefined, null, a Boolean, a Number, a BigInt, or a String, then
        //    return { [[Type]]: "primitive", [[Value]]: value }.
        if value.is_undefined() {
            self.tag(Tag::Undefined);
        } else if value.is_null() {
            self.tag(Tag::Null);
        } else if value.is_boolean() {
            self.tag(if value.as_bool() {
                Tag::True
            } else {
                Tag::False
            });
        } else if value.is_int32() {
            self.tag(Tag::Int32);
            self.record.i32(value.as_i32());
        } else if value.is_number() {
            self.tag(Tag::Number);
            self.record.f64(value.as_f64());
        } else if value.is_bigint() {
            self.tag(Tag::BigInt);
            self.record.big_int(&value.as_bigint());
        } else if value.is_string() {
            self.tag(Tag::String);
            self.record.string(&value.as_string());
        }
        // 6. If value is a Symbol, then throw a "DataCloneError" DOMException.
        else if value.is_symbol() {
            return Err(self.data_clone_error("Symbol values cannot be cloned"));
        } else {
            return self.serialize_object(value);
        }

        Ok(())
    }

    fn serialize_object(&mut self, value: api::Value) -> Result<()> {
        let object = value.as_object();
        let mut deep = false;
        let mut cause = None;

        // 8. If value has a [[BooleanData]] internal slot:
        if let Some(boolean) = object.downcast::<BooleanObject>() {
            self.tag(Tag::BooleanObject);
            self.record.bool(boolean.boolean());
        }
        // 9. Otherwise, if value has a [[NumberData]] internal slot:
        else if let Some(number) = object.downcast::<NumberObject>() {
            self.tag(Tag::NumberObject);
            self.record.f64(number.number());
        }
        // 10. Otherwise, if value has a [[BigIntData]] internal slot:
        else if let Some(big_int) = object.downcast::<BigIntObject>() {
            self.tag(Tag::BigIntObject);
            self.record.big_int(&big_int.bigint());
        }
        // 11. Otherwise, if value has a [[StringData]] internal slot:
        else if let Some(string) = object.downcast::<StringObject>() {
            self.tag(Tag::StringObject);
            self.record.string(&string.primitive_string());
        }
        // 12. Otherwise, if value has a [[DateValue]] internal slot:
        else if let Some(date) = object.downcast::<Date>() {
            self.tag(Tag::Date);
            self.record.f64(date.date_value());
        }
        // 13. Otherwise, if value has a [[RegExpMatcher]] internal slot, record its
        //     [[OriginalSource]] and [[OriginalFlags]].
        else if let Some(regexp) = object.downcast::<RegExpObject>() {
            self.tag(Tag::RegExp);
            self.record.utf16_string(&regexp.pattern());
            self.record.utf16_string(&regexp.flags());
        }
        // 14. Otherwise, if value has an [[ArrayBufferData]] internal slot:
        else if let Some(buffer) = object.downcast::<ArrayBuffer>() {
            self.serialize_array_buffer(buffer)?;
        }
        // 15. Otherwise, if value has a [[ViewedArrayBuffer]] internal slot:
        else if let Some(view) = object.downcast::<TypedArrayBase>() {
            self.serialize_view(View::TypedArray(view))?;
        } else if let Some(view) = object.downcast::<DataView>() {
            self.serialize_view(View::DataView(view))?;
        }
        // 16. Otherwise, if value has a [[MapData]] internal slot:
        else if object.downcast::<Map>().is_some() {
            self.tag(Tag::Map);
            deep = true;
        }
        // 17. Otherwise, if value has a [[SetData]] internal slot:
        else if object.downcast::<Set>().is_some() {
            self.tag(Tag::Set);
            deep = true;
        }
        // 20. Otherwise, if value is a platform object that is a serializable object.
        // NB: DOMException instances also have [[ErrorData]], so they are recognized before
        //     step 18, which excludes platform objects.
        else if let Some(fields) = self
            .dom_exception
            .filter(|_| object.downcast::<api::Error>().is_some())
            .and_then(|interfaces| dom_exception_fields(self.vm, interfaces, object))
        {
            self.serialize_dom_exception(&fields);
        }
        // 18. Otherwise, if value has an [[ErrorData]] internal slot and value is not a
        //     platform object:
        else if object.downcast::<api::Error>().is_some() {
            cause = self.serialize_error(object)?;
            deep = true;
        }
        // 19. Otherwise, if value is an Array exotic object:
        else if object.downcast::<Array>().is_some() {
            // 1. Let valueLenDescriptor be ? OrdinaryGetOwnProperty(value, "length").
            // NB: LibJS arrays have no ordinary "length" property, and reading it runs no code.
            let length = length_of_array_like(self.vm, &object).must();

            self.tag(Tag::Array);
            self.record.u64(length);
            deep = true;
        }
        // 22. Otherwise, if IsCallable(value) is true, then throw a "DataCloneError".
        else if value.is_function() {
            return Err(self.data_clone_error("Functions cannot be cloned"));
        }
        // 20. Otherwise, if value is a platform object that is a serializable object, record
        //     the instance. Its interface copies the immutable state when deserializing.
        else if let Some(identifier) = serializable_interface(self.ctx, object)? {
            self.tag(Tag::PlatformObject);
            self.record.u32(identifier);
            self.record.usize(self.platform_objects.len());
            self.platform_objects.push(object);
        }
        // An object of an extension that shares its state, such as WebAssembly.Module.
        else if let Some(carried) =
            shared::share_object(self.ctx, &crate::values::Object::from_raw(self.ctx, object))?
        {
            let index = self.carry(carried)?;

            self.tag(Tag::SharedObject);
            self.record.u32(index);
        }
        // 21, 23, 24. Platform objects, objects with other internal slots, and exotic objects
        //     cannot be cloned.
        // NB: LibJS reports every exotic object but arrays and %Object.prototype% as having
        //     internal slots, including proxies, module namespaces, and arguments objects.
        else if object.is_platform_object()
            || object.has_internal_slots()
            || is_uncloneable(self.ctx, object)?
        {
            return Err(self.data_clone_error("Objects of this type cannot be cloned"));
        }
        // 25. Otherwise, set serialized to { [[Type]]: "Object", [[Properties]]: « » }.
        else {
            self.tag(Tag::Object);
            deep = true;
        }

        // 27. Set memory[value] to serialized.
        self.memory.insert(value);

        // 28. If deep is true:
        if deep {
            self.serialize_contents(object, cause)?;
        }

        Ok(())
    }

    /// The deep steps of maps, sets, errors, arrays, and ordinary objects.
    fn serialize_contents(&mut self, object: Gc<Object>, cause: Option<api::Value>) -> Result<()> {
        // 1. If value has a [[MapData]] internal slot:
        if let Some(map) = object.downcast::<Map>() {
            // 1-2. Copy the entries first, because serializing them can run code that
            //      changes the map.
            let entries = MarkedVec::with_capacity(self.vm, map.map_size() * 2);

            map.for_each_entry(|key, value| {
                entries.push(key);
                entries.push(value);
            });

            self.record.usize(entries.len() / 2);

            // 3. Serialize each key, then its value.
            for entry in entries.values().iter().copied() {
                self.serialize(entry)?;
            }

            return Ok(());
        }

        // 2. Otherwise, if value has a [[SetData]] internal slot:
        if let Some(set) = object.downcast::<Set>() {
            let entries = MarkedVec::with_capacity(self.vm, set.set_size());

            set.for_each_value(|value| entries.push(value));
            self.record.usize(entries.len());

            for entry in entries.values().iter().copied() {
                self.serialize(entry)?;
            }

            return Ok(());
        }

        // AD-HOC: An error's own "cause" data property, serialized as Ladybird and V8 do.
        //         https://github.com/whatwg/html/issues/11321
        if object.downcast::<api::Error>().is_some() {
            if let Some(cause) = cause {
                self.serialize(cause)?;
            }

            return Ok(());
        }

        // 4. Otherwise, for each key in ! EnumerableOwnProperties(value, key):
        let keys = object
            .enumerable_own_property_names(self.vm, PropertyKind::Key)
            .must();
        let count_position = self.record.reserve_u32();
        let mut count = 0_u32;

        for key in keys.values().iter().copied() {
            let property_key = PropertyKey::from_value(self.vm, key).must();

            // 1. If ! HasOwnProperty(value, key) is true:
            if !object.has_own_property(self.vm, &property_key).must() {
                continue;
            }

            // 1. Let inputValue be ? value.[[Get]](key, value).
            let input = object
                .get(self.vm, &property_key)
                .map_err(|thrown| self.thrown(thrown))?;

            // 2-3. Append { [[Key]]: key, [[Value]]: ? StructuredSerializeInternal(inputValue) }.
            self.record.string(&key.as_string());
            self.serialize(input)?;
            count += 1;
        }

        self.record.patch_u32(count_position, count);

        Ok(())
    }

    /// Step 18 of StructuredSerializeInternal. Returns the cause to serialize once the
    /// error is in the memory, so that an error can be its own cause.
    fn serialize_error(&mut self, object: Gc<Object>) -> Result<Option<api::Value>> {
        let vm = self.vm;

        // 1. Let name be ? Get(value, "name").
        let name = object
            .get(vm, &vm.names.name)
            .map_err(|thrown| self.thrown(thrown))?;

        // 2. If name is not one of the native error names, then set name to "Error".
        let error_type = if name.is_string() {
            let name = name.as_string().utf16_string();

            ERROR_TYPES
                .iter()
                .position(|(_, type_name)| name == Utf16String::from_utf8(type_name))
                .unwrap_or(0)
        } else {
            0
        };

        // 3. Let valueMessageDesc be ? value.[[GetOwnProperty]]("message").
        let message_descriptor = object
            .internal_get_own_property(vm, &vm.names.message)
            .map_err(|thrown| self.thrown(thrown))?;

        // 4. Let message be undefined if IsDataDescriptor(valueMessageDesc) is false, and
        //    ? ToString(valueMessageDesc.[[Value]]) otherwise.
        let message = match message_descriptor {
            Some(descriptor) if descriptor.is_data_descriptor() => Some(
                descriptor
                    .value
                    .unwrap_or(api::Value::UNDEFINED)
                    .to_utf16_string(vm)
                    .map_err(|thrown| self.thrown(thrown))?,
            ),
            _ => None,
        };

        // AD-HOC: The error's own "cause" data property, read after the message as Ladybird
        //         does. https://github.com/whatwg/html/issues/11321
        let cause_descriptor = object
            .internal_get_own_property(vm, &vm.names.cause)
            .map_err(|thrown| self.thrown(thrown))?;
        let cause = match cause_descriptor {
            Some(descriptor) if descriptor.is_data_descriptor() => {
                Some(descriptor.value.unwrap_or(api::Value::UNDEFINED))
            }
            _ => None,
        };

        // 5-6. Set serialized to { [[Type]]: "Error", [[Name]]: name, [[Message]]: message }.
        // NB: [[Stack]] is implementation-defined. The deserialized error has its own stack.
        self.tag(Tag::Error);
        self.record.u8(error_type as u8);
        self.record.bool(message.is_some());

        if let Some(message) = &message {
            self.record.utf16_string(message);
        }

        self.record.bool(cause.is_some());

        Ok(cause)
    }

    fn serialize_dom_exception(&mut self, fields: &DomExceptionFields) {
        match fields.quota {
            Some((quota, requested)) => {
                self.tag(Tag::QuotaExceededError);
                self.record.string(&fields.message);
                self.record.optional_f64(quota);
                self.record.optional_f64(requested);
            }
            None => {
                self.tag(Tag::DomException);
                self.record.string(&fields.name);
                self.record.string(&fields.message);
            }
        }
    }

    // Step 14 of StructuredSerializeInternal.
    fn serialize_array_buffer(&mut self, buffer: Gc<ArrayBuffer>) -> Result<()> {
        // 1. If IsSharedArrayBuffer(value) is true:
        if buffer.is_shared_array_buffer() {
            // 1. If the current settings object's cross-origin isolated capability is false,
            //    then throw a "DataCloneError" DOMException.
            // NB: Tuki has one agent and no cross-origin isolation, so shared memory never
            //     leaves the agent cluster. Node also clones SharedArrayBuffer objects.
            //
            // 2-3. Record [[ArrayBufferData]] by sharing the buffer. The deserialized buffer
            //      refers to the same memory.
            let tag = if buffer.is_fixed_length() {
                Tag::SharedArrayBuffer
            } else {
                Tag::GrowableSharedArrayBuffer
            };

            // Another runtime gets the shared bytes, which only fixed-length buffers and
            // those of extensions have outside of the heap that allocated them.
            if self.between_runtimes {
                let carried = shared::share_buffer(self.ctx, buffer)?.ok_or_else(|| {
                    self.data_clone_error(
                        "This SharedArrayBuffer cannot be shared with another thread",
                    )
                })?;
                let index = self.carry(carried)?;

                self.tag(tag);
                self.record.u32(index);

                return Ok(());
            }

            let index = u32::try_from(self.shared_buffers.len())
                .map_err(|_| self.data_clone_error("Too many SharedArrayBuffer objects"))?;

            self.tag(tag);
            self.record.u32(index);
            self.shared_buffers.push(buffer);

            return Ok(());
        }

        // 2. Otherwise:
        // 1. If IsDetachedBuffer(value) is true, then throw a "DataCloneError" DOMException.
        if buffer.is_detached() {
            return Err(self.data_clone_error("A detached ArrayBuffer cannot be cloned"));
        }

        // 2. Let size be value.[[ArrayBufferByteLength]].
        let size = buffer.byte_length();
        let resizable = !buffer.is_fixed_length();

        self.tag(if resizable {
            Tag::ResizableArrayBuffer
        } else {
            Tag::ArrayBuffer
        });

        // 3-4. Let dataCopy be ? CreateByteDataBlock(size), and copy the bytes into it.
        //      NOTE: This can throw a RangeError exception upon allocation failure.
        self.record
            .try_bytes_written_by(size, |destination| {
                buffer.copy_to_uninitialized(0, destination);
            })
            .map_err(|_| Error::range_error("Not enough memory to clone the ArrayBuffer"))?;

        // 5. A resizable buffer also records [[ArrayBufferMaxByteLength]].
        if resizable {
            self.record.usize(buffer.max_byte_length());
        }

        Ok(())
    }

    // Step 15 of StructuredSerializeInternal.
    fn serialize_view(&mut self, view: View) -> Result<()> {
        // 1. If IsArrayBufferViewOutOfBounds(value) is true, then throw a "DataCloneError".
        let out_of_bounds = match view {
            View::TypedArray(view) => is_typed_array_out_of_bounds(
                &make_typed_array_with_buffer_witness_record(&view, ArrayBufferOrder::SeqCst),
            ),
            View::DataView(view) => is_view_out_of_bounds(
                &make_data_view_with_buffer_witness_record(view, ArrayBufferOrder::SeqCst),
            ),
        };

        if out_of_bounds {
            return Err(self.data_clone_error("An out-of-bounds view cannot be cloned"));
        }

        // 2. Let buffer be the value of value's [[ViewedArrayBuffer]] internal slot.
        let buffer = match view {
            View::TypedArray(view) => view.viewed_array_buffer(),
            View::DataView(view) => view.viewed_array_buffer(),
        };

        self.tag(Tag::ArrayBufferView);

        // 3. Let bufferSerialized be ? StructuredSerializeInternal(buffer, forStorage, memory).
        self.serialize(api::Value::from_object(buffer))?;

        // 5-6. Record [[Constructor]], [[ByteLength]], [[ByteOffset]], and for typed arrays
        //      [[ArrayLength]].
        match view {
            View::DataView(view) => {
                self.record.u8(DATA_VIEW);
                self.byte_length(view.byte_length());
                self.record.usize(view.byte_offset());
            }
            View::TypedArray(view) => {
                let kind = TYPED_ARRAY_KINDS
                    .iter()
                    .position(|kind| *kind == view.kind())
                    .ok_or_else(|| self.data_clone_error("Unknown typed array type"))?;

                self.record.u8(kind as u8);
                self.byte_length(view.byte_length());
                self.record.usize(view.byte_offset());
                self.byte_length(view.array_length());
            }
        }

        Ok(())
    }

    /// A length that is either fixed or follows a resizable buffer.
    fn byte_length(&mut self, length: ByteLength) {
        self.record.bool(length.is_auto());

        if !length.is_auto() {
            self.record.usize(length.length());
        }
    }
}

#[derive(Clone, Copy)]
enum View {
    TypedArray(Gc<TypedArrayBase>),
    DataView(Gc<DataView>),
}

struct Deserializer<'a, 'js> {
    ctx: Ctx<'js>,
    vm: &'js Vm,
    realm: Gc<Realm>,
    reader: Reader<'a>,
    memory: MarkedVec<'js, api::Value>,
    shared_buffers: &'a MarkedVec<'js, Gc<ArrayBuffer>>,
    platform_objects: &'a MarkedVec<'js, Gc<Object>>,
    carried: &'a [Carried],
    /// Whether the record comes from another runtime, whose buffers are in `carried`.
    between_runtimes: bool,
    dom_exception: Option<DomExceptionInterfaces>,
}

impl<'a, 'js> Deserializer<'a, 'js> {
    fn new(
        ctx: Ctx<'js>,
        record: &'a [u8],
        shared_buffers: &'a MarkedVec<'js, Gc<ArrayBuffer>>,
        platform_objects: &'a MarkedVec<'js, Gc<Object>>,
        carried: &'a [Carried],
        between_runtimes: bool,
    ) -> Result<Self> {
        let vm = ctx.vm();

        Ok(Self {
            ctx,
            vm,
            realm: ctx.realm()?,
            reader: Reader::new(record),
            memory: MarkedVec::new(vm),
            shared_buffers,
            platform_objects,
            carried,
            between_runtimes,
            dom_exception: HostState::get(vm)?.dom_exception.get(),
        })
    }

    fn carried(&self, index: u32) -> Result<&'a Carried> {
        self.carried
            .get(index as usize)
            .ok_or_else(|| self.malformed())
    }

    fn data_clone_error(&self, message: &str) -> Error {
        data_clone_error(self.ctx, self.dom_exception, message)
    }

    fn malformed(&self) -> Error {
        self.data_clone_error("The serialized data is malformed")
    }

    fn thrown(&self, thrown: Throw) -> Error {
        Error::from_throw(self.ctx, thrown)
    }

    // https://html.spec.whatwg.org/multipage/structured-data.html#structureddeserialize
    fn deserialize(&mut self) -> Result<api::Value> {
        if self.vm.did_reach_stack_space_limit() {
            return Err(stack_overflow(self.ctx));
        }

        let raw_tag = self.reader.u8().map_err(|_| self.malformed())?;
        let tag = Tag::from_u8(raw_tag).ok_or_else(|| self.malformed())?;

        // 2. If memory[serialized] exists, then return memory[serialized].
        // 3. If serialized.[[Type]] is "primitive", then return serialized.[[Value]].
        let value = match self.deserialize_value(tag)? {
            Shallow::Done(value) => return Ok(value),
            Shallow::Created(value) => value,
        };

        // 24. Set memory[serialized] to value.
        self.memory.push(value);

        // 25. If deep is true:
        match tag {
            Tag::Map => self.map_entries(value.as_object())?,
            Tag::Set => self.set_entries(value.as_object())?,
            Tag::Array | Tag::Object => self.properties(value.as_object())?,
            _ => {}
        }

        // 26. Return value.
        Ok(value)
    }

    /// Steps 2-23 of StructuredDeserialize: everything but the contents of maps, sets,
    /// arrays and objects. Kept out of `deserialize`, which recurses for each nested
    /// value, so that its stack frame stays small in unoptimized builds too.
    #[inline(never)]
    fn deserialize_value(&mut self, tag: Tag) -> Result<Shallow> {
        let vm = self.vm;
        let realm = self.realm;
        let value = match tag {
            Tag::Reference => {
                let position = self.reader.u32().map_err(|_| self.malformed())?;

                return self
                    .memory
                    .get(position as usize)
                    .map(Shallow::Done)
                    .ok_or_else(|| self.malformed());
            }
            Tag::Undefined => return Ok(Shallow::Done(api::Value::UNDEFINED)),
            Tag::Null => return Ok(Shallow::Done(api::Value::NULL)),
            Tag::False => return Ok(Shallow::Done(api::Value::from_bool(false))),
            Tag::True => return Ok(Shallow::Done(api::Value::from_bool(true))),
            Tag::Int32 => {
                return Ok(Shallow::Done(api::Value::from_i32(
                    self.reader.i32().map_err(|_| self.malformed())?,
                )));
            }
            Tag::Number => {
                return Ok(Shallow::Done(api::Value::from_f64(
                    self.reader.f64().map_err(|_| self.malformed())?,
                )));
            }
            Tag::BigInt => {
                return Ok(Shallow::Done(api::Value::from_bigint(
                    self.reader.big_int(vm).map_err(|_| self.malformed())?,
                )));
            }
            Tag::String => {
                return Ok(Shallow::Done(api::Value::from_string(
                    self.reader.string(vm).map_err(|_| self.malformed())?,
                )));
            }

            // 7-12. Wrapper objects, dates, and regular expressions in targetRealm.
            Tag::BooleanObject => {
                let boolean = self.reader.bool().map_err(|_| self.malformed())?;

                api::Value::from_object(BooleanObject::create(vm, realm, boolean))
            }
            Tag::NumberObject => {
                let number = self.reader.f64().map_err(|_| self.malformed())?;

                api::Value::from_object(NumberObject::create(vm, realm, number))
            }
            Tag::BigIntObject => {
                let big_int = self.reader.big_int(vm).map_err(|_| self.malformed())?;

                api::Value::from_object(BigIntObject::create(vm, realm, big_int))
            }
            Tag::StringObject => {
                let string = self.reader.string(vm).map_err(|_| self.malformed())?;
                let prototype = realm.string_prototype(vm);

                api::Value::from_object(StringObject::create(vm, realm, string, prototype))
            }
            Tag::Date => {
                let time = self.reader.f64().map_err(|_| self.malformed())?;

                api::Value::from_object(Date::create(vm, realm, time))
            }
            Tag::RegExp => {
                let pattern = self.reader.string(vm).map_err(|_| self.malformed())?;
                let flags = self.reader.string(vm).map_err(|_| self.malformed())?;
                let regexp = regexp_create(
                    vm,
                    api::Value::from_string(pattern),
                    api::Value::from_string(flags),
                )
                .map_err(|_| self.malformed())?;

                api::Value::from_object(regexp)
            }

            // 13-16. Buffers.
            Tag::SharedArrayBuffer | Tag::GrowableSharedArrayBuffer if self.between_runtimes => {
                let index = self.reader.u32().map_err(|_| self.malformed())?;
                let growable = tag == Tag::GrowableSharedArrayBuffer;
                let buffer = shared::revive_buffer(self.ctx, self.carried(index)?, growable)?
                    .ok_or_else(|| self.data_clone_error("SharedArrayBuffer is out of reach"))?;

                api::Value::from_object(buffer)
            }
            Tag::SharedArrayBuffer | Tag::GrowableSharedArrayBuffer => {
                let index = self.reader.u32().map_err(|_| self.malformed())?;
                let source = self
                    .shared_buffers
                    .get(index as usize)
                    .ok_or_else(|| self.malformed())?;
                let growable = tag == Tag::GrowableSharedArrayBuffer;

                api::Value::from_object(self.shared_array_buffer(source, growable))
            }
            Tag::ArrayBuffer | Tag::ResizableArrayBuffer => self.array_buffer(tag)?,

            // 17. Otherwise, if serialized.[[Type]] is "ArrayBufferView":
            Tag::ArrayBufferView => self.array_buffer_view()?,

            // 18-21. Maps, sets, arrays, and objects, whose contents follow below.
            Tag::Map => api::Value::from_object(Map::create(vm, realm)),
            Tag::Set => api::Value::from_object(Set::create(vm, realm)),
            Tag::Array => {
                // 1-2. Set value to ! ArrayCreate(serialized.[[Length]], %Array.prototype%).
                let length = self.reader.u64().map_err(|_| self.malformed())?;
                let prototype = realm.intrinsics().array_prototype(vm);
                let array = Array::create(vm, realm, length, Some(prototype))
                    .map_err(|_| self.malformed())?;

                api::Value::from_object(array)
            }
            Tag::Object => {
                let prototype = realm.intrinsics().object_prototype(vm);

                api::Value::from_object(Object::create(vm, realm, Some(prototype)))
            }

            // 22. Otherwise, if serialized.[[Type]] is "Error":
            Tag::Error => return self.error().map(Shallow::Done),

            Tag::PlatformObject => {
                let value = self.platform_object()?;

                self.memory.push(value);

                return Ok(Shallow::Done(value));
            }

            Tag::SharedObject => {
                let index = self.reader.u32().map_err(|_| self.malformed())?;
                let value = shared::revive_object(self.ctx, self.carried(index)?)?
                    .ok_or_else(|| {
                        self.data_clone_error("This object cannot be deserialized in this runtime")
                    })?
                    .raw();

                self.memory.push(value);

                return Ok(Shallow::Done(value));
            }

            // 23. Platform objects. The interfaces create the instance from the fields.
            Tag::DomException | Tag::QuotaExceededError => {
                let value = self.dom_exception(tag)?;

                self.memory.push(value);

                return Ok(Shallow::Done(value));
            }
        };

        Ok(Shallow::Created(value))
    }

    fn map_entries(&mut self, object: Gc<Object>) -> Result<()> {
        let map = object.downcast::<Map>().ok_or_else(|| self.malformed())?;
        let count = self.reader.usize().map_err(|_| self.malformed())?;

        for _ in 0..count {
            let key = self.deserialize()?;
            let value = self.deserialize()?;

            map.map_set(self.vm, key, value);
        }

        Ok(())
    }

    fn set_entries(&mut self, object: Gc<Object>) -> Result<()> {
        let set = object.downcast::<Set>().ok_or_else(|| self.malformed())?;
        let count = self.reader.usize().map_err(|_| self.malformed())?;

        for _ in 0..count {
            let value = self.deserialize()?;

            set.set_add(self.vm, value);
        }

        Ok(())
    }

    fn properties(&mut self, object: Gc<Object>) -> Result<()> {
        let count = self.reader.u32().map_err(|_| self.malformed())?;

        for _ in 0..count {
            let key = self.reader.utf16_string().map_err(|_| self.malformed())?;
            let value = self.deserialize()?;

            // 2. Let result be ! CreateDataProperty(value, entry.[[Key]], deserializedValue).
            let created = object.create_data_property(
                self.vm,
                &PropertyKey::from_utf16_string(&key),
                value,
                None,
                None,
            );

            // 3. Assert: result is true.
            if !matches!(created, Ok(true)) {
                return Err(self.malformed());
            }
        }

        Ok(())
    }

    fn error(&mut self) -> Result<api::Value> {
        let vm = self.vm;

        // 1-7. Let prototype be the prototype of the error constructor that the name names.
        let error_type = self.reader.u8().map_err(|_| self.malformed())?;
        let (kind, _) = *ERROR_TYPES
            .get(usize::from(error_type))
            .ok_or_else(|| self.malformed())?;

        // 8. Let message be serialized.[[Message]].
        let message = if self.reader.bool().map_err(|_| self.malformed())? {
            Some(self.reader.utf16_string().map_err(|_| self.malformed())?)
        } else {
            None
        };
        let has_cause = self.reader.bool().map_err(|_| self.malformed())?;

        // 9. Set value to OrdinaryObjectCreate(prototype, « [[ErrorData]] »).
        let error = kind.create_without_message(vm, self.realm);

        // 10-11. If message is not undefined, then define a non-enumerable "message".
        if let Some(message) = message {
            error.set_message(vm, message);
        }

        let value = api::Value::from_object(error);

        self.memory.push(value);

        // AD-HOC: Define the cause once the error is in the memory, as a non-enumerable data
        //         property like the one the Error constructor creates.
        if has_cause {
            let cause = self.deserialize()?;

            error.create_non_enumerable_data_property_or_throw(vm, &vm.names.cause, cause);
        }

        Ok(value)
    }

    fn platform_object(&mut self) -> Result<api::Value> {
        let identifier = self.reader.u32().map_err(|_| self.malformed())?;
        let position = self.reader.usize().map_err(|_| self.malformed())?;
        let original = self
            .platform_objects
            .values()
            .get(position)
            .copied()
            .ok_or_else(|| self.malformed())?;
        let deserialize = serializable_deserializer(self.ctx, identifier)?;
        let function = deserialize.restore::<crate::values::Function<'js>>(self.ctx)?;
        let copy = function.call(
            self.ctx.undefined(),
            &[Value::from_raw(self.ctx, api::Value::from_object(original))],
        )?;

        Ok(copy.raw())
    }

    fn dom_exception(&mut self, tag: Tag) -> Result<api::Value> {
        let vm = self.vm;
        let interfaces = self.dom_exception.ok_or_else(|| self.malformed())?;

        // 2. If the interface is not exposed in targetRealm, then throw a "DataCloneError".
        // NB: Core always exposes these interfaces. Deleting the globals does not change the
        //     interface that the instance belongs to.
        let (constructor, arguments) = if tag == Tag::DomException {
            let name = self.reader.string(vm).map_err(|_| self.malformed())?;
            let message = self.reader.string(vm).map_err(|_| self.malformed())?;

            (
                interfaces.dom_exception,
                [
                    api::Value::from_string(message),
                    api::Value::from_string(name),
                ],
            )
        } else {
            let message = self.reader.string(vm).map_err(|_| self.malformed())?;
            let quota = self.reader.optional_f64().map_err(|_| self.malformed())?;
            let requested = self.reader.optional_f64().map_err(|_| self.malformed())?;

            // The options object has no prototype, so the constructor's reads of it cannot
            // reach properties that user code added to Object.prototype.
            let options = Object::create(vm, self.realm, None);

            for (name, value) in [("quota", quota), ("requested", requested)] {
                if let Some(value) = value {
                    options
                        .create_data_property_or_throw(
                            vm,
                            &PropertyKey::from_utf8(name),
                            api::Value::from_f64(value),
                        )
                        .map_err(|thrown| self.thrown(thrown))?;
                }
            }

            (
                interfaces.quota_exceeded_error,
                [
                    api::Value::from_string(message),
                    api::Value::from_object(options),
                ],
            )
        };

        // 3. Set value to a new instance of the interface, created in targetRealm, and
        //    perform its deserialization steps.
        let instance = api::construct(vm, constructor, &arguments, None)
            .map_err(|thrown| self.thrown(thrown))?;

        Ok(api::Value::from_object(instance))
    }

    fn array_buffer(&mut self, tag: Tag) -> Result<api::Value> {
        let bytes = self.reader.bytes().map_err(|_| self.malformed())?;
        let max_byte_length = if tag == Tag::ResizableArrayBuffer {
            Some(self.reader.usize().map_err(|_| self.malformed())?)
        } else {
            None
        };

        // 15-16. Set value to a new ArrayBuffer object in targetRealm. If this throws an
        //        exception, catch it, and then throw a "DataCloneError" DOMException.
        // NB: Creating a resizable buffer fails when its length exceeds its maximum.
        if max_byte_length.is_some_and(|max_byte_length| max_byte_length < bytes.len()) {
            return Err(self.malformed());
        }

        let buffer = ArrayBuffer::try_create_written_by(
            self.vm,
            self.realm,
            bytes.len(),
            ArrayBufferShared::No,
            |data| {
                for (byte, value) in data.iter_mut().zip(bytes) {
                    byte.write(*value);
                }

                bytes.len()
            },
        )
        .map_err(|_| self.data_clone_error("Not enough memory to create the ArrayBuffer"))?;

        if let Some(max_byte_length) = max_byte_length {
            buffer.set_max_byte_length(max_byte_length);
        }

        Ok(api::Value::from_object(buffer))
    }

    /// A new SharedArrayBuffer in targetRealm whose [[ArrayBufferData]] is the source's.
    fn shared_array_buffer(&self, source: Gc<ArrayBuffer>, growable: bool) -> Gc<ArrayBuffer> {
        let vm = self.vm;
        let buffer = match shared_data_block(source, growable) {
            Some(block) => ArrayBuffer::create_from_data_block(vm, self.realm, block),
            // A buffer of zero bytes has no storage to share.
            None => ArrayBuffer::create_from_bytes(vm, self.realm, &[], ArrayBufferShared::Yes),
        };

        // A growable buffer keeps its [[ArrayBufferMaxByteLength]].
        if growable {
            buffer.set_max_byte_length(source.max_byte_length());
        }

        buffer
    }

    fn array_buffer_view(&mut self) -> Result<api::Value> {
        let vm = self.vm;

        // 1. Let deserializedArrayBuffer be ? StructuredDeserialize(
        //    serialized.[[ArrayBufferSerialized]], targetRealm, memory).
        let buffer = self.deserialize()?;
        let buffer = buffer
            .is_object()
            .then(|| buffer.as_object().downcast::<ArrayBuffer>())
            .flatten()
            .ok_or_else(|| self.malformed())?;

        let constructor = self.reader.u8().map_err(|_| self.malformed())?;
        let byte_length = self.read_byte_length()?;
        let byte_offset = self.reader.usize().map_err(|_| self.malformed())?;

        let fits = |length: ByteLength, element_size: usize| -> bool {
            if length.is_auto() {
                return !buffer.is_fixed_length() && byte_offset <= buffer.byte_length();
            }

            length
                .length()
                .checked_mul(element_size)
                .and_then(|end| end.checked_add(byte_offset))
                .is_some_and(|end| end <= buffer.byte_length())
        };

        // 2. If serialized.[[Constructor]] is "DataView", then set value to a new DataView.
        if constructor == DATA_VIEW {
            if !fits(byte_length, 1) {
                return Err(self.malformed());
            }

            let view = DataView::create(vm, self.realm, buffer, byte_length, byte_offset);

            return Ok(api::Value::from_object(view));
        }

        // 3. Otherwise, set value to a new typed array object using the constructor given
        //    by serialized.[[Constructor]].
        let kind = *TYPED_ARRAY_KINDS
            .get(usize::from(constructor))
            .ok_or_else(|| self.malformed())?;
        let array_length = self.read_byte_length()?;
        let element_size = kind.element_type().size();

        // Reject combinations that a real typed array cannot have.
        let mut consistent = byte_length.is_auto() == array_length.is_auto()
            && byte_offset.is_multiple_of(element_size);

        if consistent && !array_length.is_auto() {
            consistent =
                array_length.length().checked_mul(element_size) == Some(byte_length.length());
        }

        if !consistent || !fits(array_length, element_size) {
            return Err(self.malformed());
        }

        let view = TypedArrayBase::create_from_slots(
            vm,
            self.realm,
            kind,
            buffer,
            array_length,
            byte_length,
            byte_offset,
        );

        Ok(api::Value::from_object(view))
    }

    fn read_byte_length(&mut self) -> Result<ByteLength> {
        if self.reader.bool().map_err(|_| self.malformed())? {
            return Ok(ByteLength::auto_());
        }

        Ok(ByteLength::from(
            self.reader.usize().map_err(|_| self.malformed())?,
        ))
    }
}

/// A data block that refers to the memory of the shared `source` buffer, or `None` when
/// the buffer has no memory to share. A fixed-length alias keeps the source's current
/// length, and a growable one follows the source's length.
fn shared_data_block(source: Gc<ArrayBuffer>, growable: bool) -> Option<DataBlock> {
    let fixed_byte_length = (!growable).then(|| source.byte_length());

    source.with_data_block(|block| match &block.byte_buffer {
        // Refer to the owner of external memory rather than to the buffer that aliases it.
        DataBlockStorage::External(external) => Some(DataBlock::external(
            ExternalPrimitiveStorage::new(
                foreign_cell_slot(external.owner()),
                external.handle(),
                fixed_byte_length,
            ),
            ArrayBufferShared::Yes,
        )),
        DataBlockStorage::Shared(store) => Some(DataBlock::shared(store.clone())),
        DataBlockStorage::Owned(owned) => {
            if owned.handle() == GC_PRIMITIVE_STORAGE_NULL_HANDLE {
                return None;
            }

            let owner = std::ptr::NonNull::new(source.as_ptr().cast())?;

            Some(DataBlock::external(
                ExternalPrimitiveStorage::new(
                    foreign_cell_slot(owner),
                    owned.handle(),
                    fixed_byte_length,
                ),
                ArrayBufferShared::Yes,
            ))
        }
        DataBlockStorage::Empty => None,
    })
}

fn foreign_cell_slot(cell: std::ptr::NonNull<std::ffi::c_void>) -> ForeignCellSlot {
    let slot = ForeignCellSlot::empty();

    // SAFETY: `cell` is the source buffer, or the owner of the external memory it refers to,
    // which are live cells of this runtime's heap. The slot traces the cell, which keeps the
    // shared memory alive for as long as the new buffer refers to it.
    unsafe { slot.set(Some(cell)) };

    slot
}

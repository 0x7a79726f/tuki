use tuki_core::{
    op,
    structured_data::{deserialize_with_transfer, serialize_with_transfer},
    values::{Array, Ctx, Object, Opt, Result, Value, Values},
};

/// Clone `value`, transferring the `ArrayBuffer` objects of `transfer`, which the caller
/// has already converted to a list of objects.
#[op]
pub fn structured_clone<'js>(
    ctx: Ctx<'js>,
    value: Value<'js>,
    transfer: Opt<Object<'js>>,
) -> Result<Value<'js>> {
    let transfer_list = Values::new(ctx);

    if let Some(list) = transfer.0 {
        let length = Array::length(&list)?;

        for index in 0..length {
            let index = u32::try_from(index)
                .map_err(|_| tuki_core::values::Error::range_error("Transfer list is too long"))?;

            transfer_list.push(list.get_index(index)?)?;
        }
    }

    let serialized = serialize_with_transfer(&value, &transfer_list)?;

    deserialize_with_transfer(serialized)
}

import { create, log, stringify, StringConstructor } from './intrinsics.mjs';

export const prefix = '@@TUKI_TEST@@';

export function emit(type, fields) {
    const record = create(null);
    record.type = type;
    // Known fields only. Do not serialize objects controlled by test callbacks.
    record.id = fields.id;
    record.name = fields.name;
    record.status = fields.status;
    record.reason = fields.reason;
    record.error = fields.error;
    record.count = fields.count;
    record.selected = fields.selected;
    log(prefix + stringify(record));
}

export function diagnostic(error) {
    try {
        return StringConstructor(error?.stack ?? error);
    } catch {
        return 'Thrown value could not be inspected';
    }
}

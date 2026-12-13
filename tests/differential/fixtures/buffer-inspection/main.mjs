import buffer, { Buffer } from 'node:buffer';
import { inspect } from 'node:util';
const bytes = Buffer.from([0, 127, 128, 255]);
const opts = { colors: false };
console.log(bytes);
console.log(Buffer.alloc(0));
console.log({ data: bytes });
console.log([bytes]);
console.log(bytes.subarray(1, 3));
console.log(bytes.inspect());
console.log(Buffer.prototype.inspect === Buffer.prototype[inspect.custom]);
console.log(inspect(bytes, { ...opts, customInspect: false }));
console.log(inspect(new Uint8Array(bytes), opts));
console.log(inspect(new Uint8Array(bytes), { ...opts, maxArrayLength: 1 }));
const prev = buffer.INSPECT_MAX_BYTES;
try {
    buffer.INSPECT_MAX_BYTES = 2;
    console.log(bytes.inspect());
    console.log(inspect(bytes, opts));
    buffer.INSPECT_MAX_BYTES = 0;
    console.log(bytes.inspect());
} finally {
    buffer.INSPECT_MAX_BYTES = prev;
}

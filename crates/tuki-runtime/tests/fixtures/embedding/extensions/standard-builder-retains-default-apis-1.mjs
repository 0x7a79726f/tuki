assert(typeof console.log === 'function');
assert(typeof TextEncoder === 'function');
assert(typeof setTimeout === 'function');

const { Buffer } = await import('buffer');
const fs = await import('node:fs');

assert(Buffer.from('standard').toString() === 'standard');
assert(typeof fs.readFile === 'function');

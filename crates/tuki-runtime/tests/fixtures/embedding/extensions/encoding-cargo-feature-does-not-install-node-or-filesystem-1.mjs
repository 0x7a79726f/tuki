assert(new TextEncoder().encode('A')[0] === 65);
assert(!('console' in globalThis));
assert(!('setTimeout' in globalThis));

let unavailable = false;

try {
    await import('node:buffer');
} catch {
    unavailable = true;
}

assert(unavailable);

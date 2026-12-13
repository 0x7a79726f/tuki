# WebAssembly

The optional `wasm` runtime feature installs the global WebAssembly API and
is included in the standard runtime. Tuki uses the pinned Ladybird
`libwasm_engine`, with its decoder, validator, interpreter and JIT. There is
no LibWeb dependency, WASI environment or system access granted to modules.

The initial implementation includes Module, Instance, Memory, Table, Global,
compile, instantiate, validate, module reflection, and CompileError, LinkError
and RuntimeError. Async compilation validates a snapshot of the supplied
BufferSource on Tokio's blocking pool (two jobs per runtime). Instantiation
and exported functions execute synchronously on the owning VM thread.
Numeric signatures (including i64 BigInt) and multiple results are supported.
Imported numeric JS callbacks are traced by the WASM heap; thrown JS values
are propagated across the native boundary.

Each runtime has a lazily allocated store in its own LibGC heap. Handles trace
their underlying cells rather than creating permanent JS roots. Fixed-length
unshared memory buffers directly reference LibWasm primitive storage and
keep the memory cell alive. Both JS Memory.grow and WASM memory.grow detach
old buffers and invalidate views. The store's interrupt word is connected to
the VM, and cleared at runtime shutdown. The CLI --jitless flag disables
both LibJS and LibWasm JITs.

This is an initial JS binding implementation, not full WebAssembly JS API
parity. Shared memory, memory64, table64, non-numeric host signatures,
non-null externref values, typed reference conversions, JS exception tags,
reentrant calls into the same store, JS promise integration, resizable WASM
buffers, streaming compilation and WASM ESM imports are not implemented.
Table supports nullable funcref entries; Global supports numeric values.
No native worker or WASI APIs are exposed. The target engine supports
execution on x86_64 and AArch64 (except the upstream Windows AArch64
interpreter limitation). Unsupported operations fail rather than fabricate
results. Exported function names currently use their export names, and
constructor/property conversion order and descriptors are not yet fully
specification-compliant.

The tests cover numeric execution, host imports, traps, module reflection,
memory access/growth and tables. Undici/Discord.js must be tested against
a rebuilt Tuki before claiming package compatibility.

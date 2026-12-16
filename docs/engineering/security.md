# Security and isolation

## Security and isolation

Treat JavaScript code as potentially untrusted.

- Keep native capabilities under runtime control.
- Do not expose private modules through public re-exports.
- Do not expose unrestricted native pointers or memory.
- Validate inputs before performing native operations.
- Avoid unsafe Rust unless necessary for engine integration.
- Document safety invariants for every unsafe implementation.
- Do not treat LibJS alone as a hardened security boundary.
- Design new APIs so permissions, execution limits, and resource limits can be introduced without major architectural changes.

Node-API support, unrestricted native extensions, and other privileged functionality must remain explicit opt-in features if implemented.

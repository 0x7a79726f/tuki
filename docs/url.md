# URLs

Tuki provides the WHATWG `URL`, `URLSearchParams`, and `URLPattern` globals. URL
parsing includes relative resolution, origins, IDNA host conversion, all component
getters and setters, `URL.canParse()`, and `URL.parse()`. A failed parse throws from
the constructor, returns `false` from `canParse()`, and returns `null` from `parse()`.
Coercion errors still propagate from all three.

```js
const url = new URL('../items?tag=a&tag=b', 'https://example.test/catalog/');
const params = url.searchParams;

params.delete('tag', 'a');
url.search = '?page=2';

console.log(params === url.searchParams); // true
console.log(params.get('page')); // "2"
```

Search parameters preserve duplicate entries. Their iterators and `forEach()` see
mutations to the list, including changes made through the owning URL. Sorting is
stable and compares UTF-16 code units. Names and values use Web IDL scalar-string
conversion, which replaces lone UTF-16 surrogates with U+FFFD. Malformed UTF-8 in
percent-encoded query data also becomes U+FFFD before lookup or serialization.

`URLPattern` accepts strings, component dictionaries, optional base URLs and
`ignoreCase`. It supports named and custom regular-expression groups, component
getters, `hasRegExpGroups`, `test()` and `exec()`. A nonmatch returns `false` or
`null`. Match results include converted inputs and each component's captures;
unmatched captures have the value `undefined`.

```js
const route = new URLPattern({
    protocol: 'https',
    hostname: ':tenant.example.test',
    pathname: '/items/:id(\\d+)',
});
const result = route.exec('https://shop.example.test/items/42');

console.log(result.hostname.groups.tenant); // "shop"
console.log(result.pathname.groups.id); // "42"
```

`URL.createObjectURL()` and `URL.revokeObjectURL()` are absent until the Blob
extension is implemented. URL objects, search parameters, and patterns cannot be
structured-cloned. An internal weak brand preserves that restriction when their
visible prototypes or string tags change.

## Backend choices

The module loader and URL extension share `tuki-url-native`, which pins the official
`ada-url` Rust bindings to 4.0.0. Ada owns URL parsing, canonicalization, setters,
origins, IDNA, search-parameter storage and URLPattern parsing and matching. Tuki's
runtime crates have no direct dependency on Rust's `url` or Deno's `urlpattern`.
The pinned `oxc_resolver` still brings in `url` transitively for its own file URL
handling. This migration does not remove that duplicate parser from the dependency
graph or change Oxc's resolution rules.

The official Rust bindings do not expose URLPattern. The native crate compiles
checksum-pinned, unmodified sources from the same Ada release with
`ADA_INCLUDE_URL_PATTERN=1`, supplying the bindings and the pattern bridge with one
Ada library. The bindings' bundled build is disabled. Core builds without the Web
URL extension compile Ada with patterns disabled. No Ladybird source or archive is
modified, and the bridge adds no JavaScript engine bindings.

Ada's generated expressions compile and execute with the pinned LibRegex Rust
implementation used by LibJS. The provider enables ECMAScript Unicode sets and
optional case-insensitive matching. It preserves unmatched captures, capture order
and UTF-16 offsets. Neither `std::regex` nor Rust's `regex` crate supplies matching.
Execution limits propagate as errors. Native ownership releases both Ada patterns
and Rust regex allocations after collection, teardown and failed construction.

Ada's search-parameter parser preserves decoded bytes, including invalid UTF-8,
while its Rust bindings expose decoded fields as unchecked `&str`. Tuki uses the
standalone `form_urlencoded` crate to decode scalar strings before appending pairs
to Ada. This is the same decoder formerly re-exported by `url`, so malformed UTF-8,
plus signs and percent decoding retain their behavior. It requires no URL parser,
JavaScript parsing or native crossing per pair.

The earlier `urlpattern` 0.6.0 implementation passed the same pinned WPT and Node
fixtures. The Ada bridge retains those results, improves compilation and `test()`
in the measured workload, and reduces release executable size. `exec()` is slightly
slower. The migration replaces an external pattern parser and its Rust regex
dependencies with a maintained local ABI, callback ownership and pinned native
sources. See [the measured comparison](url-benchmarks.md#ada-consolidation) and
[native maintenance instructions](../crates/tuki-url-native/README.md).

## Ownership and loading

The standalone `url` extension depends on `webidl`, with no Node dependency.
Its private helper grant is limited to `node-url`. No constructor creates an
unrestricted public native operation.

A URL and its live search-parameter object retain the same `NativeObject` handle.
The native slot owns Ada allocations and contains no JavaScript roots. JavaScript
objects and iterator caches can therefore become unreachable together. LibGC's
incremental sweep drops those native slots; VM teardown also releases them.
Lifetime tests count actual native destructors after repeated construction,
collection and runtime destruction, including parameters retained after their URL
wrapper dies.

Component reads share a lazy snapshot of the serialized URL and Ada's offsets.
Every URL or parameter mutation invalidates it. Origins are cached separately, and
iterators share a private flat-entry cache invalidated on mutation. Parsing and
setters remain native. Web IDL conversion helpers and pattern algorithms load on
first use. Bootstrap defines the interface shells.

## Node utilities and filesystem integration

The separate `node-url` extension exports the global constructors through both
`node:url` and CommonJS. It supplies IDNA conversion, POSIX/Windows file URL helpers,
`urlToHttpOptions()`, formatting, and the legacy `Url`, `parse()`, `resolve()` and
`resolveObject()` APIs. `node:querystring` ports Node 24.22.1's query parser and
encoder, including custom separators, limits and codec callbacks. Legacy parsing
uses Node's own algorithms rather than approximating them with WHATWG URLs.

The standard builder installs Node URL behavior only when both `node` and `url`
are selected. This enables Node error codes and URLPattern argument validation.
Node's native URLPattern has a writable constructor `prototype` property; the
standalone Web constructor keeps the Web IDL descriptor. Constructors are selected
during bootstrap, before user code or public imports.

`fileURLToPathBuffer()` preserves arbitrary percent-decoded bytes, including encoded
separators, following Node 24.22.1. The string helper rejects encoded separators and
invalid UTF-8. Both accept explicit `windows` overrides. Filesystem APIs use the
same private conversion helper. Their existing string-based native path operations
still do not support arbitrary non-UTF-8 OS paths.

The module loader uses the shared native Ada crate independently of extensions.
It retains `module_loader/identity.rs`, canonical file identities, query/fragment
handling, exact package-map targets and file URL validation. Regression tests cover
empty query and fragment markers, encoded filenames and OS symlink traversal before
URL dot-segment normalization. Existing module tests also run unchanged.

Deprecation warnings for the legacy parser remain unsupported because Tuki does not
implement `process.emitWarning()`. URLPattern group records use pattern-name order;
Node's Ada bridge enumerates a C++ `unordered_map`, whose order depends on its
standard library. Capture names, values and unmatched groups are preserved. Error
messages generated directly by the JavaScript engine can differ from V8's wording.

## Conformance sources

`tests/wpt/manifest.json` pins WPT revision
`a9601abb550f8b0bd4175a9f0931323e1e038f66` and the applicable Node 24.22.1 WPT snapshot
at `ce7aaf1cee78b8cf0ce17364260535c418d3ed26`. Tests, helper scripts and JSON corpora are
unmodified and SHA-256 checked before execution. Fixture loading is restricted to
manifest entries and stays offline. The shell runs every include/exclude corpus
subset once; it does not emulate DOM, workers or network fetching.

Coverage includes parser corpora, setters, origins, statics, lone surrogates,
search-parameter constructors and mutation, IDNA, URLPattern constructors and
matching. Seven IDNA rows in the newer WPT corpus reject hostnames that its fixtures
expect to accept; pinned Node 24.22.1 rejects the same rows. The older Node snapshot
passes its IDNA corpus. Exact failures and diagnostics remain in the manifest.
Other URL-related expected failures require the deferred Request, Response or
FormData APIs. These are not labeled as LibJS limitations.

`tests/node/url/manifest.json` separately pins Node's unmodified parallel tests and
license. Seventeen files run through adapters to the existing JavaScript harness.
Tests needing `node:vm`, internal modules, warning subprocesses or object URLs have
specific unsupported reasons. Differential fixtures cover the applicable behavior
without exposing unsupported internal modules or weakening upstream assertions.
The group-record comparison sorts names because Node's hash iteration order varies
by platform; it preserves every captured and unmatched value.

References: [URL Standard](https://url.spec.whatwg.org/),
[URLPattern Standard](https://urlpattern.spec.whatwg.org/),
[Web IDL](https://webidl.spec.whatwg.org/), and
[Node 24.22.1 URL documentation](https://nodejs.org/download/release/v24.22.1/docs/api/url.html).

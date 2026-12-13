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

The extension pins the official `ada-url` Rust bindings to 4.0.0. Ada owns parsed
URLs, canonicalization, setters, origins, IDNA conversion and native search-parameter
storage, mutation, sorting and serialization. Its bundled C++ library builds through
the bindings' existing Cargo build script. No Ladybird source or native archive is
modified.

Ada's search-parameter parser preserves decoded bytes, including invalid UTF-8,
while its Rust bindings expose decoded fields as unchecked `&str`. Tuki therefore
uses the existing `url::form_urlencoded` decoder to obtain scalar strings before
appending pairs to Ada. This avoids invalid Rust strings and applies the Web API's
required UTF-8 replacement behavior. It is native decoding, with no JavaScript
parser or extra native crossing per pair.

Ada's Rust bindings compile with `ADA_INCLUDE_URL_PATTERN=0` and expose no pattern
API. The C++ pattern API accepts a regex-provider template, so a provider backed by
LibRegex is feasible. Integrating it would require a pinned header distribution,
a C ABI for pattern inputs, captures and errors, Rust callback ownership, and a
build that shares one Ada library with the Rust bindings. It would not require
another JavaScript engine. Tuki does not add that bridge in this milestone.

Instead, `urlpattern` 0.6.0 from denoland/rust-urlpattern supplies native pattern
parsing, canonicalization and generated ECMAScript expressions. A custom provider
compiles and executes those expressions with the same pinned LibRegex implementation
that LibJS uses for `RegExp`. It enables Unicode sets, as required by the current
standard. Neither `std::regex` nor the crate's default Rust regex implementation is
used for matching. Execution limits throw rather than becoming false nonmatches.
Literal components also use the generated regex, preserving ECMAScript case folding
instead of the library's separate lowercase-string matcher.

The choice avoids another native ABI and shares dependencies already needed by the
module loader and LibJS. The pinned URLPattern WPT corpus passes. The benchmark
report compares Ada with Rust's URL parser and records the complete extension's
binary cost. It does not claim a speed or size advantage over an unimplemented
Ada URLPattern bridge.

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

The module loader was audited. It retains `module_loader/identity.rs`, canonical
file identities, query/fragment handling, exact package-map targets and its existing
file URL validation. It remains independent of extensions. Existing module-identity
and encoded-filename regression tests run unchanged.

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

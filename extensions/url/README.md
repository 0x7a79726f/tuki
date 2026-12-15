# tuki-url

`URL`, `URLSearchParams`, and `URLPattern` globals, with native URL parsing, IDNA
conversion, search parameter operations, and pattern matching.

```js
const url = new URL('../items?tag=a&tag=b', 'https://example.test/catalog/');

url.searchParams.append('page', '2');
console.log(url.href);

const route = new URLPattern({ pathname: '/items/:id' });
console.log(route.exec('https://example.test/items/42').pathname.groups.id);
```

Runtime extension name: `url`. Dependency: [`webidl`](../webidl).
The standard runtime's `url` Cargo feature selects both. Embedders can install
`tuki_webidl::init()` and `tuki_url::init()` on the minimal core builder without Node.
When `node` is also selected, the standard builder installs the separate
`tuki_node::url::init()` descriptor for `node:url`.

All extension modules and native operations are private. Trusted dependents use
`tuki:url/private` through a dependency and a grant. There is no public `tuki:url`
module because applications use the standardized globals.

When the Blob extension is enabled, its `blob-url` descriptor adds `URL.createObjectURL()` and `URL.revokeObjectURL()`. Object URLs are local to the runtime. See [URL behavior and backend choices](../../apps/website/content/docs/url.mdx),
[Node compatibility](../../apps/website/content/docs/node-compat.mdx), and [measurements](../../apps/website/content/docs/benchmarks/url.mdx).

The extension shares Ada with the module loader through `tuki-url-native`. Ada's
URLPattern implementation uses LibRegex for ECMAScript regular expressions. The
standalone `form_urlencoded` decoder preserves scalar-string query decoding.

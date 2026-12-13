# Glob APIs

Glob patterns select paths using wildcards. `path.matchesGlob()` tests a path without
accessing the filesystem. The filesystem APIs find existing paths:

```js
import fs from 'node:fs';
import path from 'node:path';

path.matchesGlob('src/lib/main.ts', 'src/**/*.ts'); // true
fs.globSync('src/**/*.{js,ts}', { exclude: ['**/generated/**'] });

fs.glob('src/**/*.ts', (error, paths) => {
    if (error) throw error;
    console.log(paths);
});

for await (const entry of fs.promises.glob('src/**/*.ts', { withFileTypes: true })) {
    console.log(entry.parentPath, entry.name);
}
```

`fs.globSync()` returns an array. `fs.glob()` calls its callback with an error or an
array. `fs.promises.glob()` and the named `glob` export from `node:fs/promises` return
async iterators. Breaking out of iteration stops further traversal. These APIs share
module identity across imports, requires and the `fs.promises` property.

## Filesystem options

| Option           | Behavior                                                                                                                                                        |
| ---------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `cwd`            | Directory in which relative patterns start. Defaults to `.`.                                                                                                    |
| `exclude`        | Array of glob patterns or a function returning true for excluded entries. With `withFileTypes`, the function receives a Dirent. Otherwise it receives a string. |
| `withFileTypes`  | Return Dirent objects with `name`, `parentPath` and type predicates.                                                                                            |
| `followSymlinks` | Follow directory symlinks during recursive traversal. Defaults to false. Ancestor real paths prevent cycles when enabled.                                       |

Patterns may be a string or an array of strings. Overlapping patterns return each path
once. The traversal follows Node 24.22.1, including its ordering and exclusion callback
behavior. Do not use that ordering as a sort order. Unreadable directories and paths
removed during traversal are skipped, as in Node.

## Pattern syntax

Matching follows the minimatch release bundled with Node.js 24.22.1:

- `*` and `?` match within one path segment. A whole `**` segment spans directories.
- `[a-z]`, `[!abc]` and POSIX classes such as `[[:alpha:]]` select characters.
- `{one,two}`, `{1..5}`, `{05..01..2}` and `{a..z}` expand alternatives and ranges.
- `@(one|two)`, `?(one|two)`, `+(one|two)`, `*(one|two)` and `!(one|two)` support
  extended glob matching, including nested forms handled by Node's minimatch.
- Wildcards exclude leading dots unless the pattern explicitly matches the dot.
- Backslashes in patterns are separators. Backslashes in paths are separators only
  for the Windows path flavor. Both flavors are available on every host.

Case handling follows Node's host policy: magic segments ignore case on macOS and
Windows. Literal include segments remain exact. Exclusion patterns ignore case for
literal segments too on those hosts. POSIX classes use Unicode properties. Ordinary
`?` matching uses UTF-16 code units, so an emoji outside the basic multilingual plane
needs two question marks. Lone surrogates survive lexical matching.

## Implementation and limits

Rust compiles patterns and matches segments with Ladybird's pure Rust LibRegex. JavaScript
performs filesystem traversal through the existing fs operations. Async traversal uses
Tokio-backed operations. Compiled filesystem matchers and traversal caches belong to each
iterator or call. They are released when it is discarded. Matching retains no JavaScript
values in Rust and does not use a process-wide cache.

`path.matchesGlob()` caches at most 249 patterns per runtime with FIFO eviction, following
Node's cache threshold. Patterns longer than 4096 code units or whose expanded segments
exceed 64 Ki code units are not cached. Pattern input is limited to 65,536 UTF-16 units,
as in minimatch. Brace expansion follows the bundled implementation's limits of 100,000
alternatives and 4,000,000 expanded units. Brace and extglob parsing additionally stop at
256 recursive levels to protect native thread stacks. Node may accept deeper patterns.

Filesystem paths retain the fs extension's UTF-8 limitation. File URL objects are accepted
as `cwd`, but Tuki does not provide a `URL` constructor yet. These APIs do not add a
filesystem permission sandbox. See [filesystem limitations](../extensions/fs/README.md)
and [the matcher evaluation](glob-evaluation.md).

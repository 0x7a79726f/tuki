# tuki-cli

The standalone `tuki` executable. It uses the standard runtime, creates a current-thread Tokio runtime, and executes a JavaScript or TypeScript entrypoint.

## Build and run

From the repository root, after preparing the [native build prerequisites](../../apps/website/content/docs/libjs.mdx):

```sh
python3 tools/libjs/prepare_sources.py
cargo build --release --locked -p tuki-cli
./target/release/tuki example.ts arg1 arg2
```

On Windows, use the native build commands in the engine setup guide and run `target\release\tuki.exe`.

Pass `--jitless` before the entrypoint to disable the LibJS and LibWasm JITs at runtime.

```sh
./target/release/tuki --jitless example.ts
```

## Command-line options

```sh
tuki --eval 'console.log(6 * 7)'
tuki --print 'let x = 6; x * 7'
tuki --require ./setup.cjs --import ./setup.mjs main.ts
tuki --env-file=.env --env-file-if-exists=.env.local main.ts
tuki --enable-source-maps main.ts
tuki --no-enable-source-maps main.ts
tuki --watch main.ts
tuki --watch --watch-path ../shared main.ts
tuki run build -- --flag
tuki run -n build
tuki --config tuki.dev.json main.ts
tuki compile main.ts --output app --include assets
```

- `-e`/`--eval` evaluates inline JavaScript as an ES module. `-p`/`--print`
  prints the completion value of a JavaScript script using direct eval. The inline modes
  do not implement Node's full CommonJS/ESM input-type selection.
- Repeatable `-r`/`--require` preloads run before repeatable `--import` preloads.
  Both resolve relative to the current working directory and share the entrypoint VM.
- `--enable-source-maps` includes linked source maps in dependencies. `--no-enable-source-maps` disables linked maps. TypeScript transpilation maps remain active in both modes.
- Environment files are processed in command-line order. The last file wins for duplicate
  keys, but the host environment wins over all files. Missing optional files are ignored.
  Environment values populate `ProcessConfig`. Node-specific startup options are ignored.
- `--watch` restarts a child process on changes to JavaScript, TypeScript or JSON files
  under the entrypoint directory, excluding .git, node_modules and target. It also
  watches explicit paths and env files. This is polling, not Node's loaded-module graph.
- `tuki run <script> [args...]` executes a script from the nearest package.json, or else
  an executable from an ancestor node_modules/.bin, with ancestor node_modules/.bin
  entries on PATH. A temporary `node` link to the Tuki executable comes first on the
  child's PATH, so `#!/usr/bin/env node` launchers and spawned `node` processes run under
  Tuki. `-n`/`--no-node-shim` keeps the system `node`. It does not run pre/post lifecycle
  scripts or install packages. Windows script arguments containing quotes, percent signs,
  exclamation marks or line breaks are rejected to avoid ambiguous cmd.exe expansion.

- `tuki.json` or `tuki.jsonc` in the working directory or a parent sets runtime and
  compile options. Command-line options win. `--config` selects a file and `--no-config`
  skips it. The schema is generated from `apps/website/src/schemas/tuki.mts`; run
  `pnpm --dir apps/website schemas:generate` after changing it.
- `tuki compile` writes a standalone executable. It collects the module graph with the
  runtime's resolver, compiles TypeScript ahead of time, and adds the files and assets to a
  copy of this executable (or a cached release executable for `--target`) with libsui.
  On startup the executable finds the payload and runs it instead of parsing arguments.

Arguments following the entrypoint become `process.argv.slice(2)`. The CLI copies host arguments and environment into `ProcessConfig`. Embedded runtimes do not do this automatically.

The CLI prints runtime errors to stderr, maps explicit exit requests to process exit codes, and drops the runtime before exiting. Its panic hook reports build metadata and a backtrace without uploading anything.

Build with `--no-default-features` to disable runtime TypeScript support while retaining the standard extensions.

See [build diagnostics](../../apps/website/content/docs/builds.mdx) and [runtime testing](../../apps/website/content/docs/runtime-testing.mdx).

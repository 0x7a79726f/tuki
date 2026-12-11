# Builds and diagnostics

Building Tuki first needs the LibJS native libraries from `tools/libjs/bootstrap.py`. See
[the JavaScript engine](libjs.md) for the required tools, supported platforms, and what
the script builds.

## Commit metadata

Tuki records the Git commit it was built from. The `tuki-core` build script resolves it once
at compile time. Nothing runs `git` when Tuki starts.

```rust
let version: &str = tuki_runtime::version::version();
let commit: Option<&str> = tuki_runtime::version::commit_hash();
```

JavaScript sees the same value as `process.versions.tukiCommitHash` when the `node`
extension is installed. The CLI prints it in panic reports.

The hash is the full object name in lowercase: 40 hexadecimal characters for SHA-1
repositories and 64 for SHA-256 repositories. It identifies `HEAD` at build time. It does
not mean the working tree was clean, and there is no build timestamp.

### Detection

`tuki_transpiler::build::emit_commit_hash` holds the logic. It searches upward from the
package directory for `.git` and reads the repository files directly, so a build does not
need the `git` binary in the common case. It supports:

- Branches stored as loose refs or in `packed-refs`.
- Detached `HEAD`.
- Linked worktrees and submodules, where `.git` is a file containing `gitdir:`. Branches are
  read from the common directory named by `commondir`.
- Shallow clones, which still have a full `HEAD` commit.

If the files cannot be parsed, for example in a reftable repository, it falls back to
`git rev-parse HEAD`. If that fails too, the build continues without a hash.

The build script asks Cargo to rerun when `HEAD`, the current branch's ref file, `packed-refs`,
or the `HEAD` reflog changes. A new commit, checkout, or rebase therefore rebuilds `tuki-core`
and everything that depends on it. When the branch is only in `packed-refs`, the script
watches the nearest existing directory under `refs` instead of a missing file, because
Cargo reruns build scripts on every build for missing paths.

### Building without Git

Builds from a source archive, a directory without `.git`, or a machine without `git` succeed.
They report no commit: `commit_hash()` returns `None`, `process.versions` has no
`tukiCommitHash` property, and panic reports print `Commit: unknown`. Tuki never fabricates a
placeholder hash.

Set `TUKI_COMMIT_HASH` to override detection:

```sh
# Report a specific commit, for example when packaging from an archive.
TUKI_COMMIT_HASH=0123456789abcdef0123456789abcdef01234567 cargo build --release

# Report no commit even inside a repository.
TUKI_COMMIT_HASH= cargo build --release
```

The value must be a full 40 or 64 character hexadecimal hash. Uppercase is accepted and
stored in lowercase. Any other non-empty value fails the build with an explanation. Cargo
rebuilds when the variable changes.

A copy of Tuki placed inside another Git repository without its own `.git` reports that
repository's commit. Set `TUKI_COMMIT_HASH` in that case.

## Panic diagnostics

A Rust panic in Tuki is an internal bug. The `tuki` CLI installs a panic hook at the start of
`main`, before it builds the async runtime. When any thread panics, the hook writes one
report to stderr and exits with status 101:

```text
Tuki has panicked. This is a bug in Tuki, not in your program.
Please report it at https://github.com/twlite/tuki/issues/new
Include the steps to reproduce it and the details below. Remove anything private before posting.

Version: 0.1.0
Commit: ef0cbf6b816481cf50e4f92bd21f170ffee76de242994d56347d1f70c0cf4b3c
Platform: macos aarch64
Thread: main
Message: index out of bounds: the len is 0 but the index is 0
Location: crates/tuki-core/src/example.rs:10:5

Backtrace:
   0: ...
```

The report replaces Rust's default panic message, so nothing is printed twice. It always
captures a backtrace, regardless of `RUST_BACKTRACE`. It contains only build metadata,
the platform, the thread name, the panic message and location, and the backtrace. It never
includes arguments, environment variables, source code, or runtime state, and it sends
nothing anywhere. Panic messages can still contain values from the code that panicked, so
review a report before posting it.

The hook exits instead of letting the panic unwind. Without that, a panic in a Tokio
blocking task would become an ordinary rejected promise and the program would keep running
after an internal failure.

JavaScript exceptions, unhandled rejections, resolution errors, TypeScript diagnostics, and
`process.exit()` are not panics and do not produce a report.

The hook only sees Rust panics. It cannot report C assertion failures, segmentation faults,
stack overflows in native code, or a failed LibJS assertion, for example when it is asked
to link a module that is still evaluating. Those end the process with a signal and no report.

Only the CLI installs the hook. Embedding `tuki-core` or `tuki-runtime` leaves the
application's panic hook unchanged.

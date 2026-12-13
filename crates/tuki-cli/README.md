# tuki-cli

The standalone `tuki` executable. It uses the standard runtime, creates a current-thread Tokio runtime, and executes a JavaScript or TypeScript entrypoint.

## Build and run

From the repository root, after preparing the [native build prerequisites](../../apps/website/content/docs/libjs.mdx):

```sh
python3 tools/libjs/bootstrap.py
cargo build --release -p tuki-cli
./target/release/tuki example.ts arg1 arg2
```

On Windows, use the native build commands in the engine setup guide and run `target\release\tuki.exe`.

Pass `--jitless` before the entrypoint to disable LibJS's optimizing JIT at runtime.

```sh
./target/release/tuki --jitless example.ts
```

Arguments following the entrypoint become `process.argv.slice(2)`. The CLI copies host arguments and environment into `ProcessConfig`. Embedded runtimes do not do this automatically.

The CLI prints runtime errors to stderr, maps explicit exit requests to process exit codes, and drops the runtime before exiting. Its panic hook reports build metadata and a backtrace without uploading anything.

Build with `--no-default-features` to disable runtime TypeScript support while retaining the standard extensions.

See [build diagnostics](../../apps/website/content/docs/builds.mdx) and [runtime testing](../../apps/website/content/docs/runtime-testing.mdx).

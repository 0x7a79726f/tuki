# Test migration inventory

The machine-readable [inventory](../tests/migration-inventory.json) maps every original
Rust test definition to its category and destination or retention reason. Scenario
identifiers resolve through [the subprocess manifest](../tests/scenarios.json).
It includes tests inside implementation modules, not only integration-test files.
Original line numbers refer to the checkout before this migration.

## Baseline

The audit ran before deleting or moving Rust tests. On macOS arm64, with Node.js
24.22.1 and pnpm 12.16.1, the original workspace suite passed:

| Configuration            | Passed | Ignored |
| ------------------------ | -----: | ------: |
| Debug with TypeScript    |    262 |      11 |
| Debug without TypeScript |    251 |      11 |

There were 277 Rust test definitions across feature configurations. The inventory
records lexical assertion sites as an aid to reviewing large tests. These are not
execution counts or a measure of coverage. Loops, callbacks, fixture tables, error
checks, and Rust assertions around each script must also be preserved.

## Original tests and destinations

| Original source                                    | Before | Migrated | Retained |
| -------------------------------------------------- | -----: | -------: | -------: |
| `crates/tuki-transpiler/src/build/git.rs`          |      5 |        0 |        5 |
| `crates/tuki-transpiler/tests/transpile.rs`        |     11 |        0 |       11 |
| `crates/tuki-macros/src/builtins.rs`               |      3 |        0 |        3 |
| `extensions/node/src/lib.rs`                       |      2 |        0 |        2 |
| `runtime/crypto.rs`                                |     17 |        8 |        9 |
| `runtime/panic_hook.rs`                            |      1 |        0 |        1 |
| `runtime/extensions.rs`                            |     19 |        0 |       19 |
| `runtime/process.rs`                               |     16 |        6 |       10 |
| `extensions/crypto/src/kdf.rs`                     |      6 |        0 |        6 |
| `extensions/crypto/src/digest.rs`                  |      6 |        0 |        6 |
| `extensions/crypto/src/random.rs`                  |      4 |        0 |        4 |
| `runtime/lazy.rs`                                  |      9 |        0 |        9 |
| `runtime/modules.rs`                               |     15 |       13 |        2 |
| `runtime/commonjs.rs`                              |     20 |       18 |        2 |
| `runtime/encoding.rs`                              |     15 |       14 |        1 |
| `runtime/runtime.rs`                               |     44 |       26 |       18 |
| `runtime/packages.rs`                              |     22 |       14 |        8 |
| `crates/tuki-core/src/module_loader/source_map.rs` |      2 |        0 |        2 |
| `crates/tuki-core/src/runtime/event_loop.rs`       |      1 |        0 |        1 |
| `core/builtin_build.rs`                            |      1 |        0 |        1 |
| `core/module_syntax.rs`                            |     10 |        0 |       10 |
| `core/native_ops.rs`                               |      4 |        0 |        4 |
| `core/engine_modules.rs`                           |      6 |        0 |        6 |
| `core/module_analysis.rs`                          |      6 |        0 |        6 |
| `cli/cli.rs`                                       |     25 |       10 |       15 |
| `cli/panic.rs`                                     |      7 |        0 |        7 |

109 definitions moved out of Rust. 168 remain, including seven with additional
standalone public coverage. Retained Cargo tests no longer invoke Node or pnpm.
The former ignored resolver comparison now has direct, Node-free Rust expectations
and a separate public require.resolve differential. No ignored differential was dropped.

Encoding, Buffer, Base64, Node crypto, Web Crypto, and process validation use
JavaScript-native test registration and assertions. Module graphs and scheduling
scenarios remain real entrypoints where a callback wrapper would change behavior.
The runner checks completion and successful assertion-execution counts for these
entrypoints. Source-position assertions refer to the formatted fixture files. The
Unicode column regression keeps its significant original layout.

## Coverage after migration

| Layer                  | Coverage                                                                                           |
| ---------------------- | -------------------------------------------------------------------------------------------------- |
| Retained Rust          | 168 definitions across features. Default builds execute 166; JavaScript-only builds execute 162.   |
| JavaScript conformance | 155 files/scenarios and 162 checks with TypeScript. 145 files/scenarios and 152 checks without it. |
| Harness self-checks    | Eight registered checks under Tuki and Node, plus 26 external runner reliability groups.           |
| Node differential      | 27 isolated comparisons, including all nine module-stability graphs and all eight exit modes.      |
| npm compatibility      | 44 named observations in two unchanged smoke entrypoints. One exact jose expectation.              |
| WPT                    | Three upstream files, 53 subtests. 44 pass and nine have exact expected failures.                  |

The conformance totals include the eight harness checks. One skip and one expected
failure intentionally exercise their reporting. They are not runtime compatibility
exemptions. On Windows, four Unix-specific filename/symlink scenarios are explicitly
skipped with reasons. TypeScript applicability selects execution or rejection tests;
it does not turn a failed API into a skip.

The differential suite still compares 2,089 encoding/Buffer records, 135 filesystem
records, 130 crypto records, 53 CommonJS records, 20 package records, and five
require-resolution records. Ordering and exit-mode scenarios retain their exact
outputs and statuses. The concurrent-dynamic graph now has an explicit Node race-error
expectation instead of being omitted. npm retains all nine package families.

The only added conformance expectations were upstream WPT quota-error failures,
because Tuki's DOMException lacked the newer QuotaExceededError.requested property.
The expectations identified each subtest and its diagnostic. They did not accept other
failures, timeouts, or unexpected passes. No production API changed during the
migration. The later Web IDL work added `QuotaExceededError` and removed them.

## Local validation

On macOS arm64, debug and release builds passed with and without runtime TypeScript:

- Retained workspace Cargo tests and explicit CLI builds.
- JavaScript conformance, Node differential, npm smoke, and the pinned WPT subset.
- Minimal core tests and its minimal example build.
- Every individual extension and the external renamed-core fixture.
- Runtime selections for encoding, timers, node, crypto, and crypto with node.
- Workspace checking, type checking, formatting, and strict Clippy in both feature configurations.
- Harness failure detection, cleanup, intrinsic mutation, output bounds, signals,
  deadlines, completion validation, filtering, and discovery from another directory.

No new dependencies were added. npm versions and lockfiles are unchanged. CI retains
the Linux/macOS/Windows matrix and uploads JSON reports. Linux and Windows execution
awaits CI. The WPT shell subset does not provide browser, worker, META-script, or DOM
coverage. Benchmarks were not run because runtime implementation and scheduling did
not change.

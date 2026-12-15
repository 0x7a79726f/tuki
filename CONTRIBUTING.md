# Contributing to Tuki

Bug reports, reproducible test cases and focused fixes are welcome. Open an issue before starting large architectural changes.

Install the pinned Rust toolchain and platform compiler/linker from the [engine guide](apps/website/content/docs/libjs.mdx). Development tools require Node.js 24.22.1 and the pnpm version in package.json.

```sh
pnpm install --frozen-lockfile
cargo build --locked -p tuki-cli
cargo test --workspace
pnpm format:check
pnpm typecheck
pnpm test:runtime --runtime ./target/debug/tuki
```

Keep core independent of API extensions. Include regression tests for behavior changes, update affected README files and website documentation, and preserve upstream licenses and attribution. Follow the documentation standards in [AGENTS.md](AGENTS.md). Report the checks you ran in the pull request; keep internal validation notes out of public API guides.

See the [testing guide](apps/website/content/docs/runtime-testing.mdx). Do not commit credentials, private logs or personal data. Report vulnerabilities using [SECURITY.md](SECURITY.md).

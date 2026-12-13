"""Compare preserved default-feature release binaries with the existing benchmark runner."""

import argparse
import json
import platform
import subprocess
import tempfile
from pathlib import Path

from node_compat import measure, workloads, write


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--before", type=Path, required=True)
    parser.add_argument("--after", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--warmups", type=int, default=5)
    parser.add_argument("--samples", type=int, default=30)
    parser.add_argument("--rss-samples", type=int, default=5)
    args = parser.parse_args()

    if min(args.warmups, args.samples, args.rss_samples) < 1:
        parser.error("sample and warmup counts must be positive")

    binaries = {"before": args.before.resolve(), "after": args.after.resolve()}

    with tempfile.TemporaryDirectory(prefix="tuki-stabilization-bench-") as directory:
        root = Path(directory)
        existing = workloads(root)
        scripts = {
            name: existing[name]
            for name in [
                "startup_javascript",
                "immediate_batched",
                "next_tick_recursive",
                "promise_chain",
            ]
        }
        scripts["node_stream_pipeline"] = write(
            root,
            "pipeline.mjs",
            """
import { Readable, Writable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

let total = 0;
const source = Readable.from(Array.from({ length: 2000 }, () => new Uint8Array(32)));
const sink = new Writable({
    highWaterMark: 32,
    write(chunk, encoding, callback) {
        total += chunk.byteLength;
        callback();
    },
});

await pipeline(source, sink);
if (total !== 64000) throw new Error('Incorrect pipeline output');
""",
        )
        scripts["fetch_body"] = write(
            root,
            "body.mjs",
            """
for (let index = 0; index < 1000; index++) {
    const response = new Response('body');
    if (await response.text() !== 'body') throw new Error('Incorrect response body');
}
""",
        )
        context_scripts = {
            "async_context_await": write(
                root,
                "context-await.mjs",
                """
import { AsyncLocalStorage } from 'node:async_hooks';

const storage = new AsyncLocalStorage();
await storage.run(42, async () => {
    let total = 0;

    for (let index = 0; index < 10000; index++) {
        total += await Promise.resolve(index);
        if (storage.getStore() !== 42) throw new Error('Lost await context');
    }

    if (total !== 49995000) throw new Error('Incorrect await result');
});
if (storage.getStore() !== undefined) throw new Error('Context leaked');
""",
            ),
            "async_context_tasks": write(
                root,
                "context-tasks.mjs",
                """
import { AsyncLocalStorage } from 'node:async_hooks';

const storage = new AsyncLocalStorage();
await Promise.all(
    Array.from({ length: 1000 }, (_, index) =>
        storage.run(index, () =>
            new Promise((resolve) => {
                process.nextTick(() => {
                    if (storage.getStore() !== index) throw new Error('Lost tick context');

                    setImmediate(() => {
                        if (storage.getStore() !== index) throw new Error('Lost timer context');
                        resolve();
                    });
                });
            }),
        ),
    ),
);
if (storage.getStore() !== undefined) throw new Error('Context leaked');
""",
            ),
        }
        scripts.update(context_scripts)
        results = measure(binaries, scripts, args.warmups, args.samples, args.rss_samples)
        for binary, result in results.items():
            for name, benchmark in result["benchmarks"].items():
                if "unsupported" in benchmark and (binary == "after" or name not in context_scripts):
                    raise RuntimeError(f"{binary} failed stabilization workload {name}")

        metadata = write(
            root,
            "metadata.mjs",
            "console.log(JSON.stringify(process.versions));\n",
        )
        versions = {
            name: json.loads(subprocess.check_output([str(binary), str(metadata)], text=True))
            for name, binary in binaries.items()
        }

    output = {
        "system": platform.platform(),
        "rustc": subprocess.check_output(["rustc", "--version"], text=True).strip(),
        "configuration": "cargo build -p tuki-cli --release (default features)",
        "warmups": args.warmups,
        "samples": args.samples,
        "rss_samples": args.rss_samples,
        "versions": versions,
        "results": results,
    }
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(json.dumps(output, indent=2) + "\n")

    for name in scripts:
        baseline = results["before"]["benchmarks"][name]
        after = results["after"]["benchmarks"][name]["median_ms"]
        before = (
            "unsupported before"
            if "unsupported" in baseline
            else f"{baseline['median_ms']:.3f} ms before"
        )
        print(f"{name}: {before}, {after:.3f} ms after")


if __name__ == "__main__":
    main()

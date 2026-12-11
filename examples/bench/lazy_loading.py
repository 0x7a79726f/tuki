"""Measure lazy built-in loading against preserved release binaries.

Both directories hold `tuki-typescript` (default features) and `tuki-javascript`
(`--no-default-features`). hyperfine records wall time, peak RSS, and retired
instructions for every run. The output keeps each sample.
"""

import argparse
import json
import platform
import statistics
import subprocess
import tempfile
from pathlib import Path

from node_compat import write

STARTUP_RUNS = 200
WORKLOAD_RUNS = 20


def workloads(root):
    repository = Path(__file__).resolve().parents[2]
    scripts = {}

    def add(name, filename, source, runs=WORKLOAD_RUNS):
        scripts[name] = (write(root, filename, source), runs)

    add("startup_javascript", "startup.js", "void 0;\n", STARTUP_RUNS)
    add(
        "startup_typescript",
        "startup.ts",
        "const value: number = 42;\nvoid value;\n",
        STARTUP_RUNS,
    )
    add(
        "crypto_random_uuid",
        "random-uuid.mjs",
        "if (crypto.randomUUID().length !== 36) throw new Error('Wrong UUID');\n",
        STARTUP_RUNS,
    )
    add(
        "crypto_first_random_values",
        "first-random.mjs",
        """const bytes = crypto.getRandomValues(new Uint8Array(16));

if (bytes.length !== 16) throw new Error('Wrong length');
""",
        STARTUP_RUNS,
    )
    add(
        "crypto_first_digest",
        "first-digest.mjs",
        """const digest = await crypto.subtle.digest('SHA-256', new Uint8Array(16));

if (digest.byteLength !== 32) throw new Error('Wrong digest');
""",
        STARTUP_RUNS,
    )
    add(
        "node_crypto_import",
        "node-crypto.mjs",
        """import { createHash } from 'node:crypto';

if (createHash('sha256').digest('hex').length !== 64) throw new Error('Wrong hash');
""",
        STARTUP_RUNS,
    )
    add(
        "crypto_repeated_random_values",
        "repeated-random.mjs",
        """const view = new Uint8Array(16);

for (let index = 0; index < 200000; index++) {
    crypto.getRandomValues(view);
}
""",
    )
    add(
        "crypto_repeated_digest",
        "repeated-digest.mjs",
        """const data = new Uint8Array(16);

for (let index = 0; index < 20000; index++) {
    await crypto.subtle.digest('SHA-256', data);
}
""",
    )
    add(
        "promise_chain",
        "promise-chain.mjs",
        """let promise = Promise.resolve(0);

for (let index = 0; index < 100000; index++) {
    promise = promise.then((value) => value + 1);
}

if ((await promise) !== 100000) throw new Error('Wrong promise chain result');
""",
    )
    write(root, "require/value.mjs", "export const value = 1;\n")
    add(
        "require_esm_repeated",
        "require/main.cjs",
        """const path = require.resolve('./value.mjs');
let total = 0;

// Deleting the cache entry makes each call reach the settled ESM namespace.
for (let index = 0; index < 100000; index++) {
    delete require.cache[path];
    total += require('./value.mjs').value;
}

if (total !== 100000) throw new Error('Wrong total');
""",
    )

    scripts["immediate_sequential"] = (repository / "examples/bench/immediate.js", WORKLOAD_RUNS)
    scripts["immediate_batched"] = (
        repository / "examples/bench/immediate-batch.js",
        WORKLOAD_RUNS,
    )

    return scripts


def run_hyperfine(binaries, script, runs, warmups, output):
    command = [
        "hyperfine",
        "--style",
        "none",
        "--shell=none",
        "--warmup",
        str(warmups),
        "--runs",
        str(runs),
        "--export-json",
        str(output),
    ]

    for binary in binaries.values():
        command.append(f"{binary} {script}")

    subprocess.run(command, check=True, stdout=subprocess.DEVNULL)

    return json.loads(output.read_text())["results"]


def summarize(measurements):
    wall = [entry["time_wall_clock"]["value"] * 1000 for entry in measurements]
    rss = [entry["memory_peak_resident"]["value"] for entry in measurements]
    instructions = [entry["instructions"]["value"] for entry in measurements]

    return {
        "median_ms": statistics.median(wall),
        "median_rss_bytes": statistics.median(rss),
        "median_instructions": statistics.median(instructions),
        "samples_ms": wall,
        "rss_bytes": rss,
        "instructions": instructions,
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--before", type=Path, required=True)
    parser.add_argument("--after", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--warmups", type=int, default=3)
    args = parser.parse_args()

    binaries = {}

    for phase, directory in [("before", args.before), ("after", args.after)]:
        for configuration in ["typescript", "javascript"]:
            binaries[f"{phase}_{configuration}"] = (directory / f"tuki-{configuration}").resolve()

    results = {
        name: {"binary_bytes": binary.stat().st_size, "benchmarks": {}}
        for name, binary in binaries.items()
    }

    with tempfile.TemporaryDirectory(prefix="tuki-lazy-benchmark-") as directory:
        root = Path(directory)

        for workload, (script, runs) in workloads(root).items():
            # TypeScript sources need the TypeScript executables.
            selected = {
                name: binary
                for name, binary in binaries.items()
                if script.suffix != ".ts" or name.endswith("typescript")
            }
            measured = run_hyperfine(selected, script, runs, args.warmups, root / "run.json")

            for name, result in zip(selected, measured):
                results[name]["benchmarks"][workload] = summarize(result["measurements"])

            print(workload)

            for name in selected:
                record = results[name]["benchmarks"][workload]

                print(
                    f"  {name}: {record['median_ms']:.3f} ms, "
                    f"{record['median_instructions'] / 1e6:.2f} M instructions, "
                    f"{record['median_rss_bytes'] / 1048576:.2f} MiB"
                )

    output = {
        "system": platform.platform(),
        "rustc": subprocess.check_output(["rustc", "--version"], text=True).strip(),
        "hyperfine": subprocess.check_output(["hyperfine", "--version"], text=True).strip(),
        "warmups": args.warmups,
        "results": results,
    }

    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(json.dumps(output, indent=2) + "\n")


if __name__ == "__main__":
    main()

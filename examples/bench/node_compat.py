"""Measure the Node.js compatibility milestone against preserved release binaries.

Workloads that a binary cannot run, such as `process.nextTick` before it existed or
timers in the minimal core, are recorded as unsupported instead of being skipped.
"""

import argparse
import hashlib
import json
import platform
import shutil
import statistics
import subprocess
import tempfile
import time
from pathlib import Path

from module_loading import execute, resident_memory


def write(root, name, source):
    path = root / name
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(source)

    return path


def workloads(root):
    repository = Path(__file__).resolve().parents[2]
    scripts = {
        "startup_javascript": write(root, "startup.js", "void 0;\n"),
        "startup_typescript": write(
            root,
            "startup.ts",
            "const value: number = 42;\nvoid value;\n",
        ),
        "immediate_sequential": repository / "examples/bench/immediate.js",
        "immediate_batched": repository / "examples/bench/immediate-batch.js",
    }

    scripts["promise_chain"] = write(
        root,
        "promise-chain.mjs",
        """let promise = Promise.resolve(0);

for (let index = 0; index < 100000; index++) {
    promise = promise.then((value) => value + 1);
}

if ((await promise) !== 100000) throw new Error('Wrong promise chain result');
""",
    )

    scripts["next_tick_recursive"] = write(
        root,
        "next-tick-recursive.cjs",
        """let remaining = 100000;

function tick() {
    remaining -= 1;

    if (remaining > 0) {
        process.nextTick(tick);
    }
}

process.nextTick(tick);
""",
    )

    scripts["next_tick_batched"] = write(
        root,
        "next-tick-batched.cjs",
        """let completed = 0;

function tick(value) {
    completed += value;
}

for (let index = 0; index < 100000; index++) {
    process.nextTick(tick, 1);
}

process.nextTick(() => {
    if (completed !== 100000) throw new Error('Wrong tick count');
});
""",
    )

    write(root, "cached/value.cjs", "module.exports = 42;\n")
    scripts["require_cached"] = write(
        root,
        "cached/main.cjs",
        """for (let index = 0; index < 100000; index++) {
    if (require('./value.cjs') !== 42) throw new Error('Wrong cached value');
}
""",
    )

    write(root, "dynamic/value.mjs", "export const value = 42;\n")
    scripts["dynamic_import_repeated"] = write(
        root,
        "dynamic/main.mjs",
        """for (let index = 0; index < 10000; index++) {
    const namespace = await import('./value.mjs');

    if (namespace.value !== 42) throw new Error('Wrong imported value');
}
""",
    )

    # Peak RSS of these workloads shows records retained per require() call.
    write(root, "require-esm/value.mjs", "export default 42;\n")
    scripts["require_esm_repeated"] = write(
        root,
        "require-esm/repeated.cjs",
        """const filename = require.resolve('./value.mjs');

for (let index = 0; index < 20000; index++) {
    require(filename);
    delete require.cache[filename];

    // Node and Tuki keep every child Module. Dropping them leaves loader retention.
    module.children.length = 0;
}
""",
    )

    for index in range(2000):
        write(root, f"require-esm/unique/m{index}.mjs", f"export const value = {index};\n")

    scripts["require_esm_unique"] = write(
        root,
        "require-esm/unique.cjs",
        """for (let index = 0; index < 2000; index++) {
    require(`./unique/m${index}.mjs`);
}
""",
    )

    return scripts


def measure(binaries, scripts, warmups, samples, rss_samples):
    results = {
        name: {
            "binary_bytes": binary.stat().st_size,
            "sha256": hashlib.sha256(binary.read_bytes()).hexdigest(),
            "benchmarks": {},
        }
        for name, binary in binaries.items()
    }

    for workload, script in scripts.items():
        runnable = []

        for name, binary in binaries.items():
            probe = execute(binary, script)

            if probe.returncode != 0:
                results[name]["benchmarks"][workload] = {"unsupported": probe.stderr}
                continue

            results[name]["benchmarks"][workload] = {"samples_ms": [], "rss_bytes": []}
            runnable.append((name, binary))

            for _ in range(warmups):
                subprocess.run([str(binary), str(script)], check=True, stdout=subprocess.DEVNULL)

        # Rotating the order spreads thermal and cache effects across binaries.
        for sample in range(samples):
            rotation = sample % len(runnable)

            for name, binary in runnable[rotation:] + runnable[:rotation]:
                start = time.perf_counter_ns()
                result = execute(binary, script)
                elapsed = (time.perf_counter_ns() - start) / 1_000_000

                if result.returncode != 0:
                    raise RuntimeError(result.stderr)

                results[name]["benchmarks"][workload]["samples_ms"].append(elapsed)

        for sample in range(rss_samples):
            rotation = sample % len(runnable)

            for name, binary in runnable[rotation:] + runnable[:rotation]:
                results[name]["benchmarks"][workload]["rss_bytes"].append(
                    resident_memory(binary, script)
                )

        for name, _ in runnable:
            record = results[name]["benchmarks"][workload]
            record["median_ms"] = statistics.median(record["samples_ms"])
            record["max_rss_bytes_median"] = statistics.median(record["rss_bytes"])

    return results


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

    binaries = {}

    for phase, directory in [("before", args.before), ("after", args.after)]:
        for configuration in ["typescript", "javascript", "minimal"]:
            executable = "minimal" if configuration == "minimal" else f"tuki-{configuration}"
            binaries[f"{phase}_{configuration}"] = (directory / executable).resolve()

    node = shutil.which("node")

    # Version managers install a shim that must keep its own path, so do not resolve it.
    if node is not None:
        binaries["node"] = Path(node)

    with tempfile.TemporaryDirectory(prefix="tuki-node-compat-benchmark-") as directory:
        results = measure(
            binaries,
            workloads(Path(directory)),
            args.warmups,
            args.samples,
            args.rss_samples,
        )

    output = {
        "system": platform.platform(),
        "rustc": subprocess.check_output(["rustc", "--version"], text=True).strip(),
        "node": subprocess.check_output(["node", "--version"], text=True).strip()
        if node
        else None,
        "warmups": args.warmups,
        "samples": args.samples,
        "rss_samples": args.rss_samples,
        "results": results,
    }
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(json.dumps(output, indent=2) + "\n")

    for name, result in results.items():
        print(f"{name}: {result['binary_bytes']} bytes")

        for workload, record in result["benchmarks"].items():
            if "unsupported" in record:
                print(f"  {workload}: unsupported")
            else:
                print(
                    f"  {workload}: {record['median_ms']:.3f} ms, "
                    f"{record['max_rss_bytes_median']} bytes RSS"
                )


if __name__ == "__main__":
    main()

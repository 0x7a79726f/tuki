"""Measure package resolution and preserved release binaries with local fixtures."""

import argparse
import hashlib
import json
import platform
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
    scripts = {
        "javascript": write(root, "startup.js", "void 0;\n"),
        "typescript": write(root, "startup.ts", "const value: number = 42;\nvoid value;\n"),
    }
    repository = Path(__file__).resolve().parents[2]
    scripts["sequential"] = repository / "examples/bench/immediate.js"
    scripts["batched"] = repository / "examples/bench/immediate-batch.js"
    imports = []

    for index in range(500):
        write(root, f"graph/module-{index}.mjs", f"export const value = {index};\n")
        imports.append(f"import {{ value as value{index} }} from './module-{index}.mjs';")

    imports.append("let sum = 0;")
    imports.extend(f"sum += value{index};" for index in range(500))
    imports.append("if (sum !== 124750) throw new Error('Wrong graph result');")
    scripts["esm_graph"] = write(root, "graph/main.mjs", "\n".join(imports) + "\n")
    write(root, "node_modules/outer/package.json", '{ "type": "module" }\n')
    write(
        root,
        "node_modules/outer/index.js",
        "import value from 'inner';\n\nexport default value;\n",
    )
    write(root, "node_modules/outer/node_modules/inner/package.json", '{ "type": "module" }\n')
    write(root, "node_modules/outer/node_modules/inner/index.js", "export default 42;\n")
    scripts["nested_packages"] = write(
        root,
        "nested.mjs",
        "import value from 'outer';\n\nif (value !== 42) throw new Error('Wrong nested result');\n",
    )
    scripts["repeated_resolution"] = write(
        root,
        "repeated.mjs",
        """const expected = import.meta.resolve('outer');

for (let index = 0; index < 10000; index++) {
    const resolved = import.meta.resolve('outer');

    if (resolved !== expected) throw new Error('Unstable resolution');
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

    with tempfile.TemporaryDirectory(prefix="tuki-package-benchmark-") as directory:
        results = measure(
            binaries,
            workloads(Path(directory)),
            args.warmups,
            args.samples,
            args.rss_samples,
        )

    output = {
        "system": platform.platform(),
        "node": subprocess.check_output(["node", "--version"], text=True).strip(),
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

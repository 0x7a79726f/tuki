"""Compare preserved release executables with identical, interleaved workloads."""

import argparse
import hashlib
import json
import platform
import re
import statistics
import subprocess
import tempfile
import time
from pathlib import Path


def execute(binary, script):
    return subprocess.run(
        [str(binary), str(script)],
        stdout=subprocess.DEVNULL,
        stderr=subprocess.PIPE,
        text=True,
        check=False,
    )


def resident_memory(binary, script):
    if platform.system() == "Darwin":
        command = ["/usr/bin/time", "-l", str(binary), str(script)]
        pattern = r"(\d+)\s+maximum resident set size"
        multiplier = 1
    elif platform.system() == "Linux":
        command = ["/usr/bin/time", "-v", str(binary), str(script)]
        pattern = r"Maximum resident set size \(kbytes\):\s*(\d+)"
        multiplier = 1024
    else:
        raise RuntimeError("RSS collection currently supports macOS and Linux")

    result = subprocess.run(
        command,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.PIPE,
        text=True,
        check=True,
    )
    match = re.search(pattern, result.stderr)

    if match is None:
        raise RuntimeError(f"Cannot read maximum RSS: {result.stderr}")

    return int(match.group(1)) * multiplier


def measure(binaries, scripts, warmups, samples, rss_samples):
    results = {}

    for label, binary in binaries.items():
        results[label] = {
            "binary_bytes": binary.stat().st_size,
            "sha256": hashlib.sha256(binary.read_bytes()).hexdigest(),
            "benchmarks": {},
        }

    for workload, script in scripts.items():
        runnable = []

        for label, binary in binaries.items():
            probe = execute(binary, script)
            record = results[label]["benchmarks"]

            if probe.returncode != 0:
                if label != "minimal" and (workload != "typescript" or label == "typescript"):
                    raise RuntimeError(f"{label}/{workload}: {probe.stderr}")

                record[workload] = {"unsupported": probe.stderr}
                continue

            record[workload] = {"samples_ms": [], "rss_bytes": []}
            runnable.append((label, binary))

            for _ in range(warmups):
                result = execute(binary, script)

                if result.returncode != 0:
                    raise RuntimeError(result.stderr)

        for sample in range(samples):
            rotation = sample % len(runnable)
            order = runnable[rotation:] + runnable[:rotation]

            for label, binary in order:
                start = time.perf_counter_ns()
                result = execute(binary, script)
                elapsed = (time.perf_counter_ns() - start) / 1_000_000

                if result.returncode != 0:
                    raise RuntimeError(result.stderr)

                results[label]["benchmarks"][workload]["samples_ms"].append(elapsed)

        for sample in range(rss_samples):
            rotation = sample % len(runnable)
            order = runnable[rotation:] + runnable[:rotation]

            for label, binary in order:
                rss = resident_memory(binary, script)
                results[label]["benchmarks"][workload]["rss_bytes"].append(rss)

        for label, _ in runnable:
            record = results[label]["benchmarks"][workload]
            record["median_ms"] = statistics.median(record["samples_ms"])
            record["max_rss_bytes_median"] = statistics.median(record["rss_bytes"])

    return results


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--baseline", required=True, type=Path)
    parser.add_argument("--typescript", required=True, type=Path)
    parser.add_argument("--javascript-only", required=True, type=Path)
    parser.add_argument("--baseline-javascript-only", type=Path)
    parser.add_argument("--minimal", type=Path)
    parser.add_argument("--output", required=True, type=Path)
    parser.add_argument("--warmups", type=int, default=5)
    parser.add_argument("--samples", type=int, default=30)
    parser.add_argument("--rss-samples", type=int, default=5)
    args = parser.parse_args()

    if min(args.warmups, args.samples, args.rss_samples) < 1:
        parser.error("sample and warmup counts must be positive")

    root = Path(__file__).resolve().parents[2]
    binaries = {
        "baseline": args.baseline.resolve(),
        "typescript": args.typescript.resolve(),
        "javascript_only": args.javascript_only.resolve(),
    }

    if args.baseline_javascript_only is not None:
        binaries["baseline_javascript_only"] = args.baseline_javascript_only.resolve()

    if args.minimal is not None:
        binaries["minimal"] = args.minimal.resolve()

    with tempfile.TemporaryDirectory(prefix="tuki-module-benchmark-") as directory:
        fixtures = Path(directory)
        javascript = fixtures / "startup.js"
        typescript = fixtures / "startup.ts"
        javascript.write_text("void 0;\n")
        typescript.write_text("const value: number = 42;\nvoid value;\n")
        scripts = {
            "javascript": javascript,
            "typescript": typescript,
            "sequential": root / "examples/bench/immediate.js",
            "batched": root / "examples/bench/immediate-batch.js",
        }
        results = measure(binaries, scripts, args.warmups, args.samples, args.rss_samples)

    output = {
        "system": platform.platform(),
        "architecture": platform.machine(),
        "warmups": args.warmups,
        "samples": args.samples,
        "rss_samples": args.rss_samples,
        "results": results,
    }
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(json.dumps(output, indent=2) + "\n")

    for label, result in results.items():
        print(f"{label}: {result['binary_bytes']} bytes")

        for workload, record in result["benchmarks"].items():
            if "unsupported" in record:
                print(f"  {workload}: unsupported")
            else:
                print(
                    f"  {workload}: {record['median_ms']:.3f} ms, "
                    f"{record['max_rss_bytes_median']} bytes max RSS"
                )


if __name__ == "__main__":
    main()

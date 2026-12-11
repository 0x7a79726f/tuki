#!/usr/bin/env python3
"""Measure sustained runtime RSS with LibGC reports and optional JIT control.

Run a release CLI directly. The JIT-disabled run is a diagnostic control, not a
performance comparison. vmmap snapshots pause the process briefly on macOS.
"""

import argparse
import hashlib
import json
import os
import platform
import shutil
import statistics
import subprocess
import tempfile
import time
from pathlib import Path

SOURCE = """
const samples = [];
for (let round = 0; round < ROUNDS; round++) {
    let data = [];
    for (let index = 0; index < 50000; index++) {
        data.push({ index, values: [index, index + 1] });
    }
    data = null;
    await new Promise((resolve) => setTimeout(resolve, 5));
    samples.push(process.memoryUsage().rss);
    if (round % 100 === 0 || round === ROUNDS - 1) {
        console.log(JSON.stringify({ phase: 'work', round, rss: samples.at(-1) }));
    }
}
console.log(JSON.stringify({ samples }));
for (let second = 1; second <= IDLE_SECONDS; second++) {
    await new Promise((resolve) => setTimeout(resolve, 1000));
    console.log(JSON.stringify({ phase: 'idle', second, rss: process.memoryUsage().rss }));
}
"""


def snapshot(pid, destination):
    if platform.system() == "Darwin":
        command = ["vmmap", "-w", str(pid)]
    else:
        source = Path(f"/proc/{pid}/smaps_rollup")
        destination.write_text(source.read_text())
        return

    result = subprocess.run(command, capture_output=True, text=True, check=False)
    destination.write_text(result.stdout + result.stderr)

    if result.returncode:
        raise RuntimeError(f"vmmap exited with {result.returncode}: {result.stderr}")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--runtime", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--rounds", type=int, default=1000)
    parser.add_argument("--idle-seconds", type=int, default=10)
    parser.add_argument("--jit", choices=["on", "off"], default="on")
    args = parser.parse_args()

    if args.rounds < 1 or args.idle_seconds < 1:
        parser.error("rounds and idle-seconds must be positive")

    runtime = args.runtime.resolve(strict=True)
    args.output.mkdir(parents=True, exist_ok=False)
    source = SOURCE.replace("ROUNDS", str(args.rounds)).replace(
        "IDLE_SECONDS", str(args.idle_seconds)
    )
    (args.output / "workload.mjs").write_text(source)
    environment = os.environ | {
        "LIBGC_LOG_LEVEL": "1",
        "LIBJS_JIT": "on,perf-map" if args.jit == "on" else "off",
    }
    metadata = {
        "runtime": str(runtime),
        "sha256": hashlib.sha256(runtime.read_bytes()).hexdigest(),
        "platform": platform.platform(),
        "machine": platform.machine(),
        "processor_count": os.cpu_count(),
        "rounds": args.rounds,
        "idle_seconds": args.idle_seconds,
        "environment": {key: environment[key] for key in ["LIBGC_LOG_LEVEL", "LIBJS_JIT"]},
        "git_head": subprocess.check_output(["git", "rev-parse", "HEAD"], text=True).strip(),
        "git_diff_sha256": hashlib.sha256(subprocess.check_output(["git", "diff"])).hexdigest(),
    }
    (args.output / "metadata.json").write_text(json.dumps(metadata, indent=2) + "\n")
    observations = []

    with tempfile.TemporaryDirectory(prefix="tuki-memory-") as temporary:
        script = Path(temporary) / "workload.mjs"
        script.write_text(source)

        with (args.output / "gc.log").open("w") as diagnostics:
            started = time.time()
            process = subprocess.Popen(
                [str(runtime), str(script)],
                env=environment,
                stdout=subprocess.PIPE,
                stderr=diagnostics,
                text=True,
            )
            perf_map = Path(f"/tmp/perf-{process.pid}.map")

            def owns_perf_map():
                return (
                    args.jit == "on"
                    and perf_map.exists()
                    and perf_map.stat().st_mtime >= started
                )

            try:
                for line in process.stdout:
                    observation = json.loads(line)
                    observations.append(observation)

                    if observation.get("phase") == "work" and observation["round"] in {
                        0, args.rounds - 1
                    }:
                        snapshot(process.pid, args.output / f"work-{observation['round']}.txt")
                    if (
                        observation.get("phase") == "idle"
                        and observation["second"] in {1, args.idle_seconds - 1}
                        and observation["second"] < args.idle_seconds
                    ):
                        snapshot(process.pid, args.output / f"idle-{observation['second']}.txt")
                    if owns_perf_map():
                        shutil.copyfile(perf_map, args.output / "jit.map")

                code = process.wait(timeout=30)

                if code:
                    raise RuntimeError(f"Tuki exited with {code}; see gc.log")
            finally:
                if process.poll() is None:
                    process.kill()
                    process.wait()
                if owns_perf_map():
                    perf_map.unlink()

    (args.output / "observations.json").write_text(json.dumps(observations, indent=2) + "\n")
    samples = next(item["samples"] for item in observations if "samples" in item)
    summary = {
        "first_rss": samples[0],
        "last_rss": samples[-1],
        "peak_rss": max(samples),
        "last_100_median": statistics.median(samples[-100:]),
        "idle_rss": [item["rss"] for item in observations if item.get("phase") == "idle"],
    }
    (args.output / "summary.json").write_text(json.dumps(summary, indent=2) + "\n")
    print(json.dumps(summary))


if __name__ == "__main__":
    main()

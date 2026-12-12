"""Measure the events extension and timer dispatch against preserved release binaries and Node.

The before binaries predate the events extension, so they run only the startup and timer
workloads. The event workloads compare the after binaries with Node.
"""

import argparse
import json
import platform
import shutil
import subprocess
import tempfile
from pathlib import Path

from node_compat import measure, write


def workloads(root):
    scripts = {
        "startup_javascript": write(root, "startup.js", "void 0;\n"),
    }

    scripts["first_dispatch"] = write(
        root,
        "first-dispatch.mjs",
        """const target = new EventTarget();
let calls = 0;

target.addEventListener('test', () => calls++);
target.dispatchEvent(new Event('test'));

if (calls !== 1) throw new Error('Listener did not run');
""",
    )

    scripts["dispatch"] = write(
        root,
        "dispatch.mjs",
        """const target = new EventTarget();
let calls = 0;

for (let index = 0; index < 3; index++) {
    target.addEventListener('test', () => calls++);
}

for (let index = 0; index < 100000; index++) {
    target.dispatchEvent(new Event('test'));
}

if (calls !== 300000) throw new Error('Wrong call count');
""",
    )

    scripts["add_remove_listeners"] = write(
        root,
        "add-remove.mjs",
        """const target = new EventTarget();
const listeners = [];

for (let index = 0; index < 1000; index++) {
    listeners.push(() => {});
}

for (let round = 0; round < 100; round++) {
    for (const listener of listeners) target.addEventListener('test', listener);
    for (const listener of listeners) target.removeEventListener('test', listener);
}
""",
    )

    scripts["abort_controllers"] = write(
        root,
        "abort-controllers.mjs",
        """let aborted = 0;

for (let index = 0; index < 100000; index++) {
    const controller = new AbortController();

    controller.signal.addEventListener('abort', () => aborted++);
    controller.abort();
}

if (aborted !== 100000) throw new Error('Wrong abort count');
""",
    )

    # A long-lived signal combined with a short-lived one per request, as fetch wrappers do.
    scripts["abort_signal_any"] = write(
        root,
        "abort-signal-any.mjs",
        """const shutdown = new AbortController();
let aborted = 0;

for (let index = 0; index < 100000; index++) {
    const request = new AbortController();
    const signal = AbortSignal.any([shutdown.signal, request.signal]);

    signal.addEventListener('abort', () => aborted++);
    request.abort();
}

if (aborted !== 100000) throw new Error('Wrong abort count');
""",
    )

    scripts["timeout_signals"] = write(
        root,
        "timeout-signals.mjs",
        """let aborted = 0;

await new Promise((resolve) => {
    const keepAlive = setInterval(() => {}, 1000);

    for (let index = 0; index < 10000; index++) {
        AbortSignal.timeout(1).addEventListener('abort', () => {
            if (++aborted === 10000) {
                clearInterval(keepAlive);
                resolve();
            }
        });
    }
});
""",
    )

    # Timer dispatch, which the scheduler's referenced-task accounting is on the path of.
    scripts["immediate_chain"] = write(
        root,
        "immediate-chain.mjs",
        """let remaining = 200000;

await new Promise((resolve) => {
    const next = () => (--remaining === 0 ? resolve() : setImmediate(next));

    setImmediate(next);
});
""",
    )

    scripts["concurrent_timeouts"] = write(
        root,
        "concurrent-timeouts.mjs",
        """let remaining = 20000;

await new Promise((resolve) => {
    for (let index = 0; index < 20000; index++) {
        setTimeout(() => --remaining === 0 && resolve(), 1);
    }
});
""",
    )

    return scripts


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--before", type=Path, required=True)
    parser.add_argument("--after", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--warmups", type=int, default=3)
    parser.add_argument("--samples", type=int, default=20)
    parser.add_argument("--rss-samples", type=int, default=5)
    args = parser.parse_args()

    if min(args.warmups, args.samples, args.rss_samples) < 1:
        parser.error("sample and warmup counts must be positive")

    binaries = {}

    for phase, directory in [("before", args.before), ("after", args.after)]:
        for configuration in ["typescript", "javascript"]:
            binaries[f"{phase}_{configuration}"] = (directory / f"tuki-{configuration}").resolve()

    node = shutil.which("node")

    # Version managers install a shim that must keep its own path, so do not resolve it.
    if node is not None:
        binaries["node"] = Path(node)

    with tempfile.TemporaryDirectory(prefix="tuki-events-benchmark-") as directory:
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

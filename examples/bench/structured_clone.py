"""Measure structuredClone() against preserved release binaries and Node.

The before binaries predate `structuredClone()`, so they only run the startup workloads.
The clone workloads compare the after binaries with Node.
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

    scripts["first_clone"] = write(
        root,
        "first-clone.mjs",
        """const copy = structuredClone({ value: 1 });

if (copy.value !== 1) throw new Error('Wrong copy');
""",
    )

    scripts["first_clone_with_transfer"] = write(
        root,
        "first-transfer.mjs",
        """const buffer = new ArrayBuffer(8);
const copy = structuredClone(buffer, { transfer: [buffer] });

if (copy.byteLength !== 8) throw new Error('Wrong copy');
""",
    )

    # The claims object that jose clones for each verified token.
    scripts["small_objects"] = write(
        root,
        "small-objects.mjs",
        """const claims = { sub: 'user-1234', iat: 1700000000, exp: 1700003600, aud: ['api', 'web'] };
let copy;

for (let index = 0; index < 100000; index++) {
    copy = structuredClone(claims);
}

if (copy.aud[1] !== 'web') throw new Error('Wrong copy');
""",
    )

    scripts["object_graph"] = write(
        root,
        "object-graph.mjs",
        """const items = [];

for (let index = 0; index < 1000; index++) {
    items.push({
        id: index,
        name: `item ${index}`,
        tags: ['a', 'b'],
        created: new Date(index),
        scores: new Map([['x', index]]),
    });
}

const graph = { items, first: items[0] };
let copy;

for (let index = 0; index < 200; index++) {
    copy = structuredClone(graph);
}

if (copy.first !== copy.items[0]) throw new Error('Wrong copy');
""",
    )

    scripts["large_string"] = write(
        root,
        "large-string.mjs",
        """const text = 'x'.repeat(1024 * 1024) + '\\u00e9';
let copy;

for (let index = 0; index < 200; index++) {
    copy = structuredClone({ text });
}

if (copy.text.length !== text.length) throw new Error('Wrong copy');
""",
    )

    scripts["buffer_copy"] = write(
        root,
        "buffer-copy.mjs",
        """const view = new Uint8Array(16 * 1024 * 1024);
let copy;

for (let index = 0; index < 50; index++) {
    copy = structuredClone(view);
}

if (copy.byteLength !== view.byteLength) throw new Error('Wrong copy');
""",
    )

    scripts["buffer_transfer"] = write(
        root,
        "buffer-transfer.mjs",
        """let buffer = new ArrayBuffer(16 * 1024 * 1024);

for (let index = 0; index < 1000; index++) {
    buffer = structuredClone(buffer, { transfer: [buffer] });
}

if (buffer.byteLength !== 16 * 1024 * 1024) throw new Error('Wrong copy');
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

    with tempfile.TemporaryDirectory(prefix="tuki-structured-clone-benchmark-") as directory:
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

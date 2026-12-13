"""Compare public CPU/glob calls in release Tuki, Node 24 and Bun.

The historical JavaScript matcher is loaded as a standalone TypeScript module with
public equivalents of its captured intrinsics. Only valid arguments are benchmarked.
Pattern and path generation, module loading and warmup are outside the timed region.
"""

import argparse
import hashlib
import json
import platform
import re
import shutil
import statistics
import subprocess
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
PREVIOUS_JS = "110d0db^:extensions/node/js/path_glob.ts"


def historical_matcher(directory):
    source = subprocess.check_output(
        ["git", "show", PREVIOUS_JS], cwd=ROOT, text=True,
    )
    source = source.replace("import { primordials } from 'tuki:core/primordials';", "")
    source = source.replace("import { validateString } from 'tuki:node/errors';", "")
    names = re.search(r"const \{(.*?)\} = primordials;", source, re.S).group(1)
    captures = []
    for name in (name.strip() for name in names.split(",") if name.strip()):
        owner, method = name.split("Prototype")
        method = method[0].lower() + method[1:]
        captures.append(f"const {name} = Function.call.bind({owner}.prototype.{method});")
    source = re.sub(r"const \{.*?\} = primordials;", "\n".join(captures), source, count=1, flags=re.S)
    source = "function validateString(value, name) {\n" + (
        "    if (typeof value !== 'string') throw new TypeError(name);\n}\n"
    ) + source
    target = directory / "previous.ts"
    target.write_text(source)
    return target


def script(directory, previous):
    target = directory / "benchmark.mjs"
    target.write_text(
        "import { matchGlob as previousMatch } from " + json.dumps(previous.as_uri()) + ";\n"
        + """import path from 'node:path';
import os from 'node:os';
const mode = process.argv[2];
const unique = process.argv[3] === 'unique';
const historical = process.argv[4] === 'previous';
const match = historical ? (path, pattern) => previousMatch(path, pattern, false)
    : path.posix.matchesGlob;
const iterations = mode.startsWith('cpu') ? 5000 : 10000;
const fixtures = [];
for (let i = 0; i < iterations + 200; i++) {
    const index = unique ? i : 0;
    switch (mode) {
        case 'simple': fixtures.push([`src/a/file${index}.js`, `src/*/file${index}.js`]); break;
        case 'globstar': fixtures.push([`src/a/b/file${index}.js`, `src/**/file${index}.js`]); break;
        case 'unicode': fixtures.push([`日本/語/café${index}.ts`, `日本/**/café${index}.ts`]); break;
        case 'extglob': fixtures.push([`src/a/one${index}.js`, `src/**/@(one${index}|two${index}).js`]); break;
    }
}
let checksum = 0;
function call(i) {
    if (mode === 'cpu-length') return os.cpus().length;
    if (mode === 'cpu-full') {
        let sum = 0;
        for (const cpu of os.cpus()) {
            sum += cpu.model.length + cpu.speed;
            for (const key of ['user', 'nice', 'sys', 'idle', 'irq']) sum += cpu.times[key];
        }
        return sum;
    }
    return Number(match(fixtures[i][0], fixtures[i][1]));
}
for (let i = 0; i < 200; i++) checksum += call(iterations + i);
const start = process.hrtime.bigint();
for (let i = 0; i < iterations; i++) checksum += call(i);
const ns = Number(process.hrtime.bigint() - start);
console.log(JSON.stringify({ mode, unique, iterations, checksum, ns_per_call: ns / iterations }));
"""
    )
    return target


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--before", type=Path, required=True)
    parser.add_argument("--after", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    executables = {
        "previous-native": str(args.before.resolve()),
        "tuki": str(args.after.resolve()),
        "node": shutil.which("node"),
        "bun": shutil.which("bun"),
        "previous-js": str(args.after.resolve()),
    }
    measurements = []
    with tempfile.TemporaryDirectory(prefix="tuki-api-bench-") as temporary:
        directory = Path(temporary)
        previous = historical_matcher(directory)
        target = script(directory, previous)
        # Node and Bun cannot import the historical TS file as Tuki does. Their
        # scripts use only their built-in path implementation.
        public = directory / "public.mjs"
        public.write_text(target.read_text().replace(
            "import { matchGlob as previousMatch } from " + json.dumps(previous.as_uri()) + ";",
            "const previousMatch = undefined;",
        ))
        for workload in ["cpu-length", "cpu-full", "simple", "globstar", "unicode", "extglob"]:
            for unique in ([False] if workload.startswith("cpu") else [False, True]):
                names = list(executables)
                if workload.startswith("cpu"):
                    names = ["tuki", "node", "bun"]
                for round_ in range(7):
                    order = names[round_ % len(names):] + names[:round_ % len(names)]
                    for name in order:
                        executable = executables[name]
                        if executable is None:
                            raise RuntimeError(f"Missing benchmark runtime: {name}")
                        command = [executable, str(target if name == "previous-js" else public),
                                   workload, "unique" if unique else "repeated",
                                   "previous" if name == "previous-js" else "native"]
                        result = subprocess.run(command, text=True, capture_output=True, check=True)
                        value = json.loads(result.stdout)
                        measurements.append({"runtime": name, "round": round_, **value})
    summary = []
    keys = sorted({(row["runtime"], row["mode"], row["unique"]) for row in measurements})
    for runtime, mode, unique in keys:
        rows = [row for row in measurements
                if (row["runtime"], row["mode"], row["unique"]) == (runtime, mode, unique)]
        values = [row["ns_per_call"] for row in rows]
        summary.append({"runtime": runtime, "mode": mode, "unique": unique,
                        "median_ns": statistics.median(values),
                        "min_ns": min(values), "max_ns": max(values)})
    metadata = {"platform": platform.platform(), "machine": platform.machine(),
                "node": subprocess.check_output([executables["node"], "--version"], text=True).strip(),
                "bun": subprocess.check_output([executables["bun"], "--version"], text=True).strip(),
                "previous_js": PREVIOUS_JS,
                "binaries": {name: {"path": binary, "sha256": hashlib.sha256(Path(binary).read_bytes()).hexdigest()}
                             for name, binary in executables.items() if binary}}
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(json.dumps({"metadata": metadata, "summary": summary,
                                       "samples": measurements}, indent=2) + "\n")
    for row in summary:
        print(f'{row["runtime"]:16} {row["mode"]:12} {str(row["unique"]):5} {row["median_ns"]:10.1f} ns')


if __name__ == "__main__":
    main()

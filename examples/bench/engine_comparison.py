"""Compare complete Tuki executables across engines with identical, interleaved workloads.

Each workload runs in a fresh process. The harness records wall time, user and system
CPU time, and peak RSS for every process. Workloads that time their own phases print
one JSON object, which is stored with the sample. Engine order alternates between rounds.

Example:

    python3 examples/bench/engine_comparison.py \\
        --binary quickjs=target/quickjs-baseline/tuki-quickjs \\
        --binary libjs=target/release/tuki \\
        --churn quickjs=target/quickjs-baseline/runtime_churn \\
        --churn libjs=target/release/examples/runtime_churn \\
        --output docs/benchmarks/engine-migration/new-directory
"""

import argparse
import hashlib
import json
import os
import platform
import statistics
import subprocess
import sys
import tempfile
import threading
import time
from pathlib import Path

REPOSITORY = Path(__file__).resolve().parents[2]
NPM_ROOT = REPOSITORY / "tests/npm-smoke"

TIMER = """
const now = () => Number(process.hrtime.bigint()) / 1e6;
const report = (value) => console.log(JSON.stringify(value));
"""


def write(root, name, source):
    path = root / name
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(source)

    return path


def module_graphs(root):
    # A fan-out graph: deep require() chains overflow QuickJS's native stack.
    write(root, "esm/shared.mjs", "export const base = 1;\n")
    write(root, "cjs/shared.cjs", "exports.base = 1;\n")
    imports = []
    requires = []

    for index in range(200):
        write(
            root,
            f"esm/m{index}.mjs",
            f"import {{ base }} from './shared.mjs';\nexport const value = base + {index};\n",
        )
        write(
            root,
            f"cjs/c{index}.cjs",
            f"const {{ base }} = require('./shared.cjs');\nexports.value = base + {index};\n",
        )
        imports.append(f"import {{ value as v{index} }} from './m{index}.mjs';")
        requires.append(f"total += require('./c{index}.cjs').value;")

    check = "if (total !== 20100) throw new Error('bad');\n"
    sum_imports = " + ".join(f"v{index}" for index in range(200))
    write(root, "esm/main.mjs", "\n".join(imports) + f"\nconst total = {sum_imports};\n" + check)
    write(root, "cjs/main.cjs", "let total = 0;\n" + "\n".join(requires) + "\n" + check)


def workloads(root):
    module_graphs(root)
    scripts = {}

    def add(name, filename, source, timed=True):
        scripts[name] = write(root, filename, (TIMER if timed else "") + source)

    add("startup-empty", "startup-empty.js", "", timed=False)
    add(
        "startup-typescript",
        "startup-typescript.ts",
        "interface Point { x: number; y: number }\nconst point: Point = { x: 1, y: 2 };\n"
        "if (point.x + point.y !== 3) throw new Error('bad');\n",
        timed=False,
    )
    add("startup-console", "startup-console.js", "console.log('hello');\n", timed=False)
    scripts["esm-graph-200"] = root / "esm/main.mjs"
    scripts["cjs-graph-200"] = root / "cjs/main.cjs"
    write(root, "cached/value.mjs", "export const value = 1;\n")
    write(root, "cached/value.cjs", "exports.value = 1;\n")
    add(
        "cached-dynamic-import",
        "cached/import.mjs",
        """
let start = now();
await import('./value.mjs');
const first = now() - start;
start = now();
for (let index = 0; index < 20000; index++) await import('./value.mjs');
report({ first_ms: first, repeated_ms: now() - start, repeats: 20000 });
""",
    )
    add(
        "cached-require",
        "cached/require.cjs",
        """
let start = now();
require('./value.cjs');
const first = now() - start;
start = now();
for (let index = 0; index < 200000; index++) require('./value.cjs');
report({ first_ms: first, repeated_ms: now() - start, repeats: 200000 });
""",
    )
    add(
        "sync-op-calls",
        "sync-op.mjs",
        """
const rounds = [];
for (let round = 0; round < 20; round++) {
    const start = now();
    for (let index = 0; index < 20000; index++) process.hrtime();
    rounds.push(now() - start);
}
const bytes = new Uint8Array(32);
const fill = [];
for (let round = 0; round < 20; round++) {
    const start = now();
    for (let index = 0; index < 20000; index++) crypto.getRandomValues(bytes);
    fill.push(now() - start);
}
const strings = [];
for (let round = 0; round < 20; round++) {
    const start = now();
    for (let index = 0; index < 20000; index++) Buffer.byteLength('hello world, this is text', 'utf8');
    strings.push(now() - start);
}
report({ hrtime_rounds_ms: rounds, random_fill_rounds_ms: fill, byte_length_rounds_ms: strings, calls_per_round: 20000 });
""",
    )
    data_file = write(root, "async/data.txt", "x" * 256)
    add(
        "async-op-calls",
        "async/async-op.mjs",
        f"""
import * as fs from 'node:fs/promises';
const file = {json.dumps(str(data_file))};
let start = now();
for (let index = 0; index < 3000; index++) await fs.readFile(file);
const sequential = now() - start;
start = now();
await Promise.all(Array.from({{ length: 3000 }}, () => fs.readFile(file)));
const concurrent = now() - start;
const data = new Uint8Array(64);
start = now();
for (let index = 0; index < 3000; index++) await crypto.subtle.digest('SHA-256', data);
report({{ sequential_ms: sequential, concurrent_ms: concurrent, digest_sequential_ms: now() - start, calls: 3000 }});
""",
    )
    add(
        "promises",
        "promises.mjs",
        """
const rounds = [];
for (let round = 0; round < 10; round++) {
    const start = now();
    const promises = [];
    for (let index = 0; index < 20000; index++) promises.push(new Promise((resolve) => resolve(index)));
    await Promise.all(promises);
    rounds.push(now() - start);
}
let start = now();
let value = 0;
for (let index = 0; index < 100000; index++) value += await index;
const awaits = now() - start;
start = now();
let chain = Promise.resolve(0);
for (let index = 0; index < 100000; index++) chain = chain.then((value) => value + 1);
await chain;
report({ create_settle_rounds_ms: rounds, await_100k_ms: awaits, then_chain_100k_ms: now() - start });
""",
    )
    add(
        "next-tick",
        "next-tick.mjs",
        """
const start = now();
let remaining = 200000;
await new Promise((resolve) => {
    const tick = () => (--remaining === 0 ? resolve() : process.nextTick(tick));
    process.nextTick(tick);
});
report({ recursive_200k_ms: now() - start });
""",
    )
    add(
        "timers",
        "timers.mjs",
        """
let start = now();
await new Promise((resolve) => {
    let remaining = 2000;
    for (let index = 0; index < 2000; index++) setTimeout(() => --remaining === 0 && resolve(), 0);
});
const timeouts = now() - start;
start = now();
await new Promise((resolve) => {
    let remaining = 20000;
    const step = () => (--remaining === 0 ? resolve() : setImmediate(step));
    setImmediate(step);
});
const immediates = now() - start;
start = now();
await new Promise((resolve) => {
    let count = 0;
    const id = setInterval(() => { if (++count === 50) { clearInterval(id); resolve(); } }, 1);
});
report({ timeouts_2000_ms: timeouts, immediate_chain_20000_ms: immediates, interval_50x1ms_ms: now() - start });
""",
    )
    add(
        "cpu",
        "cpu.mjs",
        """
function fib(n) { return n < 2 ? n : fib(n - 1) + fib(n - 2); }
function mix(iterations) {
    let value = 0;
    for (let index = 0; index < iterations; index++) value = (Math.imul(value, 31) + index) | 0;
    return value;
}
const fibRounds = [];
for (let round = 0; round < 30; round++) { const start = now(); fib(25); fibRounds.push(now() - start); }
const mixRounds = [];
for (let round = 0; round < 30; round++) { const start = now(); mix(1000000); mixRounds.push(now() - start); }
const start = now();
fib(30);
report({ fib25_rounds_ms: fibRounds, mix_1m_rounds_ms: mixRounds, fib30_ms: now() - start });
""",
    )
    add(
        "alloc-gc",
        "alloc.mjs",
        """
const rounds = [];
let keep = null;
for (let round = 0; round < 12; round++) {
    const start = now();
    let list = null;
    for (let index = 0; index < 300000; index++) list = { index, next: list, text: 'x' + (index & 255) };
    keep = list;
    rounds.push(now() - start);
}
const start = now();
const maps = [];
for (let index = 0; index < 100000; index++) maps.push(new Map([[index, [index]]]));
report({ linked_300k_rounds_ms: rounds, maps_100k_ms: now() - start, retained: keep.index });
""",
    )
    add(
        "typed-buffer",
        "typed.mjs",
        """
const text = 'abcdefghij'.repeat(100000);
const rounds = { from: [], hex: [], concat: [], typed: [] };
for (let round = 0; round < 10; round++) {
    let start = now();
    const buffer = Buffer.from(text, 'utf8');
    rounds.from.push(now() - start);
    start = now();
    const hex = buffer.toString('hex');
    rounds.hex.push(now() - start);
    start = now();
    Buffer.concat([buffer, buffer, Buffer.from(hex.slice(0, 1000), 'hex')]);
    rounds.concat.push(now() - start);
    start = now();
    const array = new Float64Array(1000000);
    for (let index = 0; index < array.length; index++) array[index] = index * 0.5;
    let sum = 0;
    for (let index = 0; index < array.length; index++) sum += array[index];
    if (sum <= 0) throw new Error('bad');
    rounds.typed.push(now() - start);
}
report(rounds);
""",
    )
    add(
        "npm-packages",
        "npm.mjs",
        f"""
import {{ createRequire }} from 'node:module';
const require = createRequire({json.dumps(str(NPM_ROOT / 'package.json'))});
let start = now();
const _ = require('lodash');
const semver = require('semver');
const {{ z }} = require('zod');
const load = now() - start;
start = now();
const schema = z.object({{ name: z.string(), age: z.number().int().nonnegative(), tags: z.array(z.string()) }});
const people = Array.from({{ length: 20000 }}, (_, index) => ({{ name: 'p' + index, age: index % 90, tags: ['a', 'b'] }}));
let valid = 0;
for (const person of people) if (schema.safeParse(person).success) valid++;
const zod = now() - start;
start = now();
const grouped = _.groupBy(people, (person) => person.age % 10);
const sorted = _.sortBy(people, ['age', 'name']).slice(0, 10);
const lodash = now() - start;
start = now();
const versions = Array.from({{ length: 20000 }}, (_, index) => `1.${{index % 50}}.${{index % 7}}`);
const matching = versions.filter((version) => semver.satisfies(version, '^1.10.0')).length;
report({{ load_ms: load, zod_20k_ms: zod, lodash_ms: lodash, semver_20k_ms: now() - start,
    checks: [valid, Object.keys(grouped).length, sorted.length, matching] }});
""",
    )
    add(
        "sustained-memory",
        "sustained.mjs",
        """
const samples = [];
for (let round = 0; round < 40; round++) {
    let data = [];
    for (let index = 0; index < 50000; index++) data.push({ index, values: [index, index + 1] });
    data = null;
    await new Promise((resolve) => setTimeout(resolve, 5));
    samples.push(process.memoryUsage().rss);
}
report({ rss_samples: samples });
""",
    )
    add("idle", "idle.mjs", "setTimeout(() => {}, 2000);\n", timed=False)
    add(
        "idle-after-work",
        "idle-after-work.mjs",
        """
function fib(n) { return n < 2 ? n : fib(n - 1) + fib(n - 2); }
for (let round = 0; round < 20; round++) fib(24);
let list = null;
for (let index = 0; index < 500000; index++) list = { index, next: list };
list = null;
setTimeout(() => {}, 2000);
""",
    )

    return scripts


def thread_count(pid):
    if platform.system() == "Darwin":
        output = subprocess.run(["ps", "-M", "-p", str(pid)], capture_output=True, text=True).stdout

        return max(len(output.strip().splitlines()) - 1, 0)

    try:
        return len(os.listdir(f"/proc/{pid}/task"))
    except OSError:
        return None


def run_process(command, cwd, sample_threads_after=None):
    start = time.perf_counter()
    process = subprocess.Popen(
        command,
        cwd=cwd,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
    )
    threads = []

    if sample_threads_after is not None:
        def sample():
            for delay in sample_threads_after:
                time.sleep(delay)

                if process.poll() is None:
                    threads.append(thread_count(process.pid))

        sampler = threading.Thread(target=sample)
        sampler.start()
    else:
        sampler = None

    stdout = process.stdout.read()
    stderr = process.stderr.read()
    _, status, usage = os.wait4(process.pid, 0)
    wall = time.perf_counter() - start

    if sampler is not None:
        sampler.join()

    if status != 0:
        raise RuntimeError(f"{command} failed with {status}: {stderr.decode(errors='replace')}")

    # macOS reports bytes; Linux reports kilobytes.
    rss = usage.ru_maxrss if platform.system() == "Darwin" else usage.ru_maxrss * 1024
    lines = stdout.decode(errors="replace").strip().splitlines()
    reported = None

    if lines:
        try:
            reported = json.loads(lines[-1])
        except json.JSONDecodeError:
            reported = None

    return {
        "wall_ms": wall * 1000,
        "user_s": usage.ru_utime,
        "system_s": usage.ru_stime,
        "max_rss_bytes": rss,
        "threads": threads or None,
        "reported": reported,
    }


def describe(values):
    values = [value for value in values if value is not None]

    if not values:
        return None

    return {
        "median": statistics.median(values),
        "min": min(values),
        "max": max(values),
        "stdev": statistics.stdev(values) if len(values) > 1 else 0.0,
        "samples": len(values),
    }


def summarize(raw):
    summary = {}

    for label, results in raw.items():
        summary[label] = {}

        for name, samples in results.items():
            entry = {
                "wall_ms": describe([sample["wall_ms"] for sample in samples]),
                "cpu_s": describe([sample["user_s"] + sample["system_s"] for sample in samples]),
                "max_rss_mib": describe([sample["max_rss_bytes"] / 1048576 for sample in samples]),
            }
            threads = [max(sample["threads"]) for sample in samples if sample.get("threads")]

            if threads:
                entry["threads"] = describe(threads)

            reported = [sample["reported"] for sample in samples if isinstance(sample.get("reported"), dict)]

            if reported:
                fields = {}

                for key in reported[0]:
                    values = [report.get(key) for report in reported]

                    if all(isinstance(value, (int, float)) for value in values):
                        fields[key] = describe(values)
                    elif all(isinstance(value, list) and value for value in values):
                        if all(isinstance(item, (int, float)) for value in values for item in value):
                            fields[key + "[first]"] = describe([value[0] for value in values])
                            fields[key + "[last]"] = describe([value[-1] for value in values])
                            fields[key + "[median]"] = describe([statistics.median(value) for value in values])
                    elif all(isinstance(value, dict) for value in values):
                        for inner in values[0]:
                            series = [value.get(inner) for value in values]

                            if all(isinstance(item, list) and item for item in series):
                                fields[f"{key}.{inner}[first]"] = describe([item[0] for item in series])
                                fields[f"{key}.{inner}[median]"] = describe([statistics.median(item) for item in series])

                entry["reported"] = fields

            summary[label][name] = entry

    return summary


def binary_info(path):
    data = path.read_bytes()
    info = {"path": str(path), "bytes": len(data), "sha256": hashlib.sha256(data).hexdigest()}

    if platform.system() == "Darwin":
        info["linkage"] = subprocess.run(["otool", "-L", str(path)], capture_output=True, text=True).stdout
    else:
        info["linkage"] = subprocess.run(["ldd", str(path)], capture_output=True, text=True).stdout

    return info


def pairs(values, option):
    result = {}

    for value in values or []:
        label, separator, path = value.partition("=")

        if not separator:
            raise SystemExit(f"{option} expects LABEL=PATH")

        result[label] = Path(path).resolve()

    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--binary", action="append", required=True, help="LABEL=PATH to a tuki executable")
    parser.add_argument("--churn", action="append", help="LABEL=PATH to a runtime_churn example executable")
    parser.add_argument("--rounds", type=int, default=7)
    parser.add_argument("--only", action="append", help="run only these workloads")
    parser.add_argument("--output", type=Path, required=True, help="new directory for raw samples and summary")
    args = parser.parse_args()
    binaries = pairs(args.binary, "--binary")
    churn = pairs(args.churn, "--churn")
    args.output.mkdir(parents=True, exist_ok=False)
    raw = {label: {} for label in binaries}

    with tempfile.TemporaryDirectory(prefix="tuki-engine-bench-") as temporary:
        root = Path(temporary)
        scripts = workloads(root)

        if args.only:
            scripts = {name: path for name, path in scripts.items() if name in args.only}

        for round_index in range(args.rounds):
            labels = list(binaries)

            if round_index % 2:
                labels.reverse()

            for name, script in scripts.items():
                for label in labels:
                    sample_threads = [1.0] if name.startswith("idle") else None
                    sample = run_process([str(binaries[label]), str(script)], script.parent, sample_threads)
                    sample["round"] = round_index
                    raw[label].setdefault(name, []).append(sample)

            for label in labels:
                if label in churn:
                    sample = run_process([str(churn[label]), "200"], REPOSITORY)
                    sample["round"] = round_index
                    raw[label].setdefault("runtime-churn-200", []).append(sample)

            print(f"round {round_index + 1}/{args.rounds} complete", file=sys.stderr)

    metadata = {
        "date": time.strftime("%Y-%m-%dT%H:%M:%S%z"),
        "platform": platform.platform(),
        "machine": platform.machine(),
        "processor": platform.processor(),
        "python": sys.version,
        "rounds": args.rounds,
        "binaries": {label: binary_info(path) for label, path in binaries.items()},
        "churn": {label: binary_info(path) for label, path in churn.items()},
    }

    if platform.system() == "Darwin":
        metadata["hardware"] = subprocess.run(
            ["sysctl", "-n", "machdep.cpu.brand_string", "hw.model", "hw.memsize", "hw.ncpu"],
            capture_output=True,
            text=True,
        ).stdout.split()

    (args.output / "raw.json").write_text(json.dumps(raw, indent=1) + "\n")
    (args.output / "summary.json").write_text(json.dumps(summarize(raw), indent=1) + "\n")
    (args.output / "metadata.json").write_text(json.dumps(metadata, indent=1) + "\n")


if __name__ == "__main__":
    main()

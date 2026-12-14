#!/usr/bin/env python3
"""Run identical URL workloads with release binaries and retain every sample."""
import argparse
import hashlib
import json
import pathlib
import platform
import statistics
import subprocess
import tempfile
import time


def run(command):
    started = time.perf_counter_ns()
    result = subprocess.run(command, capture_output=True, text=True, check=True)
    return time.perf_counter_ns() - started, result


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--tuki', required=True)
    parser.add_argument('--before')
    parser.add_argument('--baseline', help='Also time a baseline URL implementation')
    parser.add_argument('--baseline-name', default='tuki-rust-patterns')
    parser.add_argument('--node', required=True)
    parser.add_argument('--bun')
    parser.add_argument('--deno')
    parser.add_argument('--rounds', type=int, default=7)
    parser.add_argument('--output', required=True)
    arguments = parser.parse_args()
    root = pathlib.Path(__file__).resolve().parents[2]
    script = root / 'examples/bench/url.mjs'
    runtimes = {
        'tuki': [str(pathlib.Path(arguments.tuki).resolve())],
        'node': [str(pathlib.Path(arguments.node).resolve())],
    }
    if arguments.baseline:
        if (
            arguments.baseline_name in runtimes
            or arguments.baseline_name in ('bun', 'deno')
        ):
            parser.error('--baseline-name must differ from the other runtime names')
        runtimes[arguments.baseline_name] = [str(pathlib.Path(arguments.baseline).resolve())]
    if arguments.bun:
        runtimes['bun'] = [str(pathlib.Path(arguments.bun).resolve())]
    if arguments.deno:
        runtimes['deno'] = [str(pathlib.Path(arguments.deno).resolve()), 'run', '--quiet']
    versions = {}
    for name, command in runtimes.items():
        versions[name] = subprocess.check_output([command[0], '--version'], text=True).strip()
    if versions['node'] != 'v24.22.1':
        raise SystemExit('Use the pinned Node.js v24.22.1 executable')
    results = {
        'machine': platform.platform(),
        'versions': versions,
        'rounds': arguments.rounds,
        'binaries': {},
        'samples': [],
    }
    for name, command in runtimes.items():
        data = pathlib.Path(command[0]).read_bytes()
        results['binaries'][name] = {'bytes': len(data), 'sha256': hashlib.sha256(data).hexdigest()}
    for command in runtimes.values():
        run([*command, str(script)])
    names = list(runtimes)
    with tempfile.TemporaryDirectory(prefix='tuki-url-bench-') as temporary:
        empty = pathlib.Path(temporary) / 'empty.mjs'
        empty.write_text('')
        startup = dict(runtimes)
        if arguments.before:
            startup['tuki-before'] = [str(pathlib.Path(arguments.before).resolve())]
            data = pathlib.Path(arguments.before).read_bytes()
            results['binaries']['tuki-before'] = {'bytes': len(data), 'sha256': hashlib.sha256(data).hexdigest()}
        for round_index in range(arguments.rounds):
            order = names[round_index % len(names):] + names[:round_index % len(names)]
            for name in order:
                elapsed, completed = run([*runtimes[name], str(script)])
                results['samples'].append({
                    'runtime': name, 'round': round_index, 'processNs': elapsed,
                    **json.loads(completed.stdout),
                })
            for name, command in startup.items():
                for repetition in range(3):
                    elapsed, _ = run([*command, str(empty)])
                    results.setdefault('startup', []).append({
                        'runtime': name, 'round': round_index, 'repetition': repetition,
                        'nanoseconds': elapsed,
                    })
    # Every runtime must deliver the same observable work for each measured case.
    checksums = {}
    for sample in results['samples']:
        for timing in sample['timings']:
            key = timing['name']
            signature = (timing['iterations'], timing['checksum'])
            if key in checksums and checksums[key] != signature:
                raise RuntimeError(f'Incomparable benchmark result: {key}: {signature} != {checksums[key]}')
            checksums[key] = signature
    pathlib.Path(arguments.output).write_text(json.dumps(results, indent=2) + '\n')
    for name in names:
        samples = [item for item in results['samples'] if item['runtime'] == name]
        print(name)
        for case in samples[0]['timings']:
            timings = [next(value for value in item['timings'] if value['name'] == case['name']) for item in samples]
            print(f"  {case['name']}: {statistics.median(value['nanoseconds'] / value['iterations'] for value in timings):.0f} ns/op")


if __name__ == '__main__':
    main()

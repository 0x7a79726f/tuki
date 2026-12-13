#!/usr/bin/env python3
"""Compare native and node:http servers with wrk and independently with oha."""
import argparse
import copy
import datetime
import hashlib
import json
import math
import os
import pathlib
import platform
import random
import shutil
import signal
import socket
import statistics
import subprocess
import sys
import tarfile
import time

from http_benchmark.client import Client
from http_benchmark.processes import ManagedProcess, Monitor, descriptor_limit, machine
from http_benchmark.results import save
from http_benchmark.validation import parse_oha, parse_wrk, ready, require_success, verify_response


ROOT = pathlib.Path(__file__).resolve().parents[2]
FIXTURES = ROOT / "examples/bench/http"
DEFAULT_CONNECTIONS = [1, 10, 50, 100, 256, 512, 1024]


def command_output(command):
    return subprocess.check_output(command, text=True, cwd=ROOT).strip()


def sha256(path):
    digest = hashlib.sha256()
    with pathlib.Path(path).open("rb") as source:
        for block in iter(lambda: source.read(1024 * 1024), b""):
            digest.update(block)
    return digest.hexdigest()


def csv_numbers(value, converter=int):
    result = [converter(item) for item in value.split(",")]
    if not result or len(result) != len(set(result)) or any(item <= 0 for item in result):
        raise argparse.ArgumentTypeError("Expected distinct positive comma-separated numbers")
    return result


def threads_for(connections, cores, requested=None):
    if requested is not None:
        if requested < 1 or connections % requested:
            raise ValueError(f"wrk threads {requested} must divide {connections} connections exactly")
        return requested
    maximum = min(connections, max(1, cores // 2))
    return max(value for value in range(1, maximum + 1) if connections % value == 0)


def parse_arguments():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--runtimes", default="node,bun,deno,tuki")
    parser.add_argument("--workloads", default="native,node-compat")
    parser.add_argument("--modes", default="default,jitless")
    parser.add_argument("--tuki", default=str(ROOT / "target/release/tuki"))
    parser.add_argument("--node", default="node")
    parser.add_argument("--bun", default="bun")
    parser.add_argument("--deno", default="deno")
    parser.add_argument("--wrk", default="wrk")
    parser.add_argument("--oha", default="oha")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=3000)
    parser.add_argument("--client-host", help="Server address reachable from the load-generator machine")
    parser.add_argument("--client-ssh", help="Run wrk/oha on an already accessible SSH machine")
    parser.add_argument("--client-python", default="python3")
    parser.add_argument("--connections", type=csv_numbers, default=DEFAULT_CONNECTIONS)
    parser.add_argument("--threads", type=int, help="wrk threads; must divide every connection count")
    parser.add_argument("--warmup", type=int, default=5)
    parser.add_argument("--duration", type=int, default=15)
    parser.add_argument("--repetitions", type=int, default=3)
    parser.add_argument("--seed", type=int, default=20261214)
    parser.add_argument("--timeout", type=int, default=5, help="Per-request timeout in seconds")
    parser.add_argument("--capacity-connections", type=int, default=256)
    parser.add_argument("--capacity-threads", type=csv_numbers, default=[1, 2, 4, 8])
    parser.add_argument("--capacity-duration", type=int, default=3)
    parser.add_argument("--capacity-repetitions", type=int, default=2)
    parser.add_argument("--verification-connections", type=int, default=100)
    parser.add_argument("--verification-duration", type=int, default=5)
    parser.add_argument("--rates", type=csv_numbers, default=[], help="Common fixed oha request rates")
    parser.add_argument("--rate-fractions", type=lambda value: csv_numbers(value, float), default=[],
                        help="Common rates from fractions of the slowest measured mode's saturation")
    parser.add_argument("--phase", choices=["all", "validate", "capacity", "primary", "verification", "fixed"], default="all")
    parser.add_argument("--output", type=pathlib.Path, default=ROOT / "artifacts/reports/benchmarks/http-native")
    parser.add_argument("--resume", action="store_true")
    parser.add_argument("--smoke", action="store_true", help="Short validation only; not a full baseline")
    parser.add_argument("--build", action="store_true", help="Build Tuki in release mode first")
    args = parser.parse_args()
    if platform.system() not in ("Darwin", "Linux"):
        parser.error("This wrk comparison supports macOS and Linux, not Windows")
    if args.repetitions < 3 and not args.smoke:
        parser.error("Use at least three repetitions, or --smoke for validation only")
    for name in ("duration", "warmup", "timeout", "capacity_duration", "capacity_repetitions", "verification_duration"):
        if getattr(args, name) < 1:
            parser.error(f"--{name.replace('_', '-')} must be positive")
    if not 1 <= args.port <= 65535:
        parser.error("Port must be between 1 and 65535")
    if args.client_ssh and not args.client_host:
        parser.error("--client-ssh requires --client-host with the server's reachable address")
    if any(value >= 1 for value in args.rate_fractions):
        parser.error("Rate fractions must be below one")
    if args.smoke:
        args.warmup = 1
        args.duration = 2
        args.repetitions = 1
    args.output = args.output.resolve()
    return args


def detect_runtimes(args):
    runtimes = {}
    for name in args.runtimes.split(","):
        if name not in ("node", "bun", "deno", "tuki") or name in runtimes:
            raise ValueError(f"Unknown or duplicate runtime: {name}")
        found = shutil.which(getattr(args, name))
        if found is None:
            raise RuntimeError(f"Missing runtime {name}: {getattr(args, name)}")
        executable = pathlib.Path(found).resolve()
        if name == "node":
            executable = pathlib.Path(command_output([found, "-p", "process.execPath"]))
        version = command_output([str(executable), "--version"])
        runtimes[name] = {
            "executable": str(executable), "version": version,
            "sha256": sha256(executable), "bytes": executable.stat().st_size,
        }
    if "tuki" in runtimes:
        build = json.loads(command_output([
            runtimes["tuki"]["executable"], "-p",
            "JSON.stringify({commit:process.versions.tukiCommitHash,libjs:process.versions.libjs,debug:process.features.debug})",
        ]))
        if build["debug"]:
            raise ValueError("Tuki is a debug binary; build and use --release")
        runtimes["tuki"]["build"] = build
    return runtimes


def variants(args, runtimes):
    result = []
    for workload in args.workloads.split(","):
        if workload not in ("native", "node-compat"):
            raise ValueError(f"Unknown workload: {workload}")
        for mode in args.modes.split(","):
            if mode not in ("default", "jitless"):
                raise ValueError(f"Unknown mode: {mode}")
            for runtime, binary in runtimes.items():
                if runtime == "bun" and mode == "jitless":
                    continue
                command = [binary["executable"]]
                if runtime == "deno":
                    command += ["run", "--quiet", "--no-check", "--allow-net"]
                    if mode == "jitless":
                        command.append("--v8-flags=--jitless")
                elif mode == "jitless":
                    command.append("--jitless")
                fixture = "node" if workload == "node-compat" else runtime
                command += [str(FIXTURES / f"{fixture}.mjs"), args.host, str(args.port)]
                result.append({"runtime": runtime, "mode": mode, "workload": workload, "command": command})
    keys = [(entry["runtime"], entry["mode"], entry["workload"]) for entry in result]
    if len(set(keys)) != len(result):
        raise ValueError("Duplicate benchmark variants")
    return result


def variant_key(variant):
    return f"{variant['workload']}/{variant['mode']}/{variant['runtime']}"


def listener_released(host, port):
    family = socket.AF_INET6 if ":" in host else socket.AF_INET
    with socket.socket(family, socket.SOCK_STREAM) as listener:
        listener.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        listener.bind((host, port))


def trial_id(variant, phase, connections, threads, repetition, rate):
    return f"{phase}-{variant['workload']}-{variant['mode']}-{variant['runtime']}-c{connections}-t{threads}-q{rate or 0}-r{repetition}"


class Benchmark:
    def __init__(self, args):
        self.args = args
        self.directory = args.output
        self.directory.mkdir(parents=True, exist_ok=True)
        self.probe_host = {"0.0.0.0": "127.0.0.1", "::": "::1"}.get(args.host, args.host)
        client_host = args.client_host or self.probe_host
        authority = f"[{client_host}]" if ":" in client_host else client_host
        self.url = f"http://{authority}:{args.port}/"
        self.client = Client(args.wrk, args.oha, max(args.connections), args.client_ssh, args.client_python)
        self.cores = self.client.metadata["machine"]["logicalCores"]
        self.runtimes = detect_runtimes(args)
        self.variants = variants(args, self.runtimes)
        self.random = random.Random(args.seed)
        self.report = self.initial_report()
        self.samples = self.report["samples"]
        self.finished = {sample["id"] for sample in self.samples}
        self.closed = False
        listener_released(args.host, args.port)
        if args.resume:
            for _ in range(self.report["shuffleCount"]):
                values = list(range(len(self.variants)))
                self.random.shuffle(values)

    def initial_report(self):
        config = {key: value for key, value in vars(self.args).items() if key not in ("output", "resume", "phase", "build")}
        config["connections"] = list(config["connections"])
        sources = {}
        files = [pathlib.Path(__file__), *FIXTURES.glob("*.mjs"), FIXTURES / "wrk.lua", FIXTURES / "charts.html"]
        files += list((ROOT / "examples/bench/http_benchmark").glob("*.py"))
        for source in sorted(files):
            sources[str(source.relative_to(ROOT))] = sha256(source)
        patch = subprocess.check_output(["git", "diff", "HEAD", "--", "extensions", "crates"], cwd=ROOT)
        identities = {name: value["sha256"] for name, value in self.runtimes.items()}
        filename = self.directory / "results.json"
        if filename.exists():
            if not self.args.resume:
                raise ValueError(f"Results already exist: {filename}; select a new output or --resume")
            report = json.loads(filename.read_text())
            old = report["metadata"]
            if (report["config"] != config or old["sources"] != sources
                    or old["runtimeIdentities"] != identities
                    or old["runtimePatchSha256"] != hashlib.sha256(patch).hexdigest()
                    or old["client"]["machine"]["logicalCores"] != self.cores):
                raise ValueError("Cannot resume with changed sources, binaries, machine or configuration")
            return report
        (self.directory / "runtime-correctness.patch").write_bytes(patch)
        snapshot_directory = self.directory / "sources"
        for source in files:
            target = snapshot_directory / source.relative_to(ROOT)
            target.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(source, target)
        started = datetime.datetime.now(datetime.timezone.utc).isoformat()
        tuki = self.runtimes.get("tuki", {}).get("build", {})
        return {
            "schemaVersion": 1, "kind": "http-server", "config": config,
            "shuffleCount": 0, "samples": [], "summary": [], "capacity": {},
            "metadata": {
                "startedAt": started,
                "baselineProtocolSatisfied": (
                    self.args.warmup >= 5 and self.args.duration >= 15
                    and self.args.repetitions >= 3 and not self.args.smoke
                ),
                "serverMachine": machine(), "client": self.client.metadata,
                "fileDescriptors": descriptor_limit(max(self.args.connections)),
                "runtimes": self.runtimes, "runtimeIdentities": identities,
                "tukiCommit": tuki.get("commit"), "libjsRevision": tuki.get("libjs"),
                "workingTreeDirty": bool(command_output(["git", "status", "--porcelain"])),
                "runtimePatchSha256": hashlib.sha256(patch).hexdigest(), "sources": sources,
                "environment": {key: os.environ[key] for key in (
                    "NODE_OPTIONS", "NODE_ENV", "LIBJS_JIT", "LIBWASM_JIT", "DENO_JOBS",
                ) if key in os.environ},
                "limitations": [
                    "This constant-response HTTP/1.1 workload does not establish general runtime performance.",
                    "One server process per runtime; normal internal runtime threads are enabled.",
                    "wrk checks status and exact body in a shared Lua response hook; client overhead is part of the capacity analysis.",
                    "Headers and non-pipelined persistent socket reuse are checked before and after each trial.",
                    "Latency statistics are per-run distributions; summary percentiles are medians of run percentiles.",
                    "wrk's closed-loop latency is distinct from oha fixed-rate latency with correction.",
                    "Same-host client and server compete for CPU, memory bandwidth and kernel networking resources.",
                    "Peak RSS is OS getrusage high water over readiness, warmup and measurement; sampled mean RSS covers measurement only.",
                    "CPU 100 percent means one logical CPU; multi-threaded processes can exceed 100 percent.",
                    "Node native and node-compat use exactly the same fixture and command; matching Node trials share the recorded baseline, not extra samples.",
                    "A dirty runtime source tree is identified by the retained correctness patch and binary hashes, not by the commit alone.",
                    "Linux and remote SSH execution require separate validation; this report identifies the platform actually measured.",
                ],
            },
        }

    def persist(self):
        save(self.report, self.directory)

    def generator_command(self, generator, connections, threads, duration, rate):
        executable = self.client.metadata[generator]["executable"]
        if generator == "wrk":
            return [executable, "-t", str(threads), "-c", str(connections), "-d", f"{duration}s",
                    "--timeout", f"{self.args.timeout}s", "--latency", "-H", "Accept-Encoding: identity",
                    "-s", "__WRK_SCRIPT__", self.url]
        command = [executable, "--no-tui", "--output-format", "json", "--http-version", "1.1",
                   "--disable-compression", "--worker-threads", str(threads), "-c", str(connections),
                   "-z", f"{duration}s", "-w", "-t", f"{self.args.timeout}s", "-r", "0"]
        if rate is not None:
            command += ["-q", str(rate), "--latency-correction"]
        return [*command, self.url]

    def run_trial(self, variant, phase, connections, threads, repetition, expected,
                  duration=None, rate=None, warmup=None, generator="wrk"):
        identifier = trial_id(variant, phase, connections, threads, repetition, rate)
        if identifier in self.finished:
            return
        duration = duration or self.args.duration
        warmup = self.args.warmup if warmup is None else warmup
        # These are literally the same Node executable, fixture, flags and load.
        baseline = next((sample for sample in self.samples if (
            variant["runtime"] == "node" and sample["runtime"] == "node"
            and sample["workload"] != variant["workload"]
            and sample["mode"] == variant["mode"] and sample["phase"] == phase
            and sample["connections"] == connections and sample["threads"] == threads
            and sample["repetition"] == repetition and sample.get("offeredRate") == rate
        )), None)
        if baseline:
            sample = {**copy.deepcopy(baseline), "id": identifier, "workload": variant["workload"],
                      "reusedFrom": baseline["id"]}
            self.samples.append(sample)
            self.finished.add(identifier)
            self.persist()
            return
        directory = self.directory / "raw" / identifier
        directory.mkdir(parents=True, exist_ok=False)
        sample = {
            **{key: variant[key] for key in ("workload", "mode", "runtime")},
            "id": identifier, "phase": phase, "generator": generator,
            "connections": connections, "threads": threads, "offeredRate": rate,
            "repetition": repetition, "expectedRepetitions": expected,
            "warmupSeconds": warmup, "requestedDurationSeconds": duration,
            "status": "failed", "rawDirectory": str(directory.relative_to(self.directory)),
            "clientLimited": False,
        }
        child = None
        print(f"START {identifier}", flush=True)
        started = time.monotonic()
        try:
            child = ManagedProcess(variant["command"], directory / "server.stdout", directory / "server.stderr", ROOT)
            before = ready(child, self.probe_host, self.args.port)
            (directory / "preflight.json").write_text(json.dumps(before, indent=2) + "\n")
            if warmup:
                warm_directory = directory / "warmup"
                warm_directory.mkdir()
                command = self.generator_command(generator, connections, threads, warmup, rate)
                result = self.client.run(command, warm_directory, warmup + self.args.timeout + 20)
                metrics = parse_wrk(result["stdout"]) if generator == "wrk" else parse_oha(result["stdout"])
                sample["warmupMetrics"] = metrics
                require_success(metrics)
                if result["resources"]["exitCode"] != 0:
                    raise RuntimeError("Warmup load generator exited unsuccessfully")
            load_directory = directory / "measured"
            load_directory.mkdir()
            with Monitor(child.pid) as monitor:
                result = self.client.run(
                    self.generator_command(generator, connections, threads, duration, rate),
                    load_directory, duration + self.args.timeout + 20,
                )
            sample["client"] = result["resources"]
            sample["server"] = monitor.summary()
            sample["loadCommand"] = result["command"]
            sample["metrics"] = parse_wrk(result["stdout"]) if generator == "wrk" else parse_oha(result["stdout"])
            require_success(sample["metrics"])
            if result["resources"]["exitCode"] != 0:
                raise RuntimeError("Measured load generator exited unsuccessfully")
            if child.poll() is not None:
                raise RuntimeError("Server exited during load")
            after = verify_response(self.probe_host, self.args.port)
            (directory / "postflight.json").write_text(json.dumps(after, indent=2) + "\n")
            sample["clientLimited"] = sample["client"]["cpuPercent"] >= threads * 80
            sample["status"] = "pass"
        except BaseException as error:
            sample["failure"] = f"{type(error).__name__}: {error}"
            if isinstance(error, (KeyboardInterrupt, SystemExit)):
                raise
        finally:
            if child is not None:
                cleanup = child.stop()
                sample["serverLifecycle"] = cleanup
                if "server" in sample:
                    sample["server"]["peakRssBytes"] = cleanup["peakRssBytes"]
                try:
                    listener_released(self.args.host, self.args.port)
                    sample["cleanupVerified"] = True
                except OSError as error:
                    sample["status"] = "failed"
                    sample["failure"] = f"Listener remained bound after server termination: {error}"
                    sample["cleanupVerified"] = False
            sample["wallSeconds"] = time.monotonic() - started
            (directory / "result.json").write_text(json.dumps(sample, indent=2) + "\n")
            self.samples.append(sample)
            self.finished.add(identifier)
            self.persist()
            value = sample.get("metrics", {}).get("successfulRps")
            outcome = f"{value:.1f} successful req/s" if value is not None else sample.get("failure")
            print(f"{sample['status'].upper()} {identifier}: {outcome}", flush=True)

    def ordered_variants(self):
        values = list(self.variants)
        self.random.shuffle(values)
        self.report["shuffleCount"] += 1
        return values

    def validate(self):
        for variant in self.variants:
            self.run_trial(variant, "validation", 10, 2, 0, 1, duration=2, warmup=1)
        failures = [sample for sample in self.samples if sample["phase"] == "validation" and sample["status"] != "pass"]
        if failures:
            raise RuntimeError("Server preflight or short load failed; inspect retained trials before full measurement")

    def capacity(self):
        connections = self.args.capacity_connections
        candidates = [value for value in self.args.capacity_threads if value <= self.cores and connections % value == 0]
        if len(candidates) < 2:
            raise ValueError("Client-capacity check needs at least two valid wrk thread counts")
        for repetition in range(self.args.capacity_repetitions):
            for variant in self.ordered_variants():
                order = list(candidates)
                random.Random(self.args.seed + repetition).shuffle(order)
                for threads in order:
                    self.run_trial(variant, "capacity", connections, threads, repetition,
                                   self.args.capacity_repetitions, self.args.capacity_duration, warmup=1)
        assessments = {}
        for variant in self.variants:
            trials = [sample for sample in self.samples if sample["phase"] == "capacity"
                      and variant_key(sample) == variant_key(variant) and sample["status"] == "pass"]
            by_threads = {}
            for threads in candidates:
                matching = [sample for sample in trials if sample["threads"] == threads]
                if len(matching) == self.args.capacity_repetitions:
                    by_threads[threads] = statistics.median(sample["metrics"]["successfulRps"] for sample in matching)
            if len(by_threads) < 2:
                assessments[variant_key(variant)] = {"assessment": "incomplete capacity check; maximum server throughput unverified"}
                continue
            low, high = min(by_threads), max(by_threads)
            gain = by_threads[high] / by_threads[low] - 1
            busy_high = any(sample["clientLimited"] for sample in trials if sample["threads"] == high)
            auto = threads_for(connections, self.cores, self.args.threads)
            best_threads = max(by_threads, key=by_threads.get)
            primary_limited = auto in by_threads and best_threads > auto and by_threads[best_threads] > by_threads[auto] * 1.1
            assessment = (
                "client-limited at the tested thread budget; no server-maximum claim"
                if busy_high or primary_limited else
                "no client-capacity limit detected in this thread sweep; same-host resource contention remains"
            )
            assessments[variant_key(variant)] = {
                "assessment": assessment, "concurrency": connections,
                "ratesByThreads": by_threads, "gainLowToHigh": gain,
                "primaryThreadBudgetLimited": primary_limited, "highestThreadBudgetBusy": busy_high,
            }
        self.report["capacity"] = assessments
        self.persist()

    def primary(self):
        for repetition in range(self.args.repetitions):
            connections_order = list(self.args.connections)
            random.Random(self.args.seed + repetition).shuffle(connections_order)
            for connections in connections_order:
                for variant in self.ordered_variants():
                    self.run_trial(variant, "primary", connections,
                                   threads_for(connections, self.cores, self.args.threads),
                                   repetition, self.args.repetitions)
        for sample in self.samples:
            evidence = self.report["capacity"].get(variant_key(sample), {})
            if (sample["phase"] == "primary" and evidence.get("primaryThreadBudgetLimited")
                    and sample["connections"] >= self.args.capacity_connections
                    and sample["threads"] <= threads_for(self.args.capacity_connections, self.cores, self.args.threads)):
                sample["clientLimited"] = True
        self.persist()

    def verification(self):
        for repetition in range(self.args.repetitions):
            for variant in self.ordered_variants():
                connections = self.args.verification_connections
                self.run_trial(variant, "verification", connections,
                               min(self.cores, connections, 4), repetition, self.args.repetitions,
                               self.args.verification_duration, generator="oha")

    def fixed(self):
        if not self.args.rates and not self.args.rate_fractions:
            return
        for repetition in range(self.args.repetitions):
            for variant in self.ordered_variants():
                rates = set(self.args.rates)
                peaks = []
                for peer in self.variants:
                    if peer["workload"] != variant["workload"] or peer["mode"] != variant["mode"]:
                        continue
                    rows = [row for row in self.report["summary"] if row["phase"] == "primary"
                            and variant_key(row) == variant_key(peer) and row["statistics"] is not None]
                    if rows:
                        peaks.append(max(row["statistics"]["successfulRps"]["median"] for row in rows))
                if self.args.rate_fractions and len(peaks) != len([
                    peer for peer in self.variants if peer["workload"] == variant["workload"] and peer["mode"] == variant["mode"]
                ]):
                    raise RuntimeError("Fixed fractions need complete, valid primary results for every runtime")
                rates.update(max(1, math.floor(min(peaks) * fraction)) for fraction in self.args.rate_fractions)
                for rate in sorted(rates):
                    self.run_trial(variant, "fixed", self.args.verification_connections,
                                   min(self.cores, 4), repetition, self.args.repetitions,
                                   rate=rate, generator="oha")

    def finish(self):
        self.report["metadata"]["finishedAt"] = datetime.datetime.now(datetime.timezone.utc).isoformat()
        self.report["metadata"]["finalLoadAverage"] = list(os.getloadavg())
        self.persist()
        archive = self.directory / "raw.tar.gz"
        with tarfile.open(archive, "w:gz") as output:
            output.add(self.directory / "raw", arcname="raw")
            output.add(self.directory / "runtime-correctness.patch", arcname="runtime-correctness.patch")
            for path in self.report["metadata"]["sources"]:
                output.add(self.directory / "sources" / path, arcname="sources/" + path)
        self.report["rawArchive"] = {"file": "raw.tar.gz", "sha256": sha256(archive), "bytes": archive.stat().st_size}
        self.persist()


def interrupted(signum, frame):
    raise KeyboardInterrupt(f"Received signal {signum}")


def main():
    args = parse_arguments()
    for name in ("NODE_OPTIONS", "LIBJS_JIT", "LIBWASM_JIT"):
        if os.environ.get(name):
            raise ValueError(f"Unset {name} so default/JITless modes are controlled by recorded flags")
    if args.build:
        subprocess.run(["cargo", "build", "-p", "tuki-cli", "--release", "--locked"], cwd=ROOT, check=True)
    benchmark = Benchmark(args)
    signal.signal(signal.SIGINT, interrupted)
    signal.signal(signal.SIGTERM, interrupted)
    benchmark.persist()
    try:
        if args.phase in ("all", "validate"):
            benchmark.validate()
        if not args.smoke:
            if args.phase in ("all", "capacity"):
                benchmark.capacity()
            if args.phase in ("all", "primary"):
                if not benchmark.report["capacity"]:
                    raise RuntimeError("Run --phase capacity before primary measurement")
                benchmark.primary()
            if args.phase in ("all", "verification"):
                benchmark.verification()
            if args.phase in ("all", "fixed"):
                benchmark.fixed()
    finally:
        benchmark.finish()
    failed = [sample for sample in benchmark.samples if sample["status"] != "pass"]
    print(f"Recorded {len(benchmark.samples)} trials, {len(failed)} failed. Results: {args.output}", flush=True)
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())

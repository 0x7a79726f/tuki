"""Regression tests for HTTP result accounting and process lifecycle management."""
import copy
import json
import pathlib
import socket
import sys
import tempfile
import unittest

from http_benchmark.processes import ManagedProcess, Monitor, snapshot
from http_benchmark.results import aggregate, distribution
from http_benchmark.validation import parse_oha, parse_wrk, require_success
from http_server import Benchmark, threads_for
from types import SimpleNamespace


class AccountingTests(unittest.TestCase):
    def wrk_output(self, **updates):
        metrics = {
            "durationSeconds": 2, "completedRequests": 100, "successfulRequests": 98,
            "non200": 1, "invalidBody": 1, "bytes": 10000,
            "latencyMs": {"mean": 1, "p50": 0.5, "p90": 2, "p99": 3, "max": 4},
            "errors": {"connect": 0, "read": 0, "write": 0, "timeout": 0},
        }
        metrics.update(updates)
        return "raw wrk output\n@@TUKI_HTTP@@" + json.dumps(metrics) + "\n"

    def sample(self, repetition=0):
        return {
            "runtime": "fixture", "workload": "native", "mode": "default",
            "phase": "primary", "generator": "wrk", "connections": 10, "threads": 2,
            "offeredRate": None, "repetition": repetition, "expectedRepetitions": 3,
            "status": "pass", "metrics": parse_wrk(self.wrk_output(
                successfulRequests=100, non200=0, invalidBody=0,
            )),
            "server": {"cpuPercent": 100, "meanRssBytes": 100, "peakRssBytes": 200},
            "client": {"cpuPercent": 50},
        }

    def test_failed_http_responses_are_not_successful_throughput(self):
        metrics = parse_wrk(self.wrk_output())
        self.assertEqual(metrics["successfulRps"], 49)
        self.assertEqual(metrics["completedRequests"], 100)
        self.assertEqual(metrics["errors"]["non200"], 1)
        self.assertEqual(metrics["errors"]["invalidBody"], 1)
        with self.assertRaisesRegex(ValueError, "Load test failed"):
            require_success(metrics)

    def test_response_counter_mismatch_is_rejected(self):
        with self.assertRaisesRegex(ValueError, "counters"):
            parse_wrk(self.wrk_output(completedRequests=101))

    def test_latency_units_and_summary_must_be_explicit(self):
        with self.assertRaisesRegex(ValueError, "exactly one"):
            parse_wrk("no JSON summary")
        with self.assertRaisesRegex(ValueError, "exactly one"):
            parse_wrk(self.wrk_output() + self.wrk_output())
        self.assertEqual(parse_wrk(self.wrk_output())["latencyMs"]["p99"], 3)

    def test_oha_counts_status_200_only_and_preserves_unknown_errors(self):
        raw = {
            "summary": {"total": 2, "totalData": 99, "average": 0.001, "slowest": 0.01},
            "statusCodeDistribution": {"200": 9, "201": 1, "500": 1},
            "errorDistribution": {"request timed out": 1, "new native error": 2},
            "latencyPercentiles": {"p50": 0.001, "p90": 0.002, "p99": 0.003},
        }
        metrics = parse_oha(json.dumps(raw))
        self.assertEqual(metrics["successfulRps"], 4.5)
        self.assertEqual(metrics["completedRequests"], 11)
        self.assertEqual(metrics["errors"]["non200"], 2)
        self.assertEqual(metrics["errors"]["timeout"], 1)
        self.assertEqual(metrics["errors"]["other"], 2)
        self.assertEqual(metrics["latencyMs"]["p99"], 3)
        self.assertIn("bodies only", metrics["transferScope"])

    def test_failed_or_missing_repetition_has_no_aggregate(self):
        samples = [self.sample(index) for index in range(3)]
        summary = aggregate(samples)[0]
        self.assertEqual(summary["statistics"]["successfulRps"]["count"], 3)
        self.assertEqual(summary["statistics"]["successfulRps"]["median"], 50)
        samples[1]["status"] = "failed"
        samples[1]["failure"] = "connection error"
        summary = aggregate(samples)[0]
        self.assertIsNone(summary["statistics"])
        self.assertEqual(summary["failedRuns"], 1)
        self.assertEqual(summary["failures"], ["connection error"])
        self.assertIsNone(aggregate([self.sample()])[0]["statistics"])

    def test_duplicate_trials_cannot_inflate_sample_counts(self):
        sample = self.sample()
        with self.assertRaisesRegex(ValueError, "Duplicate"):
            aggregate([sample, copy.deepcopy(sample)])

    def test_distribution_includes_sample_standard_deviation(self):
        actual = distribution([10, 20, 30])
        self.assertEqual(actual, {
            "median": 20, "minimum": 10, "maximum": 30, "standardDeviation": 10, "count": 3,
        })
        with self.assertRaises(ValueError):
            distribution([float("nan")])

    def test_shared_node_baseline_keeps_each_workload_identity(self):
        for source, target in [("native", "node-compat"), ("node-compat", "native")]:
            baseline = self.sample()
            baseline.update({"id": "baseline", "workload": source, "runtime": "node"})
            benchmark = Benchmark.__new__(Benchmark)
            benchmark.args = SimpleNamespace(duration=1, warmup=1)
            benchmark.samples = [baseline]
            benchmark.finished = {"baseline"}
            benchmark.persist = lambda: None
            benchmark.run_trial(
                {"runtime": "node", "mode": "default", "workload": target},
                "primary", 10, 2, 0, 3,
            )
            self.assertEqual(benchmark.samples[-1]["workload"], target)
            self.assertEqual(benchmark.samples[-1]["reusedFrom"], "baseline")
            self.assertEqual(len(aggregate(benchmark.samples)), 2)

    def test_auto_threads_never_silently_drop_connections(self):
        for connections in [1, 10, 50, 100, 256, 512, 1024]:
            threads = threads_for(connections, 10)
            self.assertEqual(connections % threads, 0)
            self.assertLessEqual(threads, connections)
        with self.assertRaisesRegex(ValueError, "divide"):
            threads_for(10, 10, 4)


class ProcessTests(unittest.TestCase):
    def test_child_is_reaped_and_its_listener_is_released(self):
        with tempfile.TemporaryDirectory(prefix="tuki-http-process-test-") as temporary:
            directory = pathlib.Path(temporary)
            script = directory / "server.py"
            script.write_text(
                "import socket, time\n"
                "with socket.socket() as server:\n"
                "    server.bind(('127.0.0.1', 0))\n"
                "    server.listen()\n"
                "    print(server.getsockname()[1], flush=True)\n"
                "    time.sleep(30)\n"
            )
            child = ManagedProcess([sys.executable, str(script)], directory / "out", directory / "err")
            import time
            try:
                deadline = time.monotonic() + 3
                while not (directory / "out").read_text().strip():
                    if time.monotonic() > deadline:
                        self.fail("Fixture did not become ready")
                    time.sleep(0.01)
                port = int((directory / "out").read_text())
                with Monitor(child.pid, interval=0.02) as monitor:
                    time.sleep(0.1)
                self.assertGreater(monitor.summary()["meanRssBytes"], 0)
            finally:
                result = child.stop()
            self.assertEqual(child.poll(), result)
            self.assertGreater(result["peakRssBytes"], 0)
            with socket.socket() as replacement:
                replacement.bind(("127.0.0.1", port))


if __name__ == "__main__":
    unittest.main()

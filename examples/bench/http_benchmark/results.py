"""Aggregate complete trials without hiding failures or mixing offered loads."""
import collections
import html
import json
import math
import pathlib
import statistics


METRICS = {
    "successfulRps": ("Successful requests", "req/s", "higher"),
    "completedRequests": ("Completed requests", "requests", "neutral"),
    "meanMs": ("Mean latency", "ms", "lower"),
    "p50Ms": ("p50 latency", "ms", "lower"),
    "p90Ms": ("p90 latency", "ms", "lower"),
    "p99Ms": ("p99 latency", "ms", "lower"),
    "maxMs": ("Maximum latency", "ms", "lower"),
    "transferMiBPerSecond": ("Transfer throughput", "MiB/s", "higher"),
    "serverCpuPercent": ("Server CPU", "% of one logical CPU", "neutral"),
    "clientCpuPercent": ("Load-generator CPU", "% of one logical CPU", "neutral"),
    "meanRssMiB": ("Mean server RSS", "MiB", "lower"),
    "peakRssMiB": ("Peak server RSS", "MiB", "lower"),
}


def distribution(values):
    if not values or any(not math.isfinite(value) or value < 0 for value in values):
        raise ValueError("Invalid benchmark samples")
    return {
        "median": statistics.median(values),
        "minimum": min(values),
        "maximum": max(values),
        "standardDeviation": statistics.stdev(values) if len(values) > 1 else 0,
        "count": len(values),
    }


def sample_values(sample):
    metrics = sample["metrics"]
    server = sample["server"]
    return {
        "successfulRps": metrics["successfulRps"],
        "completedRequests": metrics["completedRequests"],
        "meanMs": metrics["latencyMs"]["mean"],
        "p50Ms": metrics["latencyMs"]["p50"],
        "p90Ms": metrics["latencyMs"]["p90"],
        "p99Ms": metrics["latencyMs"]["p99"],
        "maxMs": metrics["latencyMs"]["max"],
        "transferMiBPerSecond": metrics["transferBytesPerSecond"] / 1024**2,
        "serverCpuPercent": server["cpuPercent"],
        "clientCpuPercent": sample["client"]["cpuPercent"],
        "meanRssMiB": server["meanRssBytes"] / 1024**2,
        "peakRssMiB": server["peakRssBytes"] / 1024**2,
    }


def aggregate(samples):
    groups = collections.defaultdict(list)
    for sample in samples:
        key = tuple(sample.get(name) for name in (
            "phase", "workload", "mode", "runtime", "generator", "connections", "threads", "offeredRate",
        ))
        groups[key].append(sample)
    summaries = []
    for key, trials in groups.items():
        first = trials[0]
        expected = first["expectedRepetitions"]
        repetitions = {trial["repetition"] for trial in trials}
        if len(repetitions) != len(trials):
            raise ValueError("Duplicate benchmark repetition")
        valid = [trial for trial in trials if trial["status"] == "pass"]
        complete = len(valid) == expected and len(trials) == expected
        row = dict(zip((
            "phase", "workload", "mode", "runtime", "generator", "connections", "threads", "offeredRate",
        ), key))
        row.update({
            "status": "pass" if complete else "incomplete-or-failed",
            "expectedRuns": expected,
            "attemptedRuns": len(trials),
            "failedRuns": len(trials) - len(valid),
            "clientLimited": any(trial.get("clientLimited", False) for trial in trials),
            "failures": [trial.get("failure") for trial in trials if trial["status"] != "pass"],
            "errors": dict(collections.Counter({
                name: sum(trial.get("metrics", {}).get("errors", {}).get(name, 0) for trial in trials)
                for name in ("connect", "read", "write", "timeout", "non200", "invalidBody", "other")
            })),
            "statistics": None,
        })
        if complete:
            values = [sample_values(trial) for trial in valid]
            row["statistics"] = {
                name: distribution([value[name] for value in values]) for name in METRICS
            }
        summaries.append(row)
    return summaries


def summary_markdown(report):
    lines = [
        "# Native HTTP and Node compatibility HTTP baseline", "",
        "The two workloads and JIT modes are separate comparisons. Rates count only HTTP 200",
        "responses with the expected body in wrk. Failed or incomplete groups have no aggregate.",
        "Latency columns are medians of per-run latency statistics, not a pooled histogram.",
        "CPU is process-wide; 100% means one logical CPU. Peak RSS includes each server's",
        "readiness, warmup and measured lifetime. wrk transfers include headers; oha counts bodies.", "",
        f"Recorded: {report['metadata']['startedAt']}. Tuki commit: {report['metadata']['tukiCommit']}.",
        f"Server: {report['metadata']['serverMachine']['system']} "
        f"{report['metadata']['serverMachine']['architecture']}, "
        f"{report['metadata']['serverMachine']['logicalCores']} logical CPUs.", "",
        f"Warmup: {report['config']['warmup']} s. Measurement: {report['config']['duration']} s. "
        f"Repetitions: {report['config']['repetitions']}.", "",
        ("Full baseline protocol." if report['metadata']['baselineProtocolSatisfied'] else
         "Short screening only. This is not the requested 5 s warmup / 15 s measurement baseline."),
        "", "## Runtime versions", "",
    ]
    for name, runtime in report["metadata"]["runtimes"].items():
        lines.append(f"- {name}: {runtime['version'].splitlines()[0]}")
    for phase in ("capacity", "primary", "verification", "fixed"):
        rows = [row for row in report["summary"] if row["phase"] == phase]
        if not rows:
            continue
        lines.extend(["", f"## {phase.capitalize()}", ""])
        for workload in dict.fromkeys(row["workload"] for row in rows):
            for mode in ("default", "jitless"):
                selected = [row for row in rows if row["workload"] == workload and row["mode"] == mode]
                if not selected:
                    continue
                lines.extend([
                    f"### {workload}, {mode}", "",
                    "| Runtime | Connections | Threads | Offered req/s | Median req/s | Min | Max | Std dev | Mean ms | p50 ms | p90 ms | p99 ms | Max ms | MiB/s | CPU % | Peak RSS MiB | Client CPU % | Outcome |",
                    "| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |",
                ])
                for row in sorted(selected, key=lambda item: (item["connections"], item["threads"], item["offeredRate"] or 0, item["runtime"])):
                    values = row["statistics"]
                    prefix = [row["runtime"], row["connections"], row["threads"], row["offeredRate"] or "unlimited"]
                    if values is None:
                        cells = [*prefix, *(["unavailable"] * 13), f"{row['failedRuns']} failed / {row['attemptedRuns']} attempted"]
                    else:
                        rate = values["successfulRps"]
                        numbers = [rate["median"], rate["minimum"], rate["maximum"], rate["standardDeviation"]]
                        numbers += [values[name]["median"] for name in (
                            "meanMs", "p50Ms", "p90Ms", "p99Ms", "maxMs", "transferMiBPerSecond",
                            "serverCpuPercent", "peakRssMiB", "clientCpuPercent",
                        )]
                        cells = [*prefix, *[f"{value:.3f}" for value in numbers],
                                 "client-limited" if row["clientLimited"] else "valid; capacity evidence in raw report"]
                    lines.append("| " + " | ".join(map(str, cells)) + " |")
    lines.extend(["", "## Errors and unsuccessful trials", ""])
    failures = [sample for sample in report["samples"] if sample["status"] != "pass"]
    if not failures:
        lines.append("No recorded load test failed. All recorded error counters are zero.")
    for sample in failures:
        lines.append(f"- {sample['id']}: {sample['failure']}. Raw output: `{sample['rawDirectory']}`.")
    lines.extend(["", "## Client capacity", ""])
    for key, value in report.get("capacity", {}).items():
        lines.append(f"- {key}: {value['assessment']}")
    lines.extend(["", "## Measurement limits", ""])
    lines.extend(f"- {value}" for value in report["metadata"]["limitations"])
    return "\n".join(lines) + "\n"


def charts_html(report):
    template = pathlib.Path(__file__).parents[1] / "http/charts.html"
    encoded = json.dumps(report["summary"]).replace("<", "\\u003c")
    options = "".join(
        f'<option value="{key}">{html.escape(value[0])} ({value[1]})</option>'
        for key, value in METRICS.items()
    )
    return template.read_text().replace("__HTTP_METRICS__", options).replace(
        "__HTTP_RESULTS__", encoded,
    )


def save(report, directory):
    report["summary"] = aggregate(report["samples"])
    temporary = directory / "results.json.tmp"
    temporary.write_text(json.dumps(report, indent=2, allow_nan=False) + "\n")
    temporary.replace(directory / "results.json")
    (directory / "summary.md").write_text(summary_markdown(report))
    (directory / "charts.html").write_text(charts_html(report))

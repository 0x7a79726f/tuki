"""Validate HTTP/1.1 framing and native load-generator reports."""
import json
import math
import socket
import time


BODY = b"Hello World"


def verify_response(host, port, requests=20):
    """Send sequential requests over one TCP socket, with no reconnect or pipelining."""
    frames = []
    with socket.create_connection((host, port), timeout=5) as connection:
        connection.settimeout(5)
        with connection.makefile("rb") as stream:
            for index in range(requests):
                request = (
                    f"GET /?request={index} HTTP/1.1\r\nHost: benchmark\r\n"
                    "Connection: keep-alive\r\nAccept-Encoding: identity\r\n\r\n"
                )
                connection.sendall(request.encode("ascii"))
                status = stream.readline(8192)
                if status.rstrip() != b"HTTP/1.1 200 OK":
                    raise ValueError(f"Unexpected response status: {status!r}")
                headers = {}
                raw_headers = []
                while True:
                    line = stream.readline(8192)
                    if line == b"\r\n":
                        break
                    if not line or len(raw_headers) >= 100:
                        raise ValueError("Truncated or excessive response headers")
                    name, value = line.decode("latin1").rstrip("\r\n").split(":", 1)
                    name = name.lower()
                    if name in headers:
                        raise ValueError(f"Duplicate response header: {name}")
                    headers[name] = value.strip()
                    raw_headers.append(line.decode("latin1").rstrip("\r\n"))
                if headers.get("content-type") != "text/plain":
                    raise ValueError(f"Incorrect Content-Type: {headers}")
                if headers.get("content-length") != "11" or "transfer-encoding" in headers:
                    raise ValueError(f"Incorrect response framing: {headers}")
                if headers.get("connection", "").lower() == "close":
                    raise ValueError("Server closes a persistent connection")
                if stream.read(11) != BODY:
                    raise ValueError("Truncated or incorrect response body")
                frames.append({"status": status.decode().strip(), "headers": raw_headers, "body": "Hello World"})
    return {"requestsOnOneSocket": requests, "pipelining": False, "responses": frames}


def ready(child, host, port, timeout=15):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if child.poll() is not None:
            raise RuntimeError(f"Server exited before readiness: {child.stderr_path.read_text()}")
        try:
            return verify_response(host, port)
        except (ConnectionRefusedError, ConnectionResetError, TimeoutError):
            time.sleep(0.05)
    raise TimeoutError("HTTP server did not become ready")


def parse_wrk(output):
    markers = [line.removeprefix("@@TUKI_HTTP@@") for line in output.splitlines() if line.startswith("@@TUKI_HTTP@@")]
    if len(markers) != 1:
        raise ValueError("wrk did not emit exactly one machine-readable summary")
    result = json.loads(markers[0])
    if result["completedRequests"] != sum(result[key] for key in ("successfulRequests", "non200", "invalidBody")):
        raise ValueError("wrk response counters do not match completed requests")
    duration = result["durationSeconds"]
    if not math.isfinite(duration) or duration <= 0:
        raise ValueError("Invalid wrk duration")
    result["successfulRps"] = result["successfulRequests"] / duration
    result["transferBytesPerSecond"] = result["bytes"] / duration
    result["transferScope"] = "HTTP response headers and bodies"
    result["errors"]["non200"] = result.pop("non200")
    result["errors"]["invalidBody"] = result.pop("invalidBody")
    result["latencyMethod"] = "wrk closed-loop histogram with its built-in correction"
    return result


def parse_oha(output):
    raw = json.loads(output)
    summary = raw["summary"]
    statuses = raw["statusCodeDistribution"]
    errors = raw["errorDistribution"]
    successful = statuses.get("200", 0)
    non200 = sum(count for code, count in statuses.items() if code != "200")
    completed = successful + non200
    error_counts = {"connect": 0, "read": 0, "write": 0, "timeout": 0, "other": 0}
    for name, count in errors.items():
        lower = name.lower()
        if "timeout" in lower or "timed out" in lower or "deadline" in lower:
            category = "timeout"
        elif "connect" in lower:
            category = "connect"
        elif "write" in lower or "send" in lower:
            category = "write"
        elif "read" in lower or "receive" in lower or "closed" in lower:
            category = "read"
        else:
            category = "other"
        error_counts[category] += count
    duration = summary["total"]
    if duration <= 0 or not math.isfinite(duration):
        raise ValueError("Invalid oha duration")
    return {
        "durationSeconds": duration,
        "completedRequests": completed,
        "successfulRequests": successful,
        "successfulRps": successful / duration,
        "bytes": summary["totalData"],
        "transferBytesPerSecond": summary["totalData"] / duration,
        "transferScope": "response bodies only; not comparable to wrk wire throughput",
        "latencyMs": {
            "mean": summary["average"] * 1000,
            "p50": raw["latencyPercentiles"]["p50"] * 1000,
            "p90": raw["latencyPercentiles"]["p90"] * 1000,
            "p99": raw["latencyPercentiles"]["p99"] * 1000,
            "max": summary["slowest"] * 1000,
        },
        "errors": {**error_counts, "non200": non200},
        "errorDistribution": errors,
        "statusCodeDistribution": statuses,
    }


def require_success(metrics):
    if metrics["successfulRequests"] < 1:
        raise ValueError("No successful requests")
    failures = {name: count for name, count in metrics["errors"].items() if count}
    if failures:
        raise ValueError(f"Load test failed: {failures}")
    for value in metrics["latencyMs"].values():
        if not math.isfinite(value) or value < 0:
            raise ValueError("Invalid latency measurement")

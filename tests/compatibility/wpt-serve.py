"""Run the pinned upstream WPT server for compatibility measurement.

`serve.run()` does not report the ports it assigns, so this calls the same upstream
functions in the same order and prints the resolved configuration. The server stops
when the parent closes standard input, so it cannot outlive the runner.

Usage:
    wpt-serve.py serve <wpt checkout> <config.json>
    wpt-serve.py hosts <wpt checkout> <browser host>
"""

import json
import multiprocessing
from pathlib import Path
import signal
import socket
import sys
import threading
import time
import uuid


def load_serve(source):
    sys.path.insert(0, str(source / "tools"))
    import localpaths  # noqa: F401
    from serve import serve

    return serve


def hosts(source, browser_host):
    serve = load_serve(source)
    logger = serve.get_logger("WARNING", None)
    config = serve.ConfigBuilder(
        logger,
        browser_host=browser_host,
        alternate_hosts={"alt": "not-" + browser_host},
    )
    with config as resolved:
        # Like `wpt make-hosts-file`, this omits hosts that tests expect not to resolve,
        # such as nonexistent.web-platform.test. Names are already IDNA encoded.
        for domain in sorted(resolved.domains_set):
            print(domain)


def wait_until_listening(host, servers, deadline=60):
    """Upstream servers bind in child processes after `serve.start()` returns."""
    started = time.monotonic()
    for scheme, entries in servers.items():
        for port, _ in entries:
            while True:
                try:
                    socket.create_connection((host, port), timeout=1).close()
                    break
                except OSError:
                    if time.monotonic() - started > deadline:
                        raise SystemExit(f"The WPT {scheme} server did not listen on port {port}")
                    time.sleep(0.05)


def run(source, config_path):
    serve = load_serve(source)
    logger = serve.get_logger("WARNING", None)
    mp_context = multiprocessing.get_context("spawn")
    stopping = threading.Event()

    def stop(*_):
        stopping.set()

    signal.signal(signal.SIGTERM, stop)

    def watch_parent():
        sys.stdin.read()
        stopping.set()

    with serve.build_config(logger, None, config_path=config_path) as config:
        routes = serve.get_route_builder(logger, config.aliases, config).get_routes()
        serve.check_subdomains(logger, config, routes, mp_context, None)
        stash_address = (config.server_host, 0) if config["bind_address"] else None

        with serve.stash.StashServer(
            stash_address, authkey=str(uuid.uuid4()), mp_context=mp_context
        ):
            servers = serve.start(
                logger, config, routes, mp_context, None, h2=True, websocket_h3=False
            )
            wait_until_listening(config.server_host, servers)
            print(
                "@@TUKI_WPT_SERVER@@"
                + json.dumps(
                    {
                        "browserHost": config["browser_host"],
                        "ports": {scheme: ports for scheme, ports in config.ports.items()},
                        "caCertificate": config.ssl_config["ca_cert_path"],
                    }
                ),
                flush=True,
            )
            threading.Thread(target=watch_parent, daemon=True).start()

            exited = False
            while not stopping.is_set() and not exited:
                for server in serve.iter_servers(servers):
                    server.proc.join(0.5)
                    if not server.proc.is_alive():
                        exited = True
                        break

            for server in serve.iter_servers(servers):
                server.request_shutdown()
            for server in serve.iter_servers(servers):
                server.wait(timeout=5)

            if exited:
                print("An upstream WPT server process exited unexpectedly", file=sys.stderr)
                sys.exit(1)


def main():
    command, source = sys.argv[1], Path(sys.argv[2]).resolve()
    if command == "serve":
        run(source, sys.argv[3])
    elif command == "hosts":
        hosts(source, sys.argv[3])
    else:
        raise SystemExit(__doc__)


if __name__ == "__main__":
    main()

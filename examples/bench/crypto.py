"""Measure the cryptography milestone against preserved release binaries.

The before binaries predate `crypto`, so they only run the startup workloads. The
crypto workloads compare the after binaries with Node.
"""

import argparse
import json
import platform
import shutil
import subprocess
import tempfile
from pathlib import Path

from node_compat import measure, write

CHECK_HEX = "if (typeof result !== 'string' || result.length === 0) throw new Error('No result');"


def workloads(root):
    scripts = {
        "startup_javascript": write(root, "startup.js", "void 0;\n"),
        "startup_typescript": write(
            root,
            "startup.ts",
            "const value: number = 42;\nvoid value;\n",
        ),
    }

    scripts["first_crypto_use"] = write(
        root,
        "first-use.mjs",
        """const bytes = crypto.getRandomValues(new Uint8Array(16));

if (bytes.length !== 16) throw new Error('Wrong length');
""",
    )

    scripts["node_crypto_import"] = write(
        root,
        "node-import.mjs",
        """import { randomUUID } from 'node:crypto';

if (randomUUID().length !== 36) throw new Error('Wrong UUID');
""",
    )

    scripts["random_bytes_small"] = write(
        root,
        "random-small.mjs",
        """import { randomBytes } from 'node:crypto';

let total = 0;

for (let index = 0; index < 100000; index++) {
    total += randomBytes(32).length;
}

if (total !== 3200000) throw new Error('Wrong total');
""",
    )

    scripts["random_values_large"] = write(
        root,
        "random-large.mjs",
        """const view = new Uint8Array(65536);

for (let index = 0; index < 2000; index++) {
    crypto.getRandomValues(view);
}
""",
    )

    scripts["hash_small"] = write(
        root,
        "hash-small.mjs",
        f"""import {{ createHash }} from 'node:crypto';

let result;

for (let index = 0; index < 100000; index++) {{
    result = createHash('sha256').update('hello world').digest('hex');
}}

{CHECK_HEX}
""",
    )

    scripts["hash_large"] = write(
        root,
        "hash-large.mjs",
        f"""import {{ createHash }} from 'node:crypto';

const data = new Uint8Array(64 * 1024 * 1024);
const result = createHash('sha256').update(data).digest('hex');

{CHECK_HEX}
""",
    )

    scripts["hash_incremental"] = write(
        root,
        "hash-incremental.mjs",
        f"""import {{ createHash }} from 'node:crypto';

const chunk = new Uint8Array(1024);
const hash = createHash('sha512');

for (let index = 0; index < 100000; index++) {{
    hash.update(chunk);
}}

const result = hash.digest('hex');

{CHECK_HEX}
""",
    )

    scripts["hmac_small"] = write(
        root,
        "hmac-small.mjs",
        f"""import {{ createHmac }} from 'node:crypto';

let result;

for (let index = 0; index < 100000; index++) {{
    result = createHmac('sha256', 'secret').update('hello world').digest('hex');
}}

{CHECK_HEX}
""",
    )

    scripts["subtle_digest_small"] = write(
        root,
        "subtle-small.mjs",
        """const data = new TextEncoder().encode('hello world');

for (let index = 0; index < 20000; index++) {
    await crypto.subtle.digest('SHA-256', data);
}
""",
    )

    scripts["subtle_digest_concurrent"] = write(
        root,
        "subtle-concurrent.mjs",
        """const data = new Uint8Array(1024 * 1024);
const pending = [];

for (let index = 0; index < 256; index++) {
    pending.push(crypto.subtle.digest('SHA-256', data));
}

await Promise.all(pending);
""",
    )

    scripts["subtle_hmac_sign"] = write(
        root,
        "subtle-hmac.mjs",
        """const key = await crypto.subtle.generateKey({ name: 'HMAC', hash: 'SHA-256' }, false, [
    'sign',
]);
const data = new TextEncoder().encode('hello world');

for (let index = 0; index < 20000; index++) {
    await crypto.subtle.sign('HMAC', key, data);
}
""",
    )

    scripts["kdf_concurrent"] = write(
        root,
        "kdf-concurrent.mjs",
        """import { pbkdf2, scrypt } from 'node:crypto';

function derive(operation, ...args) {
    return new Promise((resolve, reject) => {
        operation(...args, (error, key) => {
            if (error) {
                reject(error);
            } else {
                resolve(key);
            }
        });
    });
}

const pending = [];

for (let index = 0; index < 8; index++) {
    pending.push(derive(pbkdf2, 'password', `salt${index}`, 100000, 32, 'sha256'));
    pending.push(derive(scrypt, 'password', `salt${index}`, 32));
}

await Promise.all(pending);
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

    with tempfile.TemporaryDirectory(prefix="tuki-crypto-benchmark-") as directory:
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

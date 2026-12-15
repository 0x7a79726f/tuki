import { appendFileSync } from 'node:fs';
import { isMainThread, threadId } from 'node:worker_threads';

// Which runtime evaluated the calling module. The test checks that build workers and the
// production server run under the runtime being tested, not a Node.js fallback.
export function runtimeInfo() {
    return {
        runtime: process.versions.tuki === undefined ? 'node' : 'tuki',
        execPath: process.execPath,
        pid: process.pid,
        isMainThread,
        threadId,
    };
}

export function recordRuntime(label) {
    const log = process.env.TUKI_NEXT_RUNTIME_LOG;

    if (log) appendFileSync(log, JSON.stringify({ label, ...runtimeInfo() }) + '\n');
}

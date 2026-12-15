// Turbopack runs webpack loaders in a pool of runtime processes. This records which
// runtime evaluated it before turning a text file into a JavaScript module.
const { appendFileSync } = require('node:fs');
const { isMainThread, threadId } = require('node:worker_threads');

module.exports = function textLoader(source) {
    const log = process.env.TUKI_NEXT_RUNTIME_LOG;

    if (log) {
        const record = {
            label: 'loader',
            runtime: process.versions.tuki === undefined ? 'node' : 'tuki',
            execPath: process.execPath,
            pid: process.pid,
            isMainThread,
            threadId,
        };
        appendFileSync(log, JSON.stringify(record) + '\n');
    }

    return `export default ${JSON.stringify(source.trim())};`;
};

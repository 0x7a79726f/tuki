const addon = require('./uv-addon.node');
const { Worker, isMainThread, parentPort } = require('node:worker_threads');

async function main() {
    const other = { exports: {} };
    process.dlopen(other, __dirname + '/uv-addon.node');
    if (other.exports.loopId() !== addon.loopId())
        throw new Error('different loop for same runtime');

    const results = await Promise.all([addon.run(), other.exports.run(), addon.run()]);
    if (results.some((result) => result !== 42)) throw new Error('libuv callback result');
    if (!(await addon.cancel())) throw new Error('close did not cancel pending callbacks');
    addon.unreferenced();

    if (!isMainThread) {
        parentPort.postMessage(addon.loopId());
        return;
    }

    if (addon.defaultLoopId() !== addon.loopId()) throw new Error('default loop mismatch');
    const worker = new Worker(__filename);
    const loop = await new Promise((resolve, reject) => {
        worker.once('message', resolve);
        worker.once('error', reject);
        worker.once('exit', (code) => reject(new Error('worker exited before notifying: ' + code)));
    });
    if (loop === addon.loopId()) throw new Error('worker must have its own libuv loop');
    console.log('libuv smoke passed');
}

main().catch((error) => {
    console.error(error);
    process.exitCode = 1;
});

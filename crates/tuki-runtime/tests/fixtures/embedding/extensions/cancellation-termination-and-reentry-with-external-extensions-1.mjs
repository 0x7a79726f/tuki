const probe = await import('probe');
const cancelled = setTimeout(() => {
    throw new Error('cancelled callback');
}, 60000);

clearTimeout(cancelled);
await new Promise((resolve) => {
    setImmediate(async () => {
        assert((await probe.later(41)) === 42);
        queueMicrotask(resolve);
    });
});
probe.later(1);

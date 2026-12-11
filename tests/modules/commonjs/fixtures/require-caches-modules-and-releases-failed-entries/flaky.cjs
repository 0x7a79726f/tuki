globalThis.flakyAttempts = (globalThis.flakyAttempts ?? 0) + 1;

if (globalThis.flakyAttempts === 1) {
    throw new Error('first attempt fails');
}

module.exports = 'loaded';

import { secret } from 'probe-private';

globalThis.consumerSecret = secret;

if (globalThis.probeBoot !== 42) {
    throw new Error('Dependency bootstrap did not run first');
}

import * as ops from 'tuki:probe/ops';
import { secret } from 'probe-private';

globalThis.probeLoads = (globalThis.probeLoads || 0) + 1;

export function mappedFailure(): never {
    throw new Error('extension mapped failure');
}

export const answer: number = secret;

export function double(value: number): number {
    return ops.double(value);
}

export function later(value: number): Promise<number> {
    return ops.later(value);
}

export function fail(): Promise<never> {
    return ops.fail();
}

export function increment(): number {
    return ops.increment();
}

export function remember(callback: () => void): void {
    ops.remember(callback);
}

export function missingState(): void {
    ops.missingState();
}

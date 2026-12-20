import { lazyModule } from 'tuki:core/lazy';
import { primordials } from 'tuki:core/primordials';

const { ReflectApply } = primordials;
const loadProcess = lazyModule<typeof import('tuki:node/process-core')>('tuki:node/process-core');

type WarningEmitter = (...args: any[]) => void;

let warningEmitter: WarningEmitter | undefined;

export function setWarningEmitter(emitter: WarningEmitter): void {
    warningEmitter = emitter;
}

export function emitWarning(...args: any[]): void {
    // The first warning may occur before anyone has accessed the lazy process global.
    const emitter = warningEmitter ?? loadProcess().emitWarning;
    ReflectApply(emitter, undefined, args);
}

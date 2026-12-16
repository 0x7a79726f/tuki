type WarningEmitter = (...args: any[]) => void;

let warningEmitter: WarningEmitter | undefined;

export function setWarningEmitter(emitter: WarningEmitter): void {
    warningEmitter = emitter;
}

export function emitWarning(...args: any[]): void {
    warningEmitter?.(...args);
}

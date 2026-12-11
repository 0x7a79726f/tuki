enum Kind { Value = 1 }
export function fail(): never {
    const text: string = '😀'; throw new Error(text);
}
export function trace(logger: { trace(value: string): void }): void {
    logger.trace('mapped trace');
}

// V8 stack trace extensions that `tuki:core/stack` installs on `Error`.
interface ErrorConstructor {
    prepareStackTrace?: (error: Error, stack: unknown[]) => unknown;
    stackTraceLimit: number;
    captureStackTrace(target: object, constructorOpt?: Function): void;
}

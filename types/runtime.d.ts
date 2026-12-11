// Native state installed by the Node extension before its JavaScript modules run.
declare var Tuki: {
    noColor: boolean;
};

// V8 stack trace extensions that `tuki:core/stack` installs on `Error`.
interface ErrorConstructor {
    prepareStackTrace?: (error: Error, stack: unknown[]) => unknown;
    stackTraceLimit: number;
    captureStackTrace(target: object, constructorOpt?: Function): void;
}

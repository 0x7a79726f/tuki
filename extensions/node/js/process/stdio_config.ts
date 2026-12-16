// The optional Node Streams descriptor installs the factory during bootstrap.
let factory: ((fd: number) => any) | undefined;
const streams: any[] = [undefined, undefined, undefined];

export function registerStdioFactory(create: (fd: number) => any): void {
    factory = create;
}

export function getStdio(fd: number): any {
    if (factory === undefined) return undefined;
    return (streams[fd] ??= factory(fd));
}

/** The stream for `fd` if the process already created it. Never creates one. */
export function peekStdio(fd: number): any {
    return streams[fd];
}

let warningWriter: ((message: string) => void) | undefined;

/** Node prints warnings with the global console's error(), which the console extension provides. */
export function registerWarningWriter(writer: (message: string) => void): void {
    warningWriter = writer;
}

export function getWarningWriter(): ((message: string) => void) | undefined {
    return warningWriter;
}

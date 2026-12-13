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

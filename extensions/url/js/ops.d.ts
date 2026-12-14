declare module 'tuki:url/ops' {
    const urlBrand: unique symbol;
    const patternBrand: unique symbol;

    export interface NativeURL {
        readonly [urlBrand]: true;
    }

    export interface NativePattern {
        readonly [patternBrand]: true;
    }

    export function urlParse(input: string, base?: string, target?: object): NativeURL | null;
    export function urlCanParse(input: string, base?: string): boolean;
    export type URLSnapshot = [string, number, number, number, number, number, number, number];
    export function urlSnapshot(state: NativeURL): URLSnapshot;
    export function urlGet(state: NativeURL, component: string): string;
    export function urlMark(object: object): void;
    export function urlSet(state: NativeURL, component: string, value: string): void;
    export function paramsCreate(input: string, entries?: string[]): NativeURL;
    export function paramsEntries(state: NativeURL): string[];
    export function paramsSize(state: NativeURL): number;
    export function paramsString(state: NativeURL): string;
    export function paramsGet(state: NativeURL, name: string): string | null;
    export function paramsGetAll(state: NativeURL, name: string): string[];
    export function paramsHas(state: NativeURL, name: string, value?: string): boolean;
    export function paramsMutate(
        state: NativeURL,
        operation: string,
        name: string,
        value?: string,
    ): void;
    export function fileUrlFromPath(input: string, windows: boolean, hostname?: string): string;
    export function percentDecode(input: string): Uint8Array;
    export function idnaToAscii(input: string): string;
    export function domainToAscii(input: string): string;
    export function domainToUnicode(input: string): string;
    export function patternCreate(
        input: string | object,
        base: string | undefined,
        ignoreCase: boolean,
    ): NativePattern;
    export function patternComponents(
        state: NativePattern,
    ): Record<string, string> & { hasRegExpGroups: boolean };
    export function patternMatch(
        state: NativePattern,
        input: string | object,
        base: string | undefined,
        testOnly: boolean,
    ): any;
}

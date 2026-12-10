declare module 'tuki:probe/ops' {
    export function double(value: number): number;
    export function later(value: number): Promise<number>;
    export function fail(): Promise<never>;
    export function increment(): number;
    export function remember(callback: () => void): void;
    export function missingState(): void;
}

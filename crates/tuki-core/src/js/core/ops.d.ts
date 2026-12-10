declare module 'tuki:core/ops' {
    export function enqueueMicrotask(callback: () => void): void;
}

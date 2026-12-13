declare module 'tuki:performance/ops' {
    export function performanceNow(): number;
    export function performanceTimeOrigin(): number;
    export function cloneDetail(value: unknown): unknown;
}

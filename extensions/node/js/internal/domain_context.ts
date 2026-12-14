// Loaded with events/process but does not initialize AsyncLocalStorage until domain is imported.
type DomainLike = {
    emit(name: string, ...args: any[]): boolean;
    listenerCount(name: string): number;
    enter(): void;
    exit(): void;
    remove(member: any): void;
};
type ContextHooks = {
    get: () => DomainLike | null;
    set: (value: DomainLike | null) => void;
    error: (error: unknown) => boolean;
};
let hooks: ContextHooks | undefined;
export function installDomainHooks(value: ContextHooks): void {
    hooks = value;
}
export function domainsEnabled(): boolean {
    return hooks !== undefined;
}
export function activeDomain(): DomainLike | null {
    return hooks?.get() ?? null;
}
export function setActiveDomain(value: DomainLike | null): void {
    hooks?.set(value);
}
export function dispatchDomainError(error: unknown): boolean {
    return hooks?.error(error) ?? false;
}

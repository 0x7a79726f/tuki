import { EventEmitter } from 'node:events';
import { AsyncLocalStorage } from 'node:async_hooks';
import { primordials } from 'tuki:core/primordials';
import { invalidArgType } from 'tuki:node/errors';
import { installDomainHooks } from 'tuki:node/domain-context';

const {
    ArrayPrototypePush,
    ArrayPrototypeSlice,
    ArrayPrototypeIndexOf,
    ArrayPrototypeSplice,
    ReflectApply,
    ObjectDefineProperty,
    Error,
    TypeError,
} = primordials;
const Emitter = EventEmitter as any;
type Stack = Domain[];
const context = new AsyncLocalStorage<Stack>();
function stack(): Stack {
    return context.getStore() ?? [];
}
function current(): Domain | null {
    const domains = stack();
    return domains.length ? domains[domains.length - 1] : null;
}
function setStack(value: Stack): void {
    context.enterWith(value);
    active = value.length ? value[value.length - 1] : null;
}
function validate(callback: unknown): asserts callback is Function {
    if (typeof callback !== 'function')
        throw invalidArgType('callback', 'of type function', callback);
}
function annotate(error: unknown, domain: Domain, source?: any, bound?: Function): void {
    if (error !== null && (typeof error === 'object' || typeof error === 'function')) {
        try {
            const value = error as any;
            value.domain = domain;
            value.domainThrown = source === undefined && bound === undefined;
            if (source !== undefined) value.domainEmitter = source;
            if (bound !== undefined) value.domainBound = bound;
        } catch {
            /* Frozen errors are still delivered. */
        }
    }
}
export interface Domain extends EventEmitter {}

export class Domain extends Emitter {
    members: any[] = [];
    constructor() {
        super();
        this.domain = null;
    }
    enter(): void {
        const next = ArrayPrototypeSlice(stack());
        ArrayPrototypePush(next, this);
        setStack(next);
    }
    exit(): void {
        const next = ArrayPrototypeSlice(stack());
        for (let i = next.length - 1; i >= 0; i--) {
            if (next[i] === this) {
                next.length = i;
                setStack(next);
                return;
            }
        }
    }
    add(member: any): void {
        if (member === this || member.domain === this) return;
        if (member instanceof Domain) {
            for (let parent: any = this; parent; parent = parent.domain) {
                if (parent === member) return;
            }
        }
        member.domain?.remove?.(member);
        member.domain = this;
        ArrayPrototypePush(this.members, member);
    }
    remove(member: any): void {
        if (member?.domain === this) member.domain = null;
        const index = ArrayPrototypeIndexOf(this.members, member);
        if (index !== -1) ArrayPrototypeSplice(this.members, index, 1);
    }
    run<T>(callback: (...args: any[]) => T, ...args: any[]): T {
        validate(callback);
        this.enter();
        // As in Node, a synchronous throw leaves this domain active for fatal exception routing.
        const result = ReflectApply(callback, this, args);
        this.exit();
        return result;
    }
    bind<T extends Function>(callback: T): T {
        validate(callback);
        const domain = this;
        const bound = function (this: unknown, ...args: any[]) {
            domain.enter();
            const result = ReflectApply(callback, this, args);
            domain.exit();
            return result;
        };
        ObjectDefineProperty(bound, 'domain', { value: this, configurable: true, writable: true });
        return bound as unknown as T;
    }
    intercept<T extends Function>(callback: T): T {
        validate(callback);
        const domain = this;
        const bound = function (this: unknown, error: unknown, ...args: any[]) {
            if (error instanceof Error) {
                annotate(error, domain, undefined, callback);
                return domain.emit('error', error);
            }
            domain.enter();
            const result = ReflectApply(callback, this, args);
            domain.exit();
            return result;
        };
        ObjectDefineProperty(bound, 'domain', { value: this, configurable: true, writable: true });
        return bound as unknown as T;
    }
}
function dispatchError(error: unknown): boolean {
    const domain = current();
    if (!domain || domain.listenerCount('error') === 0) return false;
    annotate(error, domain);
    domain.exit();
    domain.emit('error', error);
    return true;
}
installDomainHooks({
    get: current,
    set(value) {
        setStack(value === null ? [] : [value as Domain]);
    },
    error: dispatchError,
});
export function create(): Domain {
    return new Domain();
}
export const createDomain = create;
// Node exposes active dynamically through its CommonJS export object.
export let active: Domain | null = null;
const domain = {
    Domain,
    create,
    createDomain,
    get active() {
        return current();
    },
    get _stack() {
        return stack();
    },
};
export default domain;

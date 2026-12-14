import { primordials } from 'tuki:core/primordials';
import {
    defineInterface,
    requiredArguments,
    checkBrand,
    isObject,
    illegalConstructor,
} from 'tuki:webidl/interfaces';
import { toDOMString, toEnum } from 'tuki:webidl/conversions';
import type { AbortSignal } from 'tuki:events/interfaces';
import {
    isAbortSignal,
    isAborted,
    abortReason,
    addAbortAlgorithm,
    removeAbortAlgorithm,
} from 'tuki:events/algorithms';
import {
    locksEnqueue,
    locksWait,
    locksCancel,
    locksRelease,
    locksStatus,
    locksQuery,
} from 'tuki:workers/ops';

const {
    ObjectFreeze,
    PromiseWithResolvers,
    PromiseResolve,
    PromisePrototypeThen,
    ReflectApply,
    TypeError,
    DOMException,
    JSONStringify,
    JSONParse,
    StringPrototypeStartsWith,
} = primordials;
const token = ObjectFreeze({});
const modes = ['exclusive', 'shared'] as const;
type Mode = (typeof modes)[number];
type Callback<T> = (lock: Lock | null) => T;
type Options = { mode?: Mode; ifAvailable?: boolean; steal?: boolean; signal?: AbortSignal };

export class Lock {
    #name: string;
    #mode: Mode;
    constructor(key?: object, name = '', mode: Mode = 'exclusive') {
        if (key !== token) throw illegalConstructor();
        this.#name = name;
        this.#mode = mode;
    }
    get name(): string {
        return this.#name;
    }
    get mode(): Mode {
        return this.#mode;
    }
}

export class LockManager {
    #brand = true;
    constructor(key?: object) {
        if (key !== token) throw illegalConstructor();
    }

    request<T>(name: string, callback: Callback<T>): Promise<Awaited<T>>;
    request<T>(name: string, options: Options, callback: Callback<T>): Promise<Awaited<T>>;
    async request<T>(name: unknown, options: unknown, callback?: Callback<T>): Promise<Awaited<T>> {
        checkBrand(this, (value) => isObject(value) && #brand in value, 'LockManager');
        requiredArguments(arguments.length, 2, "Failed to execute 'request' on 'LockManager'");
        const lockName = toDOMString(name, 'Lock name');
        if (arguments.length === 2) {
            callback = options as Callback<T>;
            options = undefined;
        }
        if (options != null && !isObject(options))
            throw new TypeError('Lock options must be an object');
        const input = options as Options | undefined;
        const available = !!input?.ifAvailable;
        const rawMode = input?.mode;
        const mode =
            rawMode === undefined ? 'exclusive' : toEnum(rawMode, modes, 'LockMode', 'mode');
        const signal = input?.signal;
        const steal = !!input?.steal;
        if (signal !== undefined && !isAbortSignal(signal))
            throw new TypeError('signal must be an AbortSignal');
        if (typeof callback !== 'function') throw new TypeError('Lock callback must be a function');
        if (StringPrototypeStartsWith(lockName, '-'))
            throw new DOMException('Reserved lock name', 'NotSupportedError');
        if (
            (steal && (available || mode === 'shared')) ||
            (signal !== undefined && (steal || available))
        ) {
            throw new DOMException('Invalid lock options', 'NotSupportedError');
        }
        if (signal !== undefined && isAborted(signal)) throw abortReason(signal);
        // Encode the name so lone UTF-16 surrogates survive the native UTF-8 boundary.
        const id = locksEnqueue(JSONStringify(lockName), mode === 'shared', available, steal);
        const abort = () => {
            locksCancel(id);
        };
        if (signal !== undefined) addAbortAlgorithm(signal, abort);
        let status: number;
        try {
            status = await locksWait(id, false);
        } catch (error) {
            locksRelease(id);
            throw error;
        } finally {
            if (signal !== undefined) removeAbortAlgorithm(signal, abort);
        }
        if (status === 2) {
            locksRelease(id);
            return await ReflectApply(callback, undefined, [null]);
        }
        if (status !== 1 || locksStatus(id) !== 1) {
            locksRelease(id);
            if (signal !== undefined && isAborted(signal)) throw abortReason(signal);
            throw new DOMException('Lock request aborted', 'AbortError');
        }

        const completion = PromiseWithResolvers<Awaited<T>>();
        let settled = false;
        const finish = (success: boolean, value: any) => {
            if (settled) return;
            settled = true;
            const revoked = locksStatus(id) === 4;
            locksRelease(id);
            if (revoked) completion.reject(new DOMException('Lock was stolen', 'AbortError'));
            else if (success) completion.resolve(value);
            else completion.reject(value);
        };
        PromisePrototypeThen(
            locksWait(id, true),
            (state) => {
                if (state === 4) finish(false, new DOMException('Lock was stolen', 'AbortError'));
            },
            (error) => finish(false, error),
        );
        try {
            const result = ReflectApply(callback, undefined, [new Lock(token, lockName, mode)]);
            PromisePrototypeThen(
                PromiseResolve(result),
                (value) => finish(true, value),
                (error) => finish(false, error),
            );
        } catch (error) {
            finish(false, error);
        }
        return completion.promise;
    }

    async query(): Promise<{
        held: { name: string; mode: Mode; clientId: string }[];
        pending: { name: string; mode: Mode; clientId: string }[];
    }> {
        checkBrand(this, (value) => isObject(value) && #brand in value, 'LockManager');
        const snapshot = locksQuery();
        for (let i = 0; i < snapshot.held.length; i++)
            snapshot.held[i].name = JSONParse(snapshot.held[i].name);
        for (let i = 0; i < snapshot.pending.length; i++)
            snapshot.pending[i].name = JSONParse(snapshot.pending[i].name);
        return snapshot;
    }
}

defineInterface(Lock.prototype, 'Lock', ['name', 'mode']);
defineInterface(LockManager.prototype, 'LockManager', ['request', 'query']);
export const locks = new LockManager(token);

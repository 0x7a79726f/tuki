// The public test surface. It exposes namespaces and errors, never the loader itself.
import * as loader from 'tuki:deferred/loader';

function capture(operation: () => unknown): unknown {
    try {
        return operation();
    } catch (error) {
        return error;
    }
}

export function target(): object {
    return loader.target();
}

export function probePrivate(): object {
    return loader.probePrivate();
}

export function failing(): unknown {
    return capture(loader.failing);
}

export function asyncParent(): unknown {
    return capture(loader.asyncParent);
}

export function reentrant(): unknown {
    return capture(loader.reentrant);
}

export function cycle(): unknown {
    return capture(loader.cycleA);
}

export function request(specifier: unknown): unknown {
    return capture(() => loader.load(specifier));
}

export function loadAndCall(specifier: string): unknown {
    return capture(() => loader.load(specifier)());
}

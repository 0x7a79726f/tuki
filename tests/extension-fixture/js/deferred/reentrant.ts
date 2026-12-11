import { reentrant } from 'tuki:deferred/loader';

// Calling the getter while this module evaluates must fail instead of relinking it.
let nested: unknown;

try {
    reentrant();
} catch (error) {
    nested = error;
}

export const error = nested;

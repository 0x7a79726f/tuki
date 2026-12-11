import { cycleC } from 'tuki:deferred/loader';

// cycle-c imports cycle-a, which is still evaluating.
let nested: unknown;

try {
    cycleC();
} catch (error) {
    nested = error;
}

export const error = nested;

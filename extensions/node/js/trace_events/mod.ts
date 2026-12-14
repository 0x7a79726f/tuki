import { primordials } from 'tuki:core/primordials';
import { codedError, invalidArgType, validateObject, validateString } from 'tuki:node/errors';
import { emitWarning } from 'tuki:node/process-core';

const {
    Error,
    Map,
    ArrayIsArray,
    ArrayPrototypeJoin,
    ArrayPrototypePush,
    ArrayPrototypeSort,
    MapPrototypeGet,
    MapPrototypeSet,
    MapPrototypeDelete,
    MapPrototypeEntries,
    MapIteratorPrototypeNext,
    MapPrototypeGetSize,
} = primordials;

// Runtime-local category accounting. Native trace recording is not implemented.
const enabledCategories = new Map<string, number>();
let enabledObjects = 0;

class Tracing {
    #categories: string[];
    #enabled = false;

    constructor(categories: string[]) {
        this.#categories = categories;
    }

    get categories(): string {
        return ArrayPrototypeJoin(this.#categories, ',');
    }

    get enabled(): boolean {
        return this.#enabled;
    }

    enable(): void {
        if (this.#enabled) return;
        this.#enabled = true;
        for (let i = 0; i < this.#categories.length; i++) {
            const category = this.#categories[i];
            if (category === '') continue;
            const count = MapPrototypeGet(enabledCategories, category) ?? 0;
            MapPrototypeSet(enabledCategories, category, count + 1);
        }
        if (++enabledObjects > 10) {
            emitWarning(
                'Possible trace_events memory leak detected. There are more than 10 enabled Tracing objects.',
            );
        }
    }

    disable(): void {
        if (!this.#enabled) return;
        this.#enabled = false;
        for (let i = 0; i < this.#categories.length; i++) {
            const category = this.#categories[i];
            const count = MapPrototypeGet(enabledCategories, category);
            if (count === undefined) continue;
            if (count === 1) {
                MapPrototypeDelete(enabledCategories, category);
            } else {
                MapPrototypeSet(enabledCategories, category, count - 1);
            }
        }
        enabledObjects--;
    }
}

export function createTracing(options: { categories: string[] }): Tracing {
    validateObject(options, 'options');
    const categories = options.categories;
    if (!ArrayIsArray(categories)) {
        throw invalidArgType('options.categories', 'an instance of Array', categories);
    }
    if (categories.length === 0) {
        throw codedError(
            Error,
            'ERR_TRACE_EVENTS_CATEGORY_REQUIRED',
            'At least one category is required',
        );
    }
    const copy: string[] = [];
    for (let i = 0; i < categories.length; i++) {
        const category = categories[i];
        validateString(category, 'options.categories[' + i + ']');
        ArrayPrototypePush(copy, category);
    }
    return new Tracing(copy);
}

export function getEnabledCategories(): string | undefined {
    if (!MapPrototypeGetSize(enabledCategories)) return undefined;
    const names: string[] = [];
    const entries = MapPrototypeEntries(enabledCategories);
    for (
        let entry = MapIteratorPrototypeNext(entries);
        !entry.done;
        entry = MapIteratorPrototypeNext(entries)
    ) {
        ArrayPrototypePush(names, entry.value[0]);
    }
    ArrayPrototypeSort(names);
    return ArrayPrototypeJoin(names, ',');
}

export default { createTracing, getEnabledCategories };

import { primordials } from 'tuki:core/primordials';
import { codedError, validateObject, validateString } from 'tuki:node/errors';
const { Error, ArrayIsArray, ArrayPrototypeJoin } = primordials;

class Tracing {
    #categories: string;
    constructor(categories: string[]) {
        this.#categories = ArrayPrototypeJoin(categories, ',');
    }
    get categories(): string {
        return this.#categories;
    }
    get enabled(): boolean {
        return false;
    }
    enable(): void {}
    disable(): void {}
}
export function createTracing(options: { categories: string[] }): Tracing {
    validateObject(options, 'options');
    const categories = options.categories;
    if (!ArrayIsArray(categories))
        throw codedError(Error, 'ERR_INVALID_ARG_TYPE', 'categories must be an array');
    if (categories.length === 0)
        throw codedError(
            Error,
            'ERR_TRACE_EVENTS_CATEGORY_REQUIRED',
            'At least one category is required',
        );
    for (let i = 0; i < categories.length; i++)
        validateString(categories[i], 'categories[' + i + ']');
    return new Tracing(categories);
}
export function getEnabledCategories(): undefined {
    return undefined;
}
export default { createTracing, getEnabledCategories };

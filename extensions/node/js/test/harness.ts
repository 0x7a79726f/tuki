// The node:test runner, following Node's lib/internal/test_runner/{harness,test}.js and
// the spec reporter. Tests run in the current process; there is no --test file runner.

import { primordials } from 'tuki:core/primordials';
import { captureStackFrames, mapStackFrames } from 'tuki:core/ops';
import {
    codedError,
    invalidArgType,
    validateFunction,
    validateInteger,
    validateNumber,
    validateObject,
    validateString,
    validateUint32,
} from 'tuki:node/errors';
import process from 'node:process';
import assert from 'node:assert';
import { AsyncLocalStorage } from 'node:async_hooks';
import { relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { inspect } from 'node:util';
import { clearInterval, clearTimeout, setInterval, setTimeout } from 'node:timers';
import { MockTracker } from 'tuki:node-test/mock';

const {
    MapPrototypeForEach,
    MapPrototypeHas,
    Error,
    Map,
    Number,
    Promise,
    Set,
    Symbol,
    ArrayPrototypeJoin,
    ArrayPrototypePop,
    ArrayPrototypePush,
    ArrayPrototypeShift,
    ArrayPrototypeSlice,
    ArrayPrototypeSplice,
    ArrayPrototypeUnshift,
    ObjectFreeze,
    PromisePrototypeThen,
    PromiseResolve,
    PromiseWithResolvers,
    ReflectApply,
    StringPrototypeRepeat,
    StringPrototypeSplit,
    StringPrototypeStartsWith,
    MapPrototypeSet,
    MapPrototypeGet,
    MapPrototypeDelete,
    SetPrototypeAdd,
    SetPrototypeDelete,
    SetPrototypeGetSize,
    MapPrototypeGetSize,
} = primordials;

function PromiseRace(promises: Promise<unknown>[]): Promise<unknown> {
    const { promise, resolve, reject } = PromiseWithResolvers<unknown>();
    for (let i = 0; i < promises.length; i++) {
        PromisePrototypeThen(promises[i], resolve, reject);
    }
    return promise;
}

function PromiseAll(promises: Promise<unknown>[]): Promise<void> {
    const { promise, resolve, reject } = PromiseWithResolvers<void>();
    let remaining = promises.length;
    if (remaining === 0) resolve();
    for (let i = 0; i < promises.length; i++) {
        PromisePrototypeThen(
            promises[i],
            () => {
                if (--remaining === 0) resolve();
            },
            reject,
        );
    }
    return promise;
}

const NativeAbortController = AbortController;
const hrtime = process.hrtime.bigint;
const TIMEOUT_MAX = 2 ** 31 - 1;
const kEmptyObject = ObjectFreeze({ __proto__: null }) as Record<string, unknown>;

const kCallbackAndPromisePresent = 'callbackAndPromisePresent';
const kCancelledByParent = 'cancelledByParent';
const kAborted = 'testAborted';
const kParentAlreadyFinished = 'parentAlreadyFinished';
const kSubtestsFailed = 'subtestsFailed';
const kTestCodeFailure = 'testCodeFailure';
const kTestTimeoutFailure = 'testTimeoutFailure';
const kHookFailure = 'hookFailed';
const kMultipleCallbackInvocations = 'multipleCallbackInvocations';
const kExpectedFailure = 'expectedFailure';

type HookName = 'before' | 'after' | 'beforeEach' | 'afterEach';

function noop() {}

function setFailureExitCode() {
    (process as { exitCode?: number }).exitCode = 1;
}

type TestFailure = Error & { code: string; failureType: string; cause: unknown };

function testFailure(error: unknown, failureType: string): TestFailure {
    const message = (error as { message?: unknown } | null | undefined)?.message ?? error;
    const failure = codedError(Error, 'ERR_TEST_FAILURE', `${message}`) as TestFailure;

    failure.failureType = failureType;
    failure.cause = error;

    return failure;
}

function isTestFailure(error: unknown): error is TestFailure {
    return (error as { code?: unknown } | null)?.code === 'ERR_TEST_FAILURE';
}

function abortError(message: string) {
    const error = codedError(Error, 'ABORT_ERR', message);

    error.name = 'AbortError';

    return error;
}

function isPromise(value: unknown): value is Promise<unknown> {
    return value instanceof Promise;
}

// Runs a function at most once and hands every caller the first result.
function runOnce<A extends unknown[], R>(fn: (...args: A) => R): (...args: A) => R {
    let called = false;
    let result: R;

    return function (this: unknown, ...args: A) {
        if (!called) {
            called = true;
            result = ReflectApply(fn, this, args);
        }

        return result;
    };
}

type Location = { line: number; column: number; file: string };

function callerLocation(constructorOpt: Function): Location | undefined {
    const frames = mapStackFrames(captureStackFrames(constructorOpt, 1));
    const frame = frames[0];

    if (frame === undefined || frame.file === null || frame.line === null) {
        return undefined;
    }

    let file = frame.file;

    if (StringPrototypeStartsWith(file, 'file://')) {
        file = fileURLToPath(file);
    }

    return { line: frame.line, column: frame.column ?? 0, file };
}

const testStorage = new AsyncLocalStorage<Test>();

function runInTestScope<R>(test: Test, fn: Function, thisArg: unknown, args: unknown[]): R {
    return testStorage.run(test, () => ReflectApply(fn, thisArg, args)) as R;
}

// Resolves when the signal aborts or, with a finite timeout, rejects after it.
function stopTest(timeout: number | null, signal: AbortSignal) {
    const { promise, resolve } = PromiseWithResolvers<void>();
    const onAbort = () => resolve();

    signal.addEventListener('abort', onAbort, { once: true });

    if (timeout === null) {
        return {
            promise,
            dispose: () => signal.removeEventListener('abort', onAbort),
        };
    }

    const timer = setTimeout(resolve, timeout);

    timer.unref();

    return {
        promise: PromisePrototypeThen(promise, () => {
            throw testFailure(`test timed out after ${timeout}ms`, kTestTimeoutFailure);
        }),
        dispose: () => {
            signal.removeEventListener('abort', onAbort);
            clearTimeout(timer);
        },
    };
}

function createDeferredCallback() {
    let calledCount = 0;
    const { promise, resolve, reject } = PromiseWithResolvers<void>();
    const cb = (error?: unknown) => {
        calledCount++;

        if (calledCount > 1) {
            if (calledCount === 2) {
                throw testFailure('callback invoked multiple times', kMultipleCallbackInvocations);
            }

            return;
        }

        if (error) {
            reject(error);
            return;
        }

        resolve();
    };

    return { promise, cb };
}

class TestPlan {
    expected: number;
    actual = 0;
    wait: boolean | number | undefined;
    #waitIndefinitely = false;
    #planPromise: ReturnType<typeof PromiseWithResolvers<void>> | null = null;
    #timeoutId: ReturnType<typeof setTimeout> | null = null;

    constructor(count: unknown, options: unknown = kEmptyObject) {
        validateUint32(count, 'count');
        validateObject(options, 'options');

        this.expected = count;

        const { wait } = options as { wait?: unknown };

        if (typeof wait === 'boolean') {
            this.wait = wait;
            this.#waitIndefinitely = wait;
        } else if (typeof wait === 'number') {
            validateNumber(wait, 'options.wait', 0, TIMEOUT_MAX);
            this.wait = wait;
        } else if (wait !== undefined) {
            throw invalidArgType('options.wait', 'of type boolean or number', wait);
        }
    }

    check(): Promise<void> | undefined {
        if (this.actual === this.expected) {
            if (this.#timeoutId) {
                clearTimeout(this.#timeoutId);
                this.#timeoutId = null;
            }

            if (this.#planPromise) {
                this.#planPromise.resolve();
                this.#planPromise = null;
            }

            return undefined;
        }

        if (this.wait === undefined || this.wait === false) {
            throw testFailure(
                `plan expected ${this.expected} assertions but received ${this.actual}`,
                kTestCodeFailure,
            );
        }

        if (!this.#planPromise) {
            const deferred = PromiseWithResolvers<void>();

            this.#planPromise = deferred;

            if (!this.#waitIndefinitely) {
                this.#timeoutId = setTimeout(() => {
                    deferred.reject(
                        testFailure(
                            `plan timed out after ${this.wait}ms with ${this.actual} ` +
                                `assertions when expecting ${this.expected}`,
                            kTestTimeoutFailure,
                        ),
                    );
                }, this.wait as number);
            }
        }

        return this.#planPromise.promise;
    }

    count() {
        this.actual++;

        if (this.#planPromise) {
            this.check();
        }
    }
}

const kAssertionNames = [
    'deepEqual',
    'deepStrictEqual',
    'doesNotMatch',
    'doesNotReject',
    'doesNotThrow',
    'equal',
    'fail',
    'ifError',
    'match',
    'notDeepEqual',
    'notDeepStrictEqual',
    'notEqual',
    'notStrictEqual',
    'partialDeepStrictEqual',
    'rejects',
    'strictEqual',
    'throws',
];

let assertionMap: Map<string, Function> | undefined;

function getAssertionMap() {
    if (assertionMap === undefined) {
        assertionMap = new Map();

        for (let index = 0; index < kAssertionNames.length; index++) {
            const name = kAssertionNames[index];
            const method = (assert as unknown as Record<string, unknown>)[name];

            if (typeof method === 'function') {
                MapPrototypeSet(assertionMap, name, method);
            }
        }
    }

    return assertionMap;
}

/** Implements `assert.register()` from node:test. */
export function registerAssertion(name: unknown, fn: unknown) {
    validateString(name, 'name');
    validateFunction(fn, 'fn');
    MapPrototypeSet(getAssertionMap(), name, fn);
}

export class TestContext {
    #assert: Record<string, Function> | undefined;
    #test: Test;

    constructor(test: Test) {
        this.#test = test;
    }

    get signal() {
        return this.#test.signal;
    }

    get name() {
        return this.#test.name;
    }

    get filePath() {
        return this.#test.entryFile;
    }

    get fullName() {
        return getFullName(this.#test);
    }

    get error() {
        return this.#test.error;
    }

    get passed() {
        return this.#test.passed;
    }

    get attempt() {
        return 0;
    }

    diagnostic(message: string) {
        this.#test.diagnostic(message);
    }

    plan(count: number, options: unknown = kEmptyObject) {
        if (this.#test.plan !== null) {
            throw testFailure('cannot set plan more than once', kTestCodeFailure);
        }

        this.#test.plan = new TestPlan(count, options);
    }

    get assert() {
        if (this.#assert === undefined) {
            const { plan } = this.#test;
            const methods = { __proto__: null } as unknown as Record<string, Function>;

            this.#assert = methods;

            MapPrototypeForEach(getAssertionMap(), (method, name) => {
                methods[name] = (...args: unknown[]) => {
                    plan?.count();

                    return ReflectApply(method, this, args);
                };
            });

            if (!MapPrototypeHas(getAssertionMap(), 'ok')) {
                methods.ok = (...args: unknown[]) => {
                    plan?.count();

                    return ReflectApply(assert.ok, undefined, args);
                };
            }
        }

        return this.#assert;
    }

    get mock() {
        this.#test.mock ??= new MockTracker();

        return this.#test.mock;
    }

    runOnly(value: unknown) {
        this.#test.runOnlySubtests = !!value;
    }

    skip(message?: string) {
        this.#test.skip(message);
    }

    todo(message?: string) {
        this.#test.todo(message);
    }

    test(name?: unknown, options?: unknown, fn?: unknown) {
        const loc = callerLocation(this.test);

        this.#test.plan?.count();

        const subtest = this.#test.createSubtest(Test, name, options, fn, { loc });

        return subtest.start();
    }

    before(fn: unknown, options?: object) {
        this.#test.createHook('before', fn, options, callerLocation(this.before));
    }

    after(fn: unknown, options?: object) {
        this.#test.createHook('after', fn, options, callerLocation(this.after));
    }

    beforeEach(fn: unknown, options?: object) {
        this.#test.createHook('beforeEach', fn, options, callerLocation(this.beforeEach));
    }

    afterEach(fn: unknown, options?: object) {
        this.#test.createHook('afterEach', fn, options, callerLocation(this.afterEach));
    }

    waitFor(condition: unknown, options: unknown = kEmptyObject) {
        validateFunction(condition, 'condition');
        validateObject(options, 'options');

        const { interval = 50, timeout = 1000 } = options as {
            interval?: number;
            timeout?: number;
        };

        validateNumber(interval, 'options.interval', 0, TIMEOUT_MAX);
        validateNumber(timeout, 'options.timeout', 0, TIMEOUT_MAX);

        const { promise, resolve, reject } = PromiseWithResolvers<unknown>();
        const noError = Symbol('noError');
        let cause: unknown = noError;
        let pollerId: ReturnType<typeof setTimeout> | undefined;

        const finish = (error: unknown, result?: unknown) => {
            clearTimeout(pollerId);
            clearTimeout(timeoutId);

            if (error === noError) {
                resolve(result);
            } else {
                reject(error);
            }
        };

        const timeoutId = setTimeout(() => {
            const error = new Error('waitFor() timed out') as Error & { cause?: unknown };

            if (cause !== noError) {
                error.cause = cause;
            }

            finish(error);
        }, timeout);

        const poller = async () => {
            try {
                const result = await condition();

                finish(noError, result);
            } catch (error) {
                cause = error;
                pollerId = setTimeout(poller, interval);
            }
        };

        poller();

        return promise;
    }
}

export class SuiteContext {
    #suite: Suite;

    constructor(suite: Suite) {
        this.#suite = suite;
    }

    get signal() {
        return this.#suite.signal;
    }

    get name() {
        return this.#suite.name;
    }

    get filePath() {
        return this.#suite.entryFile;
    }

    get fullName() {
        return getFullName(this.#suite);
    }

    get passed() {
        return this.#suite.passed;
    }

    get attempt() {
        return 0;
    }

    diagnostic(message: string) {
        this.#suite.diagnostic(message);
    }
}

type RunArgs = { ctx: TestContext | SuiteContext; args: unknown[] };

interface Counters {
    tests: number;
    failed: number;
    passed: number;
    cancelled: number;
    skipped: number;
    todo: number;
    topLevel: number;
    suites: number;
}

interface Harness {
    bootstrapPromise: Promise<void> | null;
    buildPromise: Promise<void> | null;
    buildSuites: Promise<void>[];
    isWaitingForBuildPhase: boolean;
    waitForBuildPhase(): Promise<void>;
    counters: Counters;
    success: boolean;
}

interface TestOptions {
    name?: unknown;
    fn?: unknown;
    parent?: Test | null;
    harness?: Harness;
    entryFile?: string;
    loc?: Location;
    concurrency?: unknown;
    only?: unknown;
    timeout?: unknown;
    todo?: unknown;
    skip?: unknown;
    signal?: unknown;
    plan?: unknown;
    expectFailure?: unknown;
}

type Hooks = Record<HookName, TestHook[]> & { ownAfterEachCount: number };

type Deferred = ReturnType<typeof PromiseWithResolvers<void>> & { test: Test };

export class Test {
    reportedType: 'test' | 'suite' | 'hook' = 'test';
    name: string;
    parent: Test | null;
    root: Test;
    harness: Harness;
    reporter: SpecReporter;
    nesting: number;
    concurrency: number;
    only: unknown;
    runOnlySubtests = false;
    timeout: number | null;
    entryFile: string | undefined;
    loc: Location | undefined;
    fn: Function;
    mock: MockTracker | null = null;
    plan: TestPlan | null = null;
    expectedAssertions: unknown;
    expectFailure: unknown;
    cancelled = false;
    skipped: boolean;
    isTodo: boolean;
    message: string | null | undefined;
    startTime: bigint | null = null;
    endTime: bigint | null = null;
    passed = false;
    error: unknown = null;
    abortController: AbortController;
    signal: AbortSignal;
    outerSignal: AbortSignal | undefined;
    diagnostics: string[] = [];
    testNumber = 0;
    outputSubtestCount = 0;
    childNumber: number;
    activeSubtests = 0;
    pendingSubtests: Deferred[] = [];
    readySubtests = new Map<number, Test>();
    unfinishedSubtests = new Set<Test>();
    subtestsPromise: ReturnType<typeof PromiseWithResolvers<void>> | null = null;
    subtests: Test[] = [];
    nextReportOrder = 1;
    reportOrder = 0;
    waitingOn = 0;
    finished = false;
    buildPhaseFinished = false;
    reported = false;
    hookType: HookName | undefined;
    hooks: Hooks = {
        __proto__: null,
        before: [],
        after: [],
        beforeEach: [],
        afterEach: [],
        ownAfterEachCount: 0,
    } as unknown as Hooks;
    #reportedSubtest = false;
    #ctx: TestContext | undefined;

    constructor(options: TestOptions) {
        let { fn, name } = options;
        const {
            parent: parentOption,
            concurrency,
            loc,
            only,
            timeout,
            todo,
            skip,
            signal,
        } = options;

        if (typeof fn !== 'function') {
            fn = noop;
        }

        if (typeof name !== 'string' || name === '') {
            name = (fn as Function).name || '<anonymous>';
        }

        const parent = parentOption instanceof Test ? parentOption : null;

        this.name = name as string;
        this.parent = parent;
        this.loc = loc;

        if (parent === null) {
            this.root = this;
            this.harness = options.harness!;
            this.reporter = new SpecReporter();
            this.concurrency = 1;
            this.nesting = 0;
            this.only = false;
            this.childNumber = 0;
            this.timeout = null;
            this.entryFile = options.entryFile;
        } else {
            this.root = parent.root;
            this.harness = parent.harness;
            this.reporter = parent.reporter;
            this.nesting = parent.parent === null ? parent.nesting : parent.nesting + 1;
            this.concurrency = parent.concurrency;
            this.only = only;
            this.childNumber = parent.subtests.length + 1;
            this.timeout = parent.timeout;
            this.entryFile = parent.entryFile;

            // Without --test-only, Node runs every test and leaves a warning.
            if (only || parent.runOnlySubtests) {
                this.diagnostic(
                    "'only' and 'runOnly' require the --test-only command-line option.",
                );
            }
        }

        switch (typeof concurrency) {
            case 'number':
                validateInteger(concurrency, 'options.concurrency', 1, 4294967295);
                this.concurrency = concurrency;
                break;
            case 'boolean':
                this.concurrency = concurrency ? Infinity : 1;
                break;
            default:
                if (concurrency != null) {
                    throw invalidArgType(
                        'options.concurrency',
                        'of type boolean or number',
                        concurrency,
                    );
                }
        }

        if (timeout != null && timeout !== Infinity) {
            validateNumber(timeout, 'options.timeout', 0, TIMEOUT_MAX);
            this.timeout = timeout;
        }

        if (skip) {
            fn = noop;
        }

        if (signal !== undefined) {
            if (
                signal === null ||
                typeof signal !== 'object' ||
                typeof (signal as AbortSignal).aborted !== 'boolean'
            ) {
                throw invalidArgType('options.signal', 'an instance of AbortSignal', signal);
            }
        }

        this.abortController = new NativeAbortController();
        this.outerSignal = signal as AbortSignal | undefined;
        this.signal = this.abortController.signal;
        this.outerSignal?.addEventListener('abort', this.#abortHandler);

        this.fn = fn as Function;
        this.expectedAssertions = options.plan;
        this.expectFailure = options.expectFailure || this.parent?.expectFailure;
        this.skipped = skip !== undefined && skip !== false;
        this.isTodo = (todo !== undefined && todo !== false) || !!this.parent?.isTodo;
        this.message = typeof skip === 'string' ? skip : typeof todo === 'string' ? todo : null;
    }

    hasConcurrency() {
        return this.concurrency > this.activeSubtests;
    }

    assignReportOrder(subtest: Test) {
        if (subtest.reportOrder === 0) {
            subtest.reportOrder = this.nextReportOrder++;
        }
    }

    async processPendingSubtests() {
        while (this.pendingSubtests.length > 0 && this.hasConcurrency()) {
            const deferred = ArrayPrototypeShift(this.pendingSubtests)!;

            this.assignReportOrder(deferred.test);
            await deferred.test.run();
            deferred.resolve();
        }
    }

    addReadySubtest(subtest: Test) {
        this.assignReportOrder(subtest);
        MapPrototypeSet(this.readySubtests, subtest.reportOrder, subtest);

        if (
            SetPrototypeDelete(this.unfinishedSubtests, subtest) &&
            SetPrototypeGetSize(this.unfinishedSubtests) === 0
        ) {
            this.subtestsPromise!.resolve();
        }
    }

    processReadySubtestRange(canSend: boolean) {
        const start = this.waitingOn;
        const end = start + MapPrototypeGetSize(this.readySubtests);

        for (let index = start; index < end; index++) {
            const subtest = MapPrototypeGet(this.readySubtests, index);

            if (subtest === undefined) {
                return;
            }

            canSend ||= this.isClearToSend();

            if (!canSend) {
                return;
            }

            subtest.finalize();
            MapPrototypeDelete(this.readySubtests, index);
        }
    }

    createSubtest(
        Factory: typeof Test,
        name: unknown,
        options: unknown,
        fn: unknown,
        overrides: TestOptions,
    ): Test {
        if (typeof name === 'function') {
            fn = name;
        } else if (name !== null && typeof name === 'object') {
            fn = options;
            options = name;
        } else if (typeof options === 'function') {
            fn = options;
        }

        if (options === null || typeof options !== 'object') {
            options = kEmptyObject;
        }

        let parent: Test = this;
        const preventAddingSubtests = this.finished || this.buildPhaseFinished;

        if (preventAddingSubtests) {
            while (parent.parent !== null) {
                parent = parent.parent;
            }
        }

        const test = new Factory({
            __proto__: null,
            fn,
            name,
            parent,
            ...(options as object),
            ...overrides,
        } as TestOptions);

        if (parent.waitingOn === 0) {
            parent.waitingOn = test.childNumber;
            parent.subtestsPromise = PromiseWithResolvers<void>();
        }

        if (preventAddingSubtests) {
            test.fail(
                testFailure(
                    'test could not be started because its parent finished',
                    kParentAlreadyFinished,
                ),
            );
        }

        ArrayPrototypePush(parent.subtests, test);

        return test;
    }

    #abortHandler = () => {
        const error = (this.outerSignal?.reason || abortError('The test was aborted')) as Error & {
            failureType?: string;
        };

        error.failureType = kAborted;
        this.cancel(error);
    };

    cancel(error?: unknown) {
        if (this.endTime !== null || this.error !== null) {
            return;
        }

        this.fail(
            error ||
                testFailure(
                    'test did not finish before its parent and was cancelled',
                    kCancelledByParent,
                ),
        );
        this.cancelled = true;
        this.abortController.abort();
    }

    computeInheritedHooks() {
        const parent = this.parent!;

        if (parent.hooks.beforeEach.length > 0) {
            ArrayPrototypeUnshift(this.hooks.beforeEach, ...parent.hooks.beforeEach);
        }

        if (parent.hooks.afterEach.length > 0) {
            ArrayPrototypePush(this.hooks.afterEach, ...parent.hooks.afterEach);
        }
    }

    createHook(name: HookName, fn: unknown, options: unknown, loc: Location | undefined) {
        const { timeout, signal } = (options ?? kEmptyObject) as {
            timeout?: unknown;
            signal?: unknown;
        };
        const hook = new TestHook(fn, {
            hookType: name,
            loc,
            parent: this,
            timeout,
            signal,
        });

        if (name === 'before' || name === 'after') {
            hook.run = runOnce(hook.run);
        }

        if (name === 'before' && this.startTime !== null) {
            PromisePrototypeThen(hook.run(this.getRunArgs()), () => {
                if (hook.error != null) {
                    this.fail(hook.error);
                }
            });
        }

        if (name === 'afterEach') {
            ArrayPrototypeSplice(this.hooks.afterEach, this.hooks.ownAfterEachCount, 0, hook);
            this.hooks.ownAfterEachCount++;
        } else {
            ArrayPrototypePush(this.hooks[name], hook);
        }
    }

    fail(error: unknown) {
        if (this.error !== null) {
            return;
        }

        this.passed = !!this.expectFailure;
        this.error = error;
    }

    pass() {
        if (this.error !== null) {
            return;
        }

        if (this.skipped || this.isTodo) {
            this.passed = true;
            return;
        }

        if (this.expectFailure) {
            this.passed = false;
            this.error = testFailure('test was expected to fail but passed', kExpectedFailure);
            return;
        }

        this.passed = true;
    }

    skip(message?: string) {
        this.skipped = true;
        this.message = message;
    }

    todo(message?: string) {
        this.isTodo = true;
        this.message = message;
    }

    diagnostic(message: string) {
        ArrayPrototypePush(this.diagnostics, message);
    }

    start(): Promise<void> {
        this.testNumber = ++this.parent!.outputSubtestCount;
        SetPrototypeAdd(this.parent!.unfinishedSubtests, this);

        if (this.harness.buildPromise || !this.parent!.hasConcurrency()) {
            const deferred = PromiseWithResolvers<void>() as Deferred;

            deferred.test = this;
            ArrayPrototypePush(this.parent!.pendingSubtests, deferred);

            return deferred.promise;
        }

        this.parent!.assignReportOrder(this);

        return this.run();
    }

    shouldAbort() {
        if (this.signal.aborted || this.outerSignal?.aborted) {
            this.#abortHandler();

            return true;
        }

        return false;
    }

    getCtx(): TestContext {
        this.#ctx ??= new TestContext(this);

        return this.#ctx;
    }

    getRunArgs(): RunArgs {
        const ctx = this.getCtx();

        return { ctx, args: [ctx] };
    }

    async runHook(hook: HookName, args: RunArgs) {
        try {
            const hooks = this.hooks[hook];

            for (let index = 0; index < hooks.length; index++) {
                const current = hooks[index];

                await current.run(args);

                if (current.error) {
                    throw current.error;
                }
            }
        } catch (error) {
            const failure = testFailure(`failed running ${hook} hook`, kHookFailure);

            failure.cause = isTestFailure(error) ? error.cause : error;
            throw failure;
        }
    }

    async run(): Promise<void> {
        if (this.parent !== null) {
            this.parent.activeSubtests++;
            this.computeInheritedHooks();
        }

        this.startTime ??= hrtime();

        if (this.shouldAbort()) {
            this.postRun();
            return;
        }

        const hookArgs = this.getRunArgs();
        const { args, ctx } = hookArgs;

        if (this.plan === null && this.expectedAssertions) {
            (ctx as TestContext).plan(this.expectedAssertions as number);
        }

        const wasSkippedBeforeRun = this.skipped;
        const after = async () => {
            if (this.hooks.after.length > 0) {
                await this.runHook('after', hookArgs);
            }
        };
        const afterEach = runOnce(async () => {
            if (
                this.parent !== null &&
                this.parent.hooks.afterEach.length > 0 &&
                !wasSkippedBeforeRun
            ) {
                await this.parent.runHook('afterEach', hookArgs);
            }
        });
        let stop: ReturnType<typeof stopTest> | undefined;

        try {
            if (this.parent !== null && this.parent.hooks.before.length > 0) {
                await this.parent.runHook('before', this.parent.getRunArgs());
            }

            if (this.parent !== null && this.parent.hooks.beforeEach.length > 0 && !this.skipped) {
                await this.parent.runHook('beforeEach', hookArgs);
            }

            stop = stopTest(this.timeout, this.signal);

            const runArgs = ArrayPrototypeSlice(args);
            const promises: Promise<unknown>[] = [];

            if (this.fn.length === runArgs.length + 1) {
                const { promise, cb } = createDeferredCallback();

                ArrayPrototypePush(runArgs, cb);

                const result = runInTestScope(this, this.fn, ctx, runArgs);

                if (isPromise(result)) {
                    this.fail(
                        testFailure(
                            'passed a callback but also returned a Promise',
                            kCallbackAndPromisePresent,
                        ),
                    );
                    ArrayPrototypePush(promises, result);
                } else {
                    ArrayPrototypePush(promises, promise);
                }
            } else {
                ArrayPrototypePush(
                    promises,
                    PromiseResolve(runInTestScope(this, this.fn, ctx, runArgs)),
                );
            }

            ArrayPrototypePush(promises, stop.promise);
            await PromiseRace(promises);
            this.shouldAbort();

            if (this.subtestsPromise !== null) {
                await PromiseRace([this.subtestsPromise.promise, stop.promise]);
            }

            if (this.plan !== null) {
                const planPromise = this.plan.check();

                if (planPromise) {
                    await PromiseRace([planPromise, stop.promise]);
                }
            }

            this.pass();
            await afterEach();
            await after();
        } catch (error) {
            if (isTestFailure(error)) {
                if (error.failureType === kTestTimeoutFailure) {
                    this.cancel(error);
                } else {
                    this.fail(error);
                }
            } else {
                this.fail(testFailure(error, kTestCodeFailure));
            }

            try {
                await afterEach();
            } catch {
                // The test is already failing.
            }

            try {
                await after();
            } catch {
                // The test is already failing.
            }
        } finally {
            stop?.dispose();

            if (this.parent !== null) {
                this.abortController.abort();
            }
        }

        if (this.parent !== null || typeof this.hookType === 'string') {
            this.postRun();
        }
    }

    postRun(pendingSubtestsError?: unknown) {
        this.endTime ??= hrtime();
        this.startTime ??= this.endTime;
        this.pendingSubtests = [];

        let failed = 0;

        for (let index = 0; index < this.subtests.length; index++) {
            const subtest = this.subtests[index];

            if (!subtest.finished) {
                subtest.cancel(pendingSubtestsError);
                subtest.postRun(pendingSubtestsError);
            }

            if (!subtest.passed && !subtest.isTodo) {
                failed++;
            }
        }

        if ((this.passed || this.parent === null) && failed > 0) {
            const noun = failed > 1 ? 'subtests' : 'subtest';

            this.fail(testFailure(`${failed} ${noun} failed`, kSubtestsFailed));
        }

        this.outerSignal?.removeEventListener('abort', this.#abortHandler);
        this.mock?.reset();

        if (this.parent !== null) {
            this.testNumber ||= ++this.parent.outputSubtestCount;
            this.parent.activeSubtests--;
            this.parent.addReadySubtest(this);
            this.parent.processReadySubtestRange(false);
            this.parent.processPendingSubtests();
        } else if (!this.reported) {
            this.reported = true;
            this.reportSummary();
        }
    }

    reportSummary() {
        const { counters } = this.harness;
        const duration = this.duration();

        for (let index = 0; index < this.diagnostics.length; index++) {
            this.reporter.diagnostic(this.nesting, this.diagnostics[index]);
        }

        this.reporter.diagnostic(this.nesting, `tests ${counters.tests}`);
        this.reporter.diagnostic(this.nesting, `suites ${counters.suites}`);
        this.reporter.diagnostic(this.nesting, `pass ${counters.passed}`);
        this.reporter.diagnostic(this.nesting, `fail ${counters.failed}`);
        this.reporter.diagnostic(this.nesting, `cancelled ${counters.cancelled}`);
        this.reporter.diagnostic(this.nesting, `skipped ${counters.skipped}`);
        this.reporter.diagnostic(this.nesting, `todo ${counters.todo}`);
        this.reporter.diagnostic(this.nesting, `duration_ms ${duration}`);
        this.reporter.summary();

        if (!this.harness.success) {
            setFailureExitCode();
        }
    }

    isClearToSend(): boolean {
        return (
            this.parent === null ||
            (this.parent.waitingOn === this.reportOrder && this.parent.isClearToSend())
        );
    }

    finalize() {
        this.processReadySubtestRange(true);
        this.report();
        this.parent!.waitingOn++;
        this.finished = true;

        if (this.parent === this.root && this.root.waitingOn > this.root.subtests.length) {
            // Every top-level test has finished, so run the root's after hooks.
            this.root.run();
        }
    }

    duration() {
        return Number(this.endTime! - this.startTime!) / 1_000_000;
    }

    report() {
        countCompletedTest(this);

        if (this.outputSubtestCount === 0) {
            this.reportStarted();
        }

        this.reporter.result(this);

        for (let index = 0; index < this.diagnostics.length; index++) {
            this.reporter.diagnostic(this.nesting, this.diagnostics[index]);
        }
    }

    reportStarted() {
        if (this.#reportedSubtest || this.parent === null) {
            return;
        }

        this.#reportedSubtest = true;
        this.parent.reportStarted();
        this.reporter.start(this);
    }
}

function countCompletedTest(test: Test) {
    const { harness } = test;
    const { counters } = harness;

    if (test.nesting === 0) {
        counters.topLevel++;
    }

    if (test.reportedType === 'suite') {
        counters.suites++;

        if (!test.passed) {
            harness.success = false;
        }

        return;
    }

    if (test.skipped) {
        counters.skipped++;
    } else if (test.isTodo) {
        counters.todo++;
    } else if (test.cancelled) {
        counters.cancelled++;
        harness.success = false;
    } else if (!test.passed) {
        counters.failed++;
        harness.success = false;
    } else {
        counters.passed++;
    }

    counters.tests++;
}

export class TestHook extends Test {
    parentTest: Test;
    #args: RunArgs | undefined;

    constructor(
        fn: unknown,
        options: {
            hookType: HookName;
            loc: Location | undefined;
            parent: Test;
            timeout: unknown;
            signal: unknown;
        },
    ) {
        const { hookType, loc, parent, timeout, signal } = options;

        super({
            __proto__: null,
            fn,
            loc,
            timeout,
            signal,
            harness: parent.root.harness,
        } as TestOptions);

        this.reportedType = 'hook';
        this.reporter = parent.reporter;
        this.parentTest = parent;
        this.hookType = hookType;
    }

    run(args?: RunArgs): Promise<void> {
        if (this.error && !this.outerSignal?.aborted) {
            this.passed = false;
            this.error = null;
            this.abortController.abort();
            this.abortController = new NativeAbortController();
            this.signal = this.abortController.signal;
        }

        this.#args = args;

        return super.run();
    }

    getCtx() {
        return this.parentTest.getCtx();
    }

    getRunArgs() {
        return this.#args!;
    }

    postRun() {
        const { error, loc, parentTest: parent } = this;

        if (error && parent === parent.root && this.hookType === 'after') {
            if (isTestFailure(error)) {
                error.failureType = kHookFailure;
            }

            this.endTime ??= hrtime();
            parent.harness.success = false;
            parent.reporter.hookFailure(this, loc);
        }
    }
}

export class Suite extends Test {
    buildSuite: Promise<void>;

    constructor(options: TestOptions) {
        super(options);

        this.reportedType = 'suite';

        if (options.timeout == null) {
            this.timeout = null;
        }

        this.buildSuite = this.createBuild();
        this.fn = noop;
    }

    async createBuild() {
        try {
            const { ctx, args } = this.getRunArgs();

            await runInTestScope(this, this.fn, ctx, args);
        } catch (error) {
            this.fail(testFailure(error, kTestCodeFailure));
        }

        this.buildPhaseFinished = true;
    }

    getRunArgs(): RunArgs {
        const ctx = new SuiteContext(this);

        return { ctx, args: [ctx] };
    }

    async run() {
        this.computeInheritedHooks();

        const hookArgs = this.getRunArgs();
        const after = runOnce(() => this.runHook('after', hookArgs));
        let stop: ReturnType<typeof stopTest> | undefined;

        try {
            this.parent!.activeSubtests++;
            await this.buildSuite;
            this.startTime = hrtime();

            if (this.shouldAbort()) {
                this.subtests = [];
                this.postRun();
                return;
            }

            if (this.parent!.hooks.before.length > 0) {
                await this.parent!.runHook('before', this.parent!.getRunArgs());
            }

            await this.runHook('before', hookArgs);

            stop = stopTest(this.timeout, this.signal);

            const subtests = this.skipped || this.error ? [] : this.subtests;
            const started: Promise<void>[] = [];

            for (let index = 0; index < subtests.length; index++) {
                ArrayPrototypePush(started, subtests[index].start());
            }

            await PromiseRace([PromiseAll(started), stop.promise]);
            await after();
            this.pass();
        } catch (error) {
            try {
                await after();
            } catch {
                // The suite is already failing.
            }

            if (isTestFailure(error)) {
                this.fail(error);
            } else {
                this.fail(testFailure(error, kTestCodeFailure));
            }
        } finally {
            stop?.dispose();
        }

        this.postRun();
    }
}

function getFullName(test: Test) {
    if (test === test.root) {
        return test.name;
    }

    let fullName = test.name;

    for (let current = test.parent!; current !== current.root; current = current.parent!) {
        fullName = `${current.name} > ${fullName}`;
    }

    return fullName;
}

const kSymbols = {
    fail: '✖ ',
    pass: '✔ ',
    diagnostic: 'ℹ ',
    arrowRight: '▶ ',
    hyphenMinus: '﹣ ',
    warningAlert: '⚠ ',
};

function indent(nesting: number) {
    return StringPrototypeRepeat('  ', nesting);
}

interface ReportedTest {
    test: Test;
    type: 'pass' | 'fail';
    duration: number;
}

// Writes Node's spec reporter format to stdout.
class SpecReporter {
    #stack: Test[] = [];
    #failedTests: ReportedTest[] = [];
    #colors: boolean | undefined;

    #useColors() {
        if (this.#colors === undefined) {
            const stdout = process.stdout as { isTTY?: boolean; hasColors?: () => boolean };

            this.#colors =
                !!stdout.isTTY && typeof stdout.hasColors === 'function' && stdout.hasColors();
        }

        return this.#colors;
    }

    #color(code: string) {
        return this.#useColors() ? code : '';
    }

    #write(text: string) {
        if (text !== '') {
            process.stdout.write(text);
        }
    }

    start(test: Test) {
        ArrayPrototypeUnshift(this.#stack, test);
    }

    result(test: Test) {
        const report: ReportedTest = {
            test,
            type: test.passed ? 'pass' : 'fail',
            duration: test.duration(),
        };

        if (
            report.type === 'fail' &&
            (test.error as { failureType?: string } | null)?.failureType !== kSubtestsFailed
        ) {
            ArrayPrototypePush(this.#failedTests, report);
        }

        ArrayPrototypeShift(this.#stack);

        let prefix = '';

        while (this.#stack.length > 0) {
            const parent = ArrayPrototypePop(this.#stack)!;

            prefix += `${indent(parent.nesting)}${kSymbols.arrowRight}${parent.name}\n`;
        }

        this.#write(`${this.#formatTestReport(report, false, prefix, indent(test.nesting))}\n`);
    }

    hookFailure(hook: TestHook, loc: Location | undefined) {
        const report: ReportedTest = { test: hook, type: 'fail', duration: hook.duration() };

        ArrayPrototypePush(this.#failedTests, report);
        this.#write(`${this.#formatTestReport(report, false, '', '', loc?.file)}\n`);
    }

    diagnostic(nesting: number, message: string) {
        const blue = this.#color('\x1b[34m');
        const white = this.#color('\x1b[39m');

        this.#write(`${blue}${indent(nesting)}${kSymbols.diagnostic}${message}${white}\n`);
    }

    summary() {
        if (this.#failedTests.length === 0) {
            return;
        }

        const red = this.#color('\x1b[31m');
        const white = this.#color('\x1b[39m');
        const results = [`\n${red}${kSymbols.fail}failing tests:${white}\n`];
        const cwd = process.cwd();

        for (let index = 0; index < this.#failedTests.length; index++) {
            const report = this.#failedTests[index];
            const { loc } = report.test;

            if (loc) {
                ArrayPrototypePush(
                    results,
                    `test at ${relative(cwd, loc.file)}:${loc.line}:${loc.column}`,
                );
            }

            ArrayPrototypePush(results, this.#formatTestReport(report, true, '', ''));
        }

        this.#failedTests = [];
        this.#write(`${ArrayPrototypeJoin(results, '\n')}\n`);
    }

    #formatError(error: unknown, indentation: string) {
        const cause = isTestFailure(error) ? error.cause : error;
        const lines = StringPrototypeSplit(
            inspect(cause, { colors: this.#useColors(), breakLength: Infinity }),
            /\r?\n/,
        );

        return `\n${indentation}  ${ArrayPrototypeJoin(lines, `\n${indentation}  `)}\n`;
    }

    #formatTestReport(
        report: ReportedTest,
        showErrorDetails: boolean,
        prefix: string,
        indentation: string,
        name = report.test.name,
    ) {
        const { test } = report;
        const gray = this.#color('\x1b[90m');
        const white = this.#color('\x1b[39m');
        let color = report.type === 'pass' ? this.#color('\x1b[32m') : this.#color('\x1b[31m');
        let symbol = report.type === 'pass' ? kSymbols.pass : kSymbols.fail;
        const duration = report.duration ? ` ${gray}(${report.duration}ms)${white}` : '';
        let title = `${name}${duration}`;

        if (test.skipped) {
            const skip = test.message;

            title += ` # ${typeof skip === 'string' && skip.length ? skip : 'SKIP'}`;
            color = gray;
            symbol = kSymbols.hyphenMinus;
        } else if (test.isTodo) {
            const todo = test.message;

            title += ` # ${typeof todo === 'string' && todo.length ? todo : 'TODO'}`;

            if (report.type === 'fail') {
                color = this.#color('\x1b[33m');
                symbol = kSymbols.warningAlert;
            }
        } else if (test.expectFailure) {
            title += ' # EXPECTED FAILURE';
        }

        const error =
            showErrorDetails && !test.passed && test.error
                ? this.#formatError(test.error, indentation)
                : '';

        return `${prefix}${indentation}${color}${symbol}${title}${white}${error}`;
    }
}

let globalRoot: Test | undefined;

function createProcessEventHandler(eventName: string, root: Test) {
    return (error: unknown) => {
        if (root.harness.bootstrapPromise) {
            throw error;
        }

        const test = testStorage.getStore();

        if (!test || test.finished || test.hookType) {
            let message: string;

            if (test) {
                const name = test.hookType ? `Test hook "${test.hookType}"` : `Test "${test.name}"`;
                let location = '';

                if (test.loc) {
                    const path = relative(process.cwd(), test.loc.file);

                    location = ` at ${path}:${test.loc.line}:${test.loc.column}`;
                }

                message =
                    `Error: ${name}${location} generated asynchronous activity after the test ` +
                    `ended. This activity created the error "${error}" and would have caused ` +
                    `the test to fail, but instead triggered an ${eventName} event.`;
            } else {
                message =
                    'Error: A resource generated asynchronous activity after the test ended. ' +
                    `This activity created the error "${error}" which triggered an ` +
                    `${eventName} event, caught by the test runner.`;
            }

            root.diagnostic(message);
            root.harness.success = false;
            setFailureExitCode();

            return;
        }

        test.fail(testFailure(error, eventName));
        test.abortController.abort();
    };
}

function setupProcessState(root: Test) {
    const exceptionHandler = createProcessEventHandler('uncaughtException', root);
    const rejectionHandler = createProcessEventHandler('unhandledRejection', root);

    const exitHandler = async () => {
        const { hooks } = root;

        if (root.subtests.length === 0 && (hooks.before.length > 0 || hooks.after.length > 0)) {
            // Run global before and after hooks when no tests were declared.
            await root.run();
        }

        if (root.subtestsPromise !== null) {
            // Keep the process alive until every subtest settles.
            const keepAlive = setInterval(noop, TIMEOUT_MAX);

            await root.subtestsPromise.promise;
            clearInterval(keepAlive);
        }

        root.postRun(
            testFailure(
                'Promise resolution is still pending but the event loop has already resolved',
                kCancelledByParent,
            ),
        );

        process.removeListener('uncaughtException', exceptionHandler);
        process.removeListener('unhandledRejection', rejectionHandler);
        process.removeListener('beforeExit', exitHandler);
    };

    process.on('uncaughtException', exceptionHandler);
    process.on('unhandledRejection', rejectionHandler);
    process.on('beforeExit', exitHandler);
}

function lazyBootstrapRoot(): Test {
    if (globalRoot === undefined) {
        const buildPhase = PromiseWithResolvers<void>();
        const harness: Harness = {
            bootstrapPromise: PromiseResolve(),
            buildPromise: buildPhase.promise,
            buildSuites: [],
            isWaitingForBuildPhase: false,
            async waitForBuildPhase() {
                if (harness.buildSuites.length > 0) {
                    await PromiseAll(harness.buildSuites);
                }

                buildPhase.resolve();
            },
            counters: {
                tests: 0,
                failed: 0,
                passed: 0,
                cancelled: 0,
                skipped: 0,
                todo: 0,
                topLevel: 0,
                suites: 0,
            },
            success: true,
        };
        const entryFile = process.argv[1];

        globalRoot = new Test({
            __proto__: null,
            name: '<root>',
            harness,
            entryFile,
            loc: entryFile ? { line: 1, column: 1, file: entryFile } : undefined,
        } as TestOptions);
        setupProcessState(globalRoot);
        globalRoot.startTime = hrtime();
    }

    return globalRoot;
}

async function startSubtestAfterBootstrap(subtest: Test) {
    const { harness } = subtest.root;

    if (harness.buildPromise) {
        if (harness.bootstrapPromise) {
            await harness.bootstrapPromise;
            harness.bootstrapPromise = null;
        }

        if (subtest instanceof Suite) {
            ArrayPrototypePush(harness.buildSuites, subtest.buildSuite);
        }

        if (!harness.isWaitingForBuildPhase) {
            harness.isWaitingForBuildPhase = true;
            queueMicrotask(() => {
                harness.waitForBuildPhase();
            });
        }

        await harness.buildPromise;
        harness.buildPromise = null;
    }

    await subtest.start();
}

type Factory = typeof Test;
type Keyword = 'expectFailure' | 'skip' | 'todo' | 'only';

function runInParentContext(Factory: Factory) {
    function run(name: unknown, options: unknown, fn: unknown, overrides: TestOptions) {
        const parent = testStorage.getStore() || lazyBootstrapRoot();
        const subtest = parent.createSubtest(Factory, name, options, fn, overrides);

        if (parent instanceof Suite) {
            return PromiseResolve();
        }

        return startSubtestAfterBootstrap(subtest);
    }

    const test = function test(name?: unknown, options?: unknown, fn?: unknown) {
        return run(name, options, fn, { loc: callerLocation(test) });
    } as ((name?: unknown, options?: unknown, fn?: unknown) => Promise<void>) &
        Record<Keyword, (name?: unknown, options?: unknown, fn?: unknown) => Promise<void>>;

    const keywords: Keyword[] = ['expectFailure', 'skip', 'todo', 'only'];

    for (let index = 0; index < keywords.length; index++) {
        const keyword = keywords[index];
        const variant = (name?: unknown, options?: unknown, fn?: unknown) =>
            run(name, options, fn, { [keyword]: true, loc: callerLocation(variant) });

        test[keyword] = variant;
    }

    return test;
}

function hook(hookType: HookName) {
    const register = (fn: unknown, options?: object) => {
        const parent = testStorage.getStore() || lazyBootstrapRoot();

        parent.createHook(hookType, fn, options, callerLocation(register));
    };

    return register;
}

export function getTestContext() {
    const test = testStorage.getStore();

    if (test === undefined) {
        return undefined;
    }

    return test.getCtx();
}

export const test = runInParentContext(Test);
export const suite = runInParentContext(Suite as unknown as Factory);
export const before = hook('before');
export const after = hook('after');
export const beforeEach = hook('beforeEach');
export const afterEach = hook('afterEach');

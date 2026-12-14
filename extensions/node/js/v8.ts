// node:v8 on LibJS. Heap statistics come from the same source as process.memoryUsage(), so
// engine heap sizes are 0 until LibJS exposes them. LibJS has no fixed heap limit, so the
// limit is the host's total memory. V8-specific features, such as V8's serialization format,
// heap snapshots, coverage and promise hooks, throw ERR_NOT_IMPLEMENTED.
import { primordials } from 'tuki:core/primordials';
import { codedError, validateInteger, validateString } from 'tuki:node/errors';
import { processMemoryUsage } from 'tuki:node/ops';
import { totalmem } from 'node:os';
import process from 'node:process';

const { Error, StringPrototypeCharCodeAt } = primordials;
const MathImul = Math.imul;

function unsupported(feature: string): Error {
    return codedError(Error, 'ERR_NOT_IMPLEMENTED', `node:v8: ${feature} is not implemented`);
}

// A stable tag for this runtime version. Tuki has no V8 code cache to invalidate.
let versionTag: number | undefined;

export function cachedDataVersionTag(): number {
    if (versionTag === undefined) {
        const version = process.version;
        let hash = 0x811c9dc5;

        for (let index = 0; index < version.length; index++) {
            hash = MathImul(hash ^ StringPrototypeCharCodeAt(version, index), 0x01000193);
        }

        versionTag = hash >>> 0;
    }

    return versionTag;
}

export function getHeapStatistics() {
    const [, heapTotal, heapUsed, external] = processMemoryUsage();
    const limit = totalmem();

    return {
        total_heap_size: heapTotal,
        total_heap_size_executable: 0,
        total_physical_size: heapTotal,
        total_available_size: limit - heapUsed,
        used_heap_size: heapUsed,
        heap_size_limit: limit,
        malloced_memory: 0,
        peak_malloced_memory: 0,
        does_zap_garbage: 0,
        number_of_native_contexts: 1,
        number_of_detached_contexts: 0,
        total_global_handles_size: 0,
        used_global_handles_size: 0,
        external_memory: external,
    };
}

// LibJS does not divide its heap into V8's spaces.
export function getHeapSpaceStatistics(): never[] {
    return [];
}

export function getHeapCodeStatistics() {
    return {
        code_and_metadata_size: 0,
        bytecode_and_metadata_size: 0,
        external_script_source_size: 0,
        cpu_profiler_metadata_size: 0,
    };
}

// V8 flags have no meaning for LibJS, so they are validated and ignored.
export function setFlagsFromString(flags: unknown): void {
    validateString(flags, 'flags');
}

// Snapshots are written when the V8 heap nears its limit, which LibJS never reports.
export function setHeapSnapshotNearHeapLimit(limit: unknown): void {
    validateInteger(limit, 'limit', 1, 0xffffffff);
}

export function isStringOneByteRepresentation(content: unknown): boolean {
    validateString(content, 'content');

    for (let index = 0; index < content.length; index++) {
        if (StringPrototypeCharCodeAt(content, index) > 0xff) return false;
    }

    return true;
}

function unsupportedFunction(feature: string) {
    return function () {
        throw unsupported(feature);
    };
}

export const getHeapSnapshot = unsupportedFunction('getHeapSnapshot');
export const writeHeapSnapshot = unsupportedFunction('writeHeapSnapshot');
export const getCppHeapStatistics = unsupportedFunction('getCppHeapStatistics');
export const serialize = unsupportedFunction('serialize');
export const deserialize = unsupportedFunction('deserialize');
export const takeCoverage = unsupportedFunction('takeCoverage');
export const stopCoverage = unsupportedFunction('stopCoverage');
export const queryObjects = unsupportedFunction('queryObjects');
export const startCpuProfile = unsupportedFunction('startCpuProfile');

class UnsupportedSerializer {
    constructor() {
        throw unsupported('V8 serialization');
    }
}

export class Serializer extends UnsupportedSerializer {}
export class Deserializer extends UnsupportedSerializer {}
export class DefaultSerializer extends Serializer {}
export class DefaultDeserializer extends Deserializer {}

export class GCProfiler {
    constructor() {
        throw unsupported('GCProfiler');
    }
}

const unsupportedHook = unsupportedFunction('promiseHooks');

export const promiseHooks = {
    onInit: unsupportedHook,
    onSettled: unsupportedHook,
    onBefore: unsupportedHook,
    onAfter: unsupportedHook,
    createHook: unsupportedHook,
};

const unsupportedSnapshot = unsupportedFunction('startupSnapshot');

export const startupSnapshot = {
    addSerializeCallback: unsupportedSnapshot,
    addDeserializeCallback: unsupportedSnapshot,
    setDeserializeMainFunction: unsupportedSnapshot,
    isBuildingSnapshot: () => false,
};

export default {
    cachedDataVersionTag,
    getHeapSnapshot,
    getHeapStatistics,
    getHeapSpaceStatistics,
    getHeapCodeStatistics,
    getCppHeapStatistics,
    setFlagsFromString,
    Serializer,
    Deserializer,
    DefaultSerializer,
    DefaultDeserializer,
    deserialize,
    takeCoverage,
    stopCoverage,
    serialize,
    writeHeapSnapshot,
    promiseHooks,
    queryObjects,
    startupSnapshot,
    setHeapSnapshotNearHeapLimit,
    GCProfiler,
    isStringOneByteRepresentation,
    startCpuProfile,
};

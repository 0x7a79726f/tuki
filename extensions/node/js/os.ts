import {
    osAvailableParallelism,
    osConstants,
    osCpuCount,
    osCpus,
    osEndianness,
    osFreeMemory,
    osGetPriority,
    osHostname,
    osInformation,
    osLoadavg,
    osNetworkInterfaces,
    osSetPriority,
    osTotalMemory,
    osUptime,
    osUserInfo,
} from 'tuki:node/ops';
import { primordials } from 'tuki:core/primordials';
import { arch as processArch, platform as processPlatform, env } from 'node:process';
import { validateInt32 } from 'tuki:node/errors';
import { bufferFrom, bufferToString } from 'tuki:node/buffer';

const {
    Array: ArrayCtor,
    ArrayPrototypePush,
    ObjectCreate,
    ObjectDefineProperty,
    ObjectFreeze,
    ObjectGetOwnPropertyDescriptor,
    ObjectPrototypeHasOwnProperty,
    ReflectApply,
    StringPrototypeSlice,
    SymbolToPrimitive,
} = primordials;

const windows = processPlatform === 'win32';

export const EOL = windows ? '\r\n' : '\n';
export const devNull = windows ? '\\\\.\\nul' : '/dev/null';
export const constants = osConstants();
ObjectFreeze(constants.signals);

export function arch() {
    return processArch;
}

export function platform() {
    return processPlatform;
}

export const endianness = osEndianness;
export const availableParallelism = osAvailableParallelism;
export const freemem = osFreeMemory;
export const totalmem = osTotalMemory;
export const loadavg = osLoadavg;
export const hostname = osHostname;
export const uptime = osUptime;

let information: [string, string, string, string];

function info() {
    return (information ??= osInformation());
}

export function type() {
    return info()[0];
}

export function version() {
    return info()[1];
}

export function release() {
    return info()[2];
}

export function machine() {
    return info()[3];
}

function readCpus() {
    const data = osCpus();
    const result = [];

    for (let i = 0; i < data.length; i += 7) {
        ArrayPrototypePush(result, {
            model: data[i] as string,
            speed: data[i + 1] as number,
            times: {
                user: data[i + 2] as number,
                nice: data[i + 3] as number,
                sys: data[i + 4] as number,
                idle: data[i + 5] as number,
                irq: data[i + 6] as number,
            },
        });
    }

    return result;
}

type CpuInfo = ReturnType<typeof readCpus>[number];

// Most consumers only need cpus().length. Do not read /proc/cpuinfo, query
// Mach processor times or open Windows registry keys until an element is read.
// Each call owns one snapshot; do not share mutable CPU objects between calls.
export function cpus(): CpuInfo[] {
    const count = osCpuCount();

    // If the cheap count query fails, fall back to the actual snapshot.
    if (count === 0) return readCpus();

    const result: CpuInfo[] = new ArrayCtor(count);
    let snapshot: CpuInfo[] | undefined;

    function read(index: number): CpuInfo {
        snapshot ??= readCpus();
        return snapshot[index];
    }

    for (let i = 0; i < count; i++) {
        // A genuine array with enumerable own indices, not a Proxy or holes.
        // Replace the accessor when read or assigned, without overwriting any
        // other indices that the caller has mutated or deleted.
        let assigned = false;
        let assignedValue: CpuInfo;

        function materialize(value: CpuInfo) {
            const descriptor = ObjectGetOwnPropertyDescriptor(result, i);
            if (descriptor?.configurable && descriptor.get === get) {
                ObjectDefineProperty(result, i, {
                    value,
                    writable: true,
                    enumerable: true,
                    configurable: true,
                });
            }
            return value;
        }

        function get() {
            return materialize(assigned ? assignedValue : read(i));
        }

        function set(value: CpuInfo) {
            assigned = true;
            assignedValue = value;
            materialize(value);
        }

        ObjectDefineProperty(result, i, {
            get,
            set,
            enumerable: true,
            configurable: true,
        });
    }

    return result;
}

export function homedir() {
    return (windows ? env.USERPROFILE : env.HOME) || osUserInfo().homedir;
}

export function tmpdir() {
    if (windows) {
        const directory =
            env.TEMP || env.TMP || (env.SystemRoot || env.windir || 'C:\\Windows') + '\\temp';
        return directory.length > 1 &&
            directory[directory.length - 1] === '\\' &&
            directory[directory.length - 2] !== ':'
            ? StringPrototypeSlice(directory, 0, -1)
            : directory;
    }
    const directory = env.TMPDIR || env.TMP || env.TEMP || '/tmp';
    return directory.length > 1 && directory[directory.length - 1] === '/'
        ? StringPrototypeSlice(directory, 0, -1)
        : directory;
}

export function userInfo(options?: { encoding?: string }) {
    const encoding = options?.encoding;
    const user = osUserInfo();

    function encode(value: string) {
        if (encoding === 'buffer') return bufferFrom(value, 'utf8');
        if (typeof encoding !== 'string' || encoding === 'utf8' || encoding === 'utf-8') {
            return value;
        }
        try {
            return ReflectApply(bufferToString, bufferFrom(value, 'utf8'), [encoding]);
        } catch {
            return value;
        }
    }

    const result = ObjectCreate(null);
    result.uid = user.uid;
    result.gid = user.gid;
    result.username = encode(user.username);
    result.homedir = encode(user.homedir);
    result.shell = user.shell == null ? null : encode(user.shell);
    return result;
}

export function networkInterfaces() {
    const data = osNetworkInterfaces();
    const result = {};

    for (let i = 0; i < data.length; i += 8) {
        const name = data[i] as string;
        const family = data[i + 3] as string;
        const entry = {
            address: data[i + 1] as string,
            netmask: data[i + 2] as string,
            family,
            mac: data[i + 4] as string,
            internal: data[i + 5] as boolean,
            cidr: (data[i + 7] as string) || null,
        };

        if (family === 'IPv6') {
            ObjectDefineProperty(entry, 'scopeid', {
                value: data[i + 6],
                enumerable: true,
                writable: true,
                configurable: true,
            });
        }

        if (ObjectPrototypeHasOwnProperty(result, name)) {
            ArrayPrototypePush(result[name], entry);
        } else {
            ObjectDefineProperty(result, name, {
                value: [entry],
                enumerable: true,
                writable: true,
                configurable: true,
            });
        }
    }
    return result;
}

export function getPriority(pid = 0) {
    validateInt32(pid, 'pid');
    return osGetPriority(pid);
}

export function setPriority(pid: number, priority?: number) {
    if (priority === undefined) {
        priority = pid;
        pid = 0;
    }
    validateInt32(pid, 'pid');
    validateInt32(priority, 'priority', -20, 19);
    return osSetPriority(pid, priority);
}

const os = {
    arch,
    availableParallelism,
    cpus,
    endianness,
    freemem,
    getPriority,
    homedir,
    hostname,
    loadavg,
    machine,
    networkInterfaces,
    platform,
    release,
    setPriority,
    tmpdir,
    totalmem,
    type,
    uptime,
    userInfo,
    version,
    constants,
    EOL,
    devNull,
};

const primitives = [
    arch,
    availableParallelism,
    endianness,
    freemem,
    homedir,
    hostname,
    machine,
    platform,
    release,
    tmpdir,
    totalmem,
    type,
    uptime,
    version,
];

for (let i = 0; i < primitives.length; i++) {
    const fn = primitives[i];
    ObjectDefineProperty(fn, SymbolToPrimitive, {
        value: () => fn(),
        writable: true,
        enumerable: true,
        configurable: true,
    });
}

ObjectDefineProperty(os, 'constants', {
    value: constants,
    enumerable: true,
    configurable: false,
    writable: false,
});

ObjectDefineProperty(os, 'EOL', {
    value: EOL,
    enumerable: true,
    configurable: true,
    writable: false,
});

ObjectDefineProperty(os, 'devNull', {
    value: devNull,
    enumerable: true,
    configurable: true,
    writable: false,
});

export default os;

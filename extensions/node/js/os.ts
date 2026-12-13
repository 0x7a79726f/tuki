import {
    osAvailableParallelism,
    osConstants,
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
import { isErrorContext, systemError, validateInt32 } from 'tuki:node/errors';
import { bufferFrom, bufferToString } from 'tuki:node/buffer';

const {
    ArrayPrototypePush,
    ObjectCreate,
    ObjectDefineProperty,
    ObjectFreeze,
    ObjectPrototypeHasOwnProperty,
    ObjectSetPrototypeOf,
    ReflectApply,
    StringPrototypeSlice,
    SymbolToPrimitive,
} = primordials;

const windows = processPlatform === 'win32';

export const EOL = windows ? '\r\n' : '\n';
export const devNull = windows ? '\\\\.\\nul' : '/dev/null';
// Like Node, the constant groups have null prototypes and only the signals are frozen.
export const constants = ObjectSetPrototypeOf(osConstants(), null);

ObjectSetPrototypeOf(constants.dlopen, null);
ObjectSetPrototypeOf(constants.errno, null);
ObjectSetPrototypeOf(constants.signals, null);
ObjectSetPrototypeOf(constants.priority, null);
ObjectFreeze(constants.signals);

// Native operations throw libuv error contexts, which Node reports as SystemErrors.
function checked<T>(operation: () => T): T {
    try {
        return operation();
    } catch (error) {
        throw isErrorContext(error) ? systemError('ERR_SYSTEM_ERROR', error) : error;
    }
}

export function arch() {
    return processArch;
}

export function platform() {
    return processPlatform;
}

export function endianness() {
    return osEndianness();
}

export function availableParallelism() {
    return osAvailableParallelism();
}

export function freemem() {
    return osFreeMemory();
}

export function totalmem() {
    return osTotalMemory();
}

export function loadavg() {
    return osLoadavg();
}

export function hostname() {
    return checked(osHostname);
}

export function uptime() {
    return checked(osUptime);
}

let information: [string, string, string, string];

function info() {
    return (information ??= checked(osInformation));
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

// Like Node, every call returns a fresh snapshot of ordinary data properties. The
// native operation returns flat values to avoid creating objects at the boundary.
export function cpus() {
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

// Like libuv's uv_os_homedir(), a set variable wins even when it is empty.
export function homedir() {
    const variable = windows ? env.USERPROFILE : env.HOME;

    return variable !== undefined ? variable : checked(osUserInfo).homedir;
}

export function tmpdir() {
    if (windows) {
        const directory = env.TEMP || env.TMP || (env.SystemRoot || env.windir) + '\\temp';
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
    const user = checked(osUserInfo);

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
    const data = checked(osNetworkInterfaces);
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

export function getPriority(pid?: number) {
    if (pid === undefined) {
        pid = 0;
    } else {
        validateInt32(pid, 'pid');
    }

    return checked(() => osGetPriority(pid));
}

export function setPriority(pid: number, priority?: number) {
    if (priority === undefined) {
        priority = pid;
        pid = 0;
    }

    validateInt32(pid, 'pid');
    validateInt32(priority, 'priority', -20, 19);
    checked(() => osSetPriority(pid, priority));
}

// Node's export order.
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
    networkInterfaces,
    platform,
    release,
    setPriority,
    tmpdir,
    totalmem,
    type,
    userInfo,
    uptime,
    version,
    machine,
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

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { constants, createReadStream } from 'node:fs';
import { access, stat } from 'node:fs/promises';
import { createHash } from 'node:crypto';

export const root = fileURLToPath(new URL('../../', import.meta.url));
export const pinnedNode = 'v24.22.1';

export async function executableSha256(filename) {
    let resolved = filename;
    if (!filename.includes('/') && !filename.includes('\\')) {
        const extensions =
            process.platform === 'win32' && !path.extname(filename)
                ? (process.env.PATHEXT ?? '.EXE;.COM;.CMD;.BAT').split(';')
                : [''];
        resolved = undefined;
        for (const directory of (process.env.PATH ?? '').split(path.delimiter)) {
            for (const extension of extensions) {
                const candidate = path.resolve(directory, filename + extension);
                try {
                    await access(candidate, constants.X_OK);
                    if (!(await stat(candidate)).isFile()) continue;
                    resolved = candidate;
                    break;
                } catch (error) {
                    if (!['ENOENT', 'ENOTDIR', 'EACCES'].includes(error.code)) throw error;
                }
            }
            if (resolved) break;
        }
        if (!resolved) throw new Error(`Cannot locate executable for report hashing: ${filename}`);
    }
    const hash = createHash('sha256');
    for await (const chunk of createReadStream(resolved)) hash.update(chunk);
    return hash.digest('hex');
}

export async function runtimeAdapter(options) {
    const name = options.adapter ?? (options.runtime === 'node' ? 'node' : 'tuki');
    if (!['tuki', 'node', 'generic'].includes(name)) throw new Error(`Unknown adapter: ${name}`);
    if (name === 'node')
        return {
            name,
            executable:
                options.runtime && options.runtime !== 'node'
                    ? executablePath(options.runtime)
                    : process.execPath,
            arguments: options.runtimeArguments,
        };
    const profile = options.release ? 'release' : 'debug';
    // Separate target directories prevent a feature build from overwriting another binary.
    const target = options.javascriptOnly ? 'target/conformance-javascript' : 'target/conformance';

    const executable = options.runtime
        ? executablePath(options.runtime)
        : path.join(root, target, profile, process.platform === 'win32' ? 'tuki.exe' : 'tuki');
    if (!options.runtime) {
        if (name === 'generic') throw new Error('--adapter generic requires --runtime');

        const arguments_ = ['build', '-p', 'tuki-cli', '--target-dir', target];
        if (options.release) arguments_.push('--release');
        if (options.javascriptOnly) arguments_.push('--no-default-features');
        console.error(
            `Building Tuki (${profile}, ${options.javascriptOnly ? 'JavaScript only' : 'TypeScript enabled'})`,
        );
        await build(arguments_);
    }

    return { name, executable, arguments: options.runtimeArguments };
}

function executablePath(value) {
    // Bare names use PATH. Relative filesystem paths are rooted at the caller's cwd.
    return value.includes('/') || value.includes('\\') ? path.resolve(value) : value;
}

function build(arguments_) {
    return new Promise((resolve, reject) => {
        const child = spawn('cargo', arguments_, { cwd: root, stdio: 'inherit', shell: false });
        child.on('error', reject);
        child.on('close', (code) =>
            code === 0 ? resolve() : reject(new Error(`cargo build exited ${code}`)),
        );
    });
}

import { nativePath as path } from 'tuki:node/path-impl';

export const {
    resolve,
    normalize,
    isAbsolute,
    join,
    relative,
    toNamespacedPath,
    dirname,
    basename,
    extname,
    format,
    parse,
    matchesGlob,
    sep,
    delimiter,
    _makeLong,
    posix,
    win32,
} = path;

export default path;

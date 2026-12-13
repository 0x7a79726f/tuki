import { URL, URLSearchParams, URLPattern } from 'tuki:url/private';
import {
    domainToASCII,
    domainToUnicode,
    fileURLToPath,
    fileURLToPathBuffer,
    pathToFileURL,
    urlToHttpOptions,
} from 'tuki:node-url/helpers';
import { Url, parse, resolve, resolveObject, format } from 'tuki:node-url/legacy';

export {
    URL,
    URLSearchParams,
    URLPattern,
    domainToASCII,
    domainToUnicode,
    fileURLToPath,
    fileURLToPathBuffer,
    pathToFileURL,
    urlToHttpOptions,
    Url,
    parse,
    resolve,
    resolveObject,
    format,
};

export default {
    Url,
    parse,
    resolve,
    resolveObject,
    format,
    URL,
    URLPattern,
    URLSearchParams,
    domainToASCII,
    domainToUnicode,
    pathToFileURL,
    fileURLToPath,
    fileURLToPathBuffer,
    urlToHttpOptions,
};

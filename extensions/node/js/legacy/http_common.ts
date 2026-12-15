// The parts of Node's internal HTTP helpers that do not depend on its llhttp parser.
import { primordials } from 'tuki:core/primordials';
import { METHODS } from 'tuki:node-http/core';

const { RegExpPrototypeExec } = primordials;

const tokenPattern = /^[\^_`a-zA-Z\-0-9!#$%&'*+.|~]+$/;
const invalidHeaderCharPattern = /[^\t\x20-\x7e\x80-\xff]/;

export const CRLF = '\r\n';
export const chunkExpression = /(?:^|\W)chunked(?:$|\W)/i;
export const continueExpression = /(?:^|\W)100-continue(?:$|\W)/i;
export const methods = METHODS;

export function _checkIsHttpToken(value: string): boolean {
    return RegExpPrototypeExec(tokenPattern, value) !== null;
}

export function _checkInvalidHeaderChar(value: string): boolean {
    return RegExpPrototypeExec(invalidHeaderCharPattern, value) !== null;
}

export default {
    _checkInvalidHeaderChar,
    _checkIsHttpToken,
    chunkExpression,
    continueExpression,
    CRLF,
    methods,
};

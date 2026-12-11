// Capture these before callbacks can replace globals or prototype methods.
export const apply = Reflect.apply;
export const ownKeys = Reflect.ownKeys;
export const descriptor = Object.getOwnPropertyDescriptor;
export const prototype = Object.getPrototypeOf;
export const objectIs = Object.is;
export const arrayIsArray = Array.isArray;
export const create = Object.create;
export const ErrorConstructor = Error;
export const StringConstructor = String;
export const PromiseConstructor = Promise;
export const stringify = JSON.stringify;
export const log = console.log.bind(console);
export const arrayBufferLength = descriptor(ArrayBuffer.prototype, 'byteLength').get;
export const dataViewLength = descriptor(DataView.prototype, 'byteLength').get;
export const dataViewOffset = descriptor(DataView.prototype, 'byteOffset').get;
export const dataViewBuffer = descriptor(DataView.prototype, 'buffer').get;
export const dataViewByte = DataView.prototype.getUint8;
export const DataViewConstructor = DataView;
export const isView = ArrayBuffer.isView;

const typedArray = prototype(Uint8Array.prototype);
export const typedArrayLength = descriptor(typedArray, 'byteLength').get;
export const typedArrayOffset = descriptor(typedArray, 'byteOffset').get;
export const typedArrayBuffer = descriptor(typedArray, 'buffer').get;
export const dateTime = Date.prototype.getTime;
export const regexpSource = descriptor(RegExp.prototype, 'source').get;
export const regexpFlags = descriptor(RegExp.prototype, 'flags').get;
export const arrayBufferPrototype = ArrayBuffer.prototype;
export const dataViewPrototype = DataView.prototype;
export const datePrototype = Date.prototype;
export const regexpPrototype = RegExp.prototype;
export const sharedBufferLength =
    typeof SharedArrayBuffer === 'function'
        ? descriptor(SharedArrayBuffer.prototype, 'byteLength').get
        : undefined;
export const sharedBufferPrototype =
    typeof SharedArrayBuffer === 'function' ? SharedArrayBuffer.prototype : undefined;

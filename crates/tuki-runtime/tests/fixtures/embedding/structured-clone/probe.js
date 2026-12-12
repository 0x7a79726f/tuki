// Exposes an operation that serializes a value once and deserializes the record twice, as
// a message channel that reuses the core serialization might.
import { cloneTwice } from 'tuki:structured-clone-probe/ops';

globalThis.cloneTwice = cloneTwice;

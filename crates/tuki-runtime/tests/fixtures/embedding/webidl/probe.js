// Exposes the private Web IDL modules to the Rust conformance tests. Only the test
// extension that the webidl descriptor grants access to can import them.
import * as conversions from 'tuki:webidl/conversions';
import * as interfaces from 'tuki:webidl/interfaces';

globalThis.webidl = { conversions, interfaces };

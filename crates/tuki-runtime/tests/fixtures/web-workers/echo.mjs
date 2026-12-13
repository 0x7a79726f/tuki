if (self !== globalThis) throw new Error('self identity');
self.onmessage = function (event) {
    if (event.target !== self || this !== self || !(event instanceof MessageEvent))
        throw new Error('worker global event target');
    self.postMessage(event.data * 2);
    self.close();
};

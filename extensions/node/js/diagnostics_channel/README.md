# node:diagnostics_channel

JS-only no-op stub. Named channels are cached. Publishing, subscriptions and store binding do nothing; hasSubscribers is always false and unsubscribe/unbindStore return false. No subscribers or stores are retained. runStores and traceSync, tracePromise and traceCallback call the original function without instrumentation, preserving arguments, receiver, return values and exceptions.

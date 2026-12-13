# node:diagnostics_channel

Supports named string and symbol channels, synchronous subscriptions, bound AsyncLocalStorage stores, and tracing channels for synchronous, promise and callback operations. The channel registry is runtime-local. Inactive channels are held weakly; subscribers and bound stores keep active channels alive. Subscriber failures are reported through the next-tick uncaught exception path.

Built-in HTTP, networking and other runtime operations do not automatically publish Node's diagnostic events yet.

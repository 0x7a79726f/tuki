# node:cluster

Process clustering uses the existing child_process fork and JSON IPC transport.
Primary and worker identity, Worker, setupPrimary/setupMaster, fork, workers,
message/online/fork/disconnect/exit events, Worker.send/kill/disconnect and
cluster.disconnect are supported. Cluster workers are initialized before user code,
even if the entrypoint does not import cluster.

Shared listener handles, round-robin connection dispatch, UDP clustering,
listening events for shared listeners, inspector port allocation and advanced
IPC serialization are not implemented. SCHED_NONE and SCHED_RR are exposed
for configuration but do not yet control socket distribution. TCP/HTTP servers
in workers must opt into independent sockets with exclusive: true and distinct
ports (or port 0); graceful cluster disconnect drains those servers before
closing IPC. This is not yet a drop-in replacement for Node's clustered HTTP servers.

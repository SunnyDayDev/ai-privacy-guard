# Architecture and decisions

The domain has two different questions. Is an operation safe to proceed?
Was sensitive content already visible? A Finding is an observation with a
category and a half-open UTF-8 byte range. Policy turns findings into a
Decision. An Exposure links an observation to a BB event sequence. Preventing
one send cannot retroactively clean an exposure.

We use these domain boundaries directly in Rust modules. Introduce a port
when there is a second implementation or an external trust boundary. Keep
domain code independent of CLI argument parsing, JSON framing and BB.
Prefer small functions, explicit error paths, immutable data and composition.

| Boundary | Responsibility |
| --- | --- |
| Rust CLI | Built-in rules, decisions, process limits and host-specific adapters |
| Local worker | Optional CPU inference, v1 batches and masking for consumers such as mail |
| BB | Dispatch checks, local project setup, review and navigation |
| User | Decide whether to proceed with a specific ambiguous staged change |

The BB adapter invokes the same executable as the agent hooks. Installation
never depends on BB being present. A user-level configuration can require
additional detectors. A repository cannot set an executable in that file.
Protect the local account and review hook files when trusting a checkout.
A process with the user's filesystem rights can change local policies.
Offline detection is best effort. It cannot revoke credentials, see an
entire hosted context or guarantee that another tool did not store input.

The optional daemon is a transport adapter. Rust owns CLI lifecycle and
worker selection. The trusted Python client owns one long-lived
`docker exec` stream to a pinned container ID. Each batch still uses the
existing in-container Unix socket. The adapter checks the local Docker
endpoint, network mode and log driver on each connection. This trades
per-request inspection for revalidation on reconnect. A change to a live
container's environment may go unnoticed until then.

Clients use a user-owned socket in `~/.config/ai-privacy-guard/run` with
no group or other access. A file lock serializes startup. Control requests
stay available during inference. Only one batch is in flight on the stream,
and results undergo v1 validation before delivery. No payload cache is
maintained. Requests can exist in process memory while queued or executing.
Processes under the same account are inside the trust boundary.

Use short decision records here for irreversible design choices. Use OpenSpec
for externally observable changes and exercise failure cases in tests.

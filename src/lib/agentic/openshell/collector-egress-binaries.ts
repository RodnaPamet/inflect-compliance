/**
 * The executables permitted to open the collector's cloud connections — #6157.
 *
 * FILLED 2026-12-08 from a measurement, which is what #5331 item 1.1 asked for. It lives in a leaf
 * module that imports nothing, for the reason `HOSTED_MANAGED_AGENTS_ACTIVE`
 * does: a test can reach a filled list through a `jest.mock` getter on this one
 * file, which is how the rule shape is proved against the vendored proto
 * WITHOUT shipping a binary path nobody measured.
 *
 * ═══ WHY THIS ONE PATH, AND NOT powerpipe ═══
 *
 * Measured on a prototype of the collector image by polling `/proc/net/tcp` for
 * an outbound :443 socket and walking `/proc/[0-9]*&#47;fd/*` to the process
 * holding it:
 *
 *     MATCH state=02 pid=172 exe=/usr/lib/postgresql/15/bin/postgres
 *           cmd=postgres: postgres postgres [local] SELECT
 *
 * `state=02` is SYN_SENT — the socket caught as it was dialled. Three things
 * agree: the steampipe FDW's shared library is mapped into exactly the postgres
 * BACKENDS that ran the SELECT and into nothing else; the image contains no
 * plugin process and no plugin binary; and the remote addresses were AWS space.
 *
 * So `powerpipe` is NOT the dialer — it is a query runner talking to a local
 * database over a unix socket. A `binaries` list naming it would authorise
 * nothing, which is the trap this measurement existed to avoid (#6151: a rule
 * with endpoints and no MATCHING binary refuses every connection).
 *
 * ═══ THE PATH IS THE IMAGE'S, AND THE IMAGE IS PINNED ═══
 *
 * `/usr/lib/postgresql/15/bin/postgres` is where `postgres:15` puts it, and
 * `deploy/collector/Dockerfile` pins that base by digest. The two move
 * together: a base major bump changes this path, and
 * `tests/guards/collector-image.test.ts` holds the Dockerfile to major 15
 * precisely because the FDW ships only for pg14 and pg15.
 *
 * @module lib/agentic/openshell/collector-egress-binaries
 */
export const COLLECTOR_EGRESS_BINARIES: readonly string[] = ['/usr/lib/postgresql/15/bin/postgres'];

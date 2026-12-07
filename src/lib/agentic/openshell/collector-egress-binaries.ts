/**
 * The executables permitted to open the collector's cloud connections — #6157.
 *
 * EMPTY, and that is the remaining half of the defect. It lives in a leaf
 * module that imports nothing, for the reason `HOSTED_MANAGED_AGENTS_ACTIVE`
 * does: a test can reach a filled list through a `jest.mock` getter on this one
 * file, which is how the rule shape is proved against the vendored proto
 * WITHOUT shipping a binary path nobody measured.
 *
 * ═══ AN EMPTY LIST IS WHY NO RULE IS SENT ═══
 *
 * Measured against the live 0.1.10 gateway (#6151): a `NetworkPolicyRule`
 * carrying `endpoints` and NO `binaries` authorises nothing at all — every
 * connection is refused, the listed endpoints included. The allowing case
 * prints the binary that matched:
 *
 *     NET:OPEN [INFO] ALLOWED /bin/wget(0) -> example.com:443 [policy:example_read engine:opa]
 *
 * So this is not a tightening of a working policy; it is the term that makes
 * the policy permit anything.
 *
 * ═══ WHY IT IS NOT FILLED HERE ═══
 *
 * Filling it is #5331 item 1.1, and it is a MEASUREMENT rather than a
 * declaration. Powerpipe runs the benchmark, but a Steampipe plugin is a
 * separate process, so which executable actually dials the cloud API is a fact
 * about the collector image — and that image does not exist on the gateway VM
 * yet. Naming a path here on the strength of that argument would be the same
 * reasoning-by-inference that already dismissed the `binaries` hypothesis once,
 * in the other direction, and the cost of being wrong is a policy that reads as
 * enforced and refuses every call.
 *
 * While it is empty, `toGatewayPolicy` sends NO `network_policies`, which
 * leaves egress exactly where it is today — default-deny, every collection
 * refused — rather than putting 135 endpoints on the wire under a rule that
 * permits nothing.
 *
 * @module lib/agentic/openshell/collector-egress-binaries
 */
export const COLLECTOR_EGRESS_BINARIES: readonly string[] = [];

/**
 * INBOUND A2A — a pinned peer's task becomes the input of ONE run of ONE
 * registered agent (#3679, step 4b; `docs/a2a-mapping.md`, "Inbound").
 *
 * The endpoint's whole authorization lives here, because no session or role
 * stands behind the caller: it is another organisation's agent. The route
 * caps the body and calls `handleInboundA2a`; nothing else.
 *
 * ## The order is the design
 *
 * Cheapest and least revealing first, and NOTHING the peer wrote is parsed
 * until the peer is identified, its signature over the exact bytes verified,
 * and its card admitted (mapping rule 1, "admission before parsing"):
 *
 *    1. The tenant in the URL exists. If not, there is nobody to attribute a
 *       refusal to: it is logged, never audited.
 *    2. The peer is registered in that tenant. The per-peer route names it in
 *       the path; the per-tenant route (#3742) learns it from the credential's
 *       hash, and only that — whether the credential is live is still step 4's
 *       question, asked the same way for both routes.
 *    3. No kill is in force on the peer — read uncached, every message.
 *    4. The bearer is the peer's live `iflp_` credential (constant time).
 *    5. The deployment has a public https origin (`NO_PUBLIC_ORIGIN`), because
 *       the tenant's identity is built on it. The receipt header is the peer's:
 *       Ed25519 by its REGISTERED key over a statement naming this tenant's card
 *       URL as recipient, the body's exact digest, a TASK, inside the clock
 *       window. Then the tenant has its own
 *       signing key (`NO_SIGNING_KEY` otherwise), since nothing could be
 *       answered unsigned — asked after the peer proved itself, so the refusal
 *       tells nobody else whether the tenant has a key.
 *    6. The peer is admitted against a card copy at most fifteen minutes old:
 *       ACTIVE, owner still a member, scored, pinned, card unchanged (R18).
 *    7. The peer's own quota, `PeerAgent.inboundMessagesPerHour` (R13, I1 D).
 *    8. The message is RECORDED — the insert refuses a message id seen before
 *       from this peer (replay).
 *    9. The tenant has set both run caps (R13, owner decision).
 *   10. Only now is the body parsed, against a closed method set; file parts
 *       and push-notification URLs are refused (R10).
 *   11. `message/send`: the workflow is on the credential's allowlist (R6); the
 *       receiving agent is ACTIVE, scored, not killed and its breaker not open;
 *       the principal — the peer's accountable owner — still resolves. The task
 *       text enters the run input inside a third-party provenance envelope, and
 *       `startWorkflowRun` scans the whole input before the run row exists
 *       (`assertNoReviewRequired`): a flag or a block refuses, with no run.
 *       `tasks/get`: only a run THIS peer started.
 *       `message/stream` and `tasks/resubscribe` (#6123) are `message/send` and
 *       `tasks/get` answered as a stream (`a2a/stream.ts`): only what
 *       `tasks/get` would say, each time the run's status moves, every event
 *       through the egress guard. A peer's events each carry their own signed
 *       RESULT receipt in the SSE `id:` field, kept as every answer's is; a
 *       host consumer's carry none. A stream slot is reserved BEFORE a run
 *       starts, so a refused stream starts nothing, and the caller is
 *       re-admitted before every event.
 *   12. The answer passes `guardEgress`; a flag or a block withholds its artefact. It
 *       reports proposals by status and says plainly none is committed by the
 *       report. It is signed, kept, and returned with its receipt.
 *
 * ## Every refusal: generic to the peer, specific in the audit row
 *
 * The peer is told "refused" and nothing else (pinning rule 7, I5 I) — the same
 * body for every reason, so a refusal is no oracle for a credential, a key, a
 * card change or a tenant's configuration. The reason goes to a hash-chained
 * `AUTHZ_DENIED` row for every refusal attributable to a tenant (steps 2 on),
 * and to the `agentic.a2a.message` metric.
 *
 * ## No second authority model
 *
 * Nothing here grants. The run is the receiving agent's, under the peer's
 * owner, through `startWorkflowRun` → `resolveMcpInvocation` →
 * `authorizeToolCall` on every step, with the agent's own deny-by-default tool
 * allowlist: a peer reaches no tool the agent was not granted, because the peer
 * can name a workflow and nothing else. The run carries `a2aInbound`, which
 * only narrows (R17, R14).
 */
import { sideDoorTenantWhere } from '@/lib/edition/edition';
import { randomUUID } from 'node:crypto';

import { Prisma, WorkflowRunStatus } from '@prisma/client';

import type { RequestContext } from '../types';
import { runInGlobalContext } from '@/lib/db/rls-middleware';
import { runInTenantContext } from '@/lib/db-context';
import {
    tryAdmitHostConsumer,
    type AdmittedHostConsumer,
} from '@/app-layer/usecases/a2a-host-consumer-admission';
import type { HostConsumerTokenClaims } from '@/lib/agentic/a2a/host-consumer';
import { appendAuditEntryOrQueue } from '@/lib/audit';
import { logger } from '@/lib/observability/logger';
import { recordA2aMessage as recordA2aMetric } from '@/lib/observability/integration-metrics';
import { resolveTenantContext } from '@/lib/tenant-context';
import { resolveKillState } from '@/lib/agentic/kill-switch';
import { readBreakerLatch } from '@/lib/agentic/circuit-breaker-store';
import { getWorkflowDefinition } from '@/lib/agentic/workflow-registry';
import { mayCarryInstruction, resolveContentProvenance } from '@/lib/agentic/content-provenance';
import { peerBearerFrom } from '@/lib/agentic/a2a/credential';
import {
    A2A_SSE_HEADERS,
    a2aStreamResponseBody,
    reserveA2aStream,
    type A2aStreamEvent,
    type A2aStreamSlot,
} from '@/lib/agentic/a2a/stream';
import {
    A2A_RECEIPT_HEADER,
    a2aBodyDigest,
    encodeA2aReceiptHeader,
    receiptSigningFor,
    signA2aReceipt,
    verifyA2aReceiptHeader,
    type SignedA2aReceipt,
} from '@/lib/agentic/a2a/receipt';
import {
    A2A_TASK_LIST_WINDOW_MS,
    a2aRefusal,
    a2aResult,
    encodeTaskListCursor,
    parseA2aInboundRequest,
    taskStateForRunStatus,
} from '@/lib/agentic/a2a/protocol';
import type { A2aInboundRequest as ParsedA2aRequest } from '@/lib/agentic/a2a/protocol';
import { buildInflectExtendedPeerCard, inflectA2aIdentity } from '@/lib/agentic/a2a/own-card';
import { inflectA2aOrigin } from '@/lib/agentic/a2a/origin';
import type { RecentCardOptions } from '@/lib/agentic/a2a/card-cache';
import { PEER_ID_SHAPE } from '@/app-layer/integrations/providers/a2a-peer-provider';
import { guardEgress } from '@/app-layer/ai/guard';

import { buildSystemContext } from '../context-system';
import { admitPeerMessage } from './peer-agents';
import { resolvePeerKill } from './a2a-peer-kill';
import { findPeerIdByInboundToken, matchPeerInboundCredential } from './a2a-peer-credentials';
import { A2aReplayError, countInboundTasksSince, recordA2aMessage } from './a2a-messages';
import {
    lastRetiredTenantA2aKey,
    resolveTenantA2aSigningKey,
    type TenantA2aSigningKeyInForce,
} from './a2a-signing-key';
import { agentHoldsExternalToolGrant } from './a2a-host-consumer-policy';
import { A2A_WITHHELD_ANSWER_TEXT, hostConsumerAnswerText, settledRunAnswerText } from './a2a-run-answer';
import { deleteA2aPushConfig, listA2aPushConfigs, setA2aPushSubscription } from './a2a-push';
import { awaitRunSettled, runStateOf } from './a2a-synchronous-wait';
import {
    V1_METHOD_ALIASES,
    resolveA2aVersion,
    resolveV1Method,
    v1TaskState,
    type A2aProtocolVersion,
} from '@/lib/agentic/a2a/version';
import { v1SendMessageResponse, v1StreamResponse, v1WireTask } from '@/lib/agentic/a2a/v1-wire';

/**
 * The default per-peer quota: inbound messages one peer may send one tenant per
 * rolling hour (R13). Each peer carries its own, `PeerAgent.inboundMessagesPerHour`
 * (owner decision 2026-10-19), which defaults to this and is held to 1..1000.
 */
export const A2A_INBOUND_MESSAGES_PER_PEER_PER_HOUR = 60;

/** The content-provenance source an inbound task's text is labelled with. */
export const A2A_PEER_TASK_SOURCE = 'a2a.peer-task';

export type A2aInboundRefusalReason =
    | 'NO_SIGNING_KEY'
    | 'NO_PUBLIC_ORIGIN'
    | 'UNKNOWN_TENANT'
    | 'UNKNOWN_PEER'
    | 'PEER_KILLED'
    | 'BAD_CREDENTIAL'
    | 'QUOTA'
    | 'REPLAY'
    | 'TENANT_CAPS_UNSET'
    | 'METHOD_MISMATCH'
    | 'WORKFLOW_NOT_ALLOWED'
    | 'AGENT_NOT_ACTIVE'
    | 'AGENT_KILLED'
    | 'AGENT_BREAKER_LATCHED'
    | 'OWNER_UNRESOLVED'
    | 'GUARD_REFUSED'
    | 'RUN_REFUSED'
    | 'TASK_NOT_FOUND'
    /** #3864 — the host consumer's receiving agent holds an external tool grant. */
    | 'RECEIVING_AGENT_HOLDS_EXTERNAL_TOOL'
    /** #6123 — the caller already holds the most open streams a process allows. */
    | 'STREAM_LIMIT'
    /** #6123 — a push configuration whose URL is not the one saved for this peer. */
    | 'PUSH_URL_NOT_ON_FILE'
    /** #6123 — a push configuration from a caller that gets no push (a host consumer). */
    | 'PUSH_NOTIFICATION_REFUSED'
    /** #6124 — a credential other than a host consumer's at the REST or gRPC binding. */
    | 'BINDING_ADMITS_HOST_CONSUMERS_ONLY'
    | string;

export interface InboundA2aRequest {
    readonly tenantSlug: string;
    /**
     * The per-peer route names the peer; the per-tenant route (#3742) leaves it
     * out, and the peer is found from its credential.
     */
    readonly peerId?: string;
    readonly authorization: string | null;
    readonly receiptHeader: string | null;
    /**
     * The `A2A-Version` header, or `null` when absent (#3866).
     *
     * ABSENT MEANS 0.3, which the spec states rather than us choosing it
     * (`specification.md:712` at v1.0.1), and which is what leaves every caller
     * that predates this unaffected. Only the HOST path reads it: a peer's
     * response bytes are covered by a receipt it verifies, so re-spelling them
     * for a peer would change a signed contract to serve nobody.
     */
    readonly protocolVersion?: string | null;
    /** The exact bytes received, already capped by the route. */
    readonly body: string;
    readonly requestId: string;
    /** Test seam for the card fetch. No file under src/ passes one. */
    readonly card?: RecentCardOptions;
    readonly now?: Date;
    /** The request's abort signal: a stream ends when the caller goes (#6123). */
    readonly signal?: AbortSignal;
    /**
     * Which door the request came through (#6124). Absent is JSON-RPC.
     * `HTTP+JSON` is the REST binding and `GRPC` the gRPC listener's; each
     * admits a host consumer and nothing else (owner decisions 2026-12-06) and
     * speaks v1.0 only: a peer's receipt covers a JSON-RPC body, which neither
     * carries.
     */
    readonly binding?: 'JSONRPC' | 'HTTP+JSON' | 'GRPC';
}

export interface InboundA2aResponse {
    readonly status: number;
    readonly body: string;
    readonly headers: Record<string, string>;
    /** For the caller's logs and the tests. Never sent to the peer. */
    readonly outcome: 'ANSWERED' | 'STREAMING' | A2aInboundRefusalReason;
    readonly runId?: string;
    /**
     * A stream's body (#6123). When set, it IS the response body and `body` is
     * empty; the route sends it as `text/event-stream`.
     */
    readonly stream?: ReadableStream<Uint8Array>;
}

const JSON_HEADERS = { 'content-type': 'application/json' } as const;

function refusal(reason: A2aInboundRefusalReason, rpcId: string | number | null = null, status = 403): InboundA2aResponse {
    recordA2aMetric({ direction: 'INBOUND', outcome: reason });
    return {
        status,
        body: a2aRefusal(rpcId),
        headers: status === 429 ? { ...JSON_HEADERS, 'retry-after': '3600' } : { ...JSON_HEADERS },
        outcome: reason,
    };
}

/**
 * The AUTHZ_DENIED row `requirePermission` would have written. Best-effort: the
 * refusal already happened. `peerId` is null only at the per-tenant endpoint,
 * for a bearer no credential of the tenant hashes to; the row is then the
 * tenant's.
 */
async function auditRefusal(tenantId: string, peerId: string | null, reason: string, requestId: string): Promise<void> {
    try {
        await appendAuditEntryOrQueue({
            tenantId,
            userId: null,
            actorType: 'SYSTEM',
            entity: peerId ? 'PeerAgent' : 'Tenant',
            entityId: peerId ?? tenantId,
            action: 'AUTHZ_DENIED',
            requestId,
            detailsJson: { category: 'access', endpoint: 'a2a-inbound', reason, peerId },
        });
    } catch (err) {
        logger.error('a2a inbound could not record a refusal', {
            component: 'a2a-inbound',
            tenantId,
            reason,
            error: err instanceof Error ? err.message : 'non-Error thrown',
        });
    }
}

export async function handleInboundA2a(req: InboundA2aRequest): Promise<InboundA2aResponse> {
    const tenant = await runInGlobalContext((db) =>
        db.tenant.findFirst({ where: { slug: req.tenantSlug, deletedAt: null, ...sideDoorTenantWhere('a2a') }, select: { id: true, slug: true } }),
    );
    if (!tenant || (req.peerId !== undefined && !PEER_ID_SHAPE.test(req.peerId))) {
        logger.warn('a2a inbound refused an unattributable caller', { component: 'a2a-inbound', reason: 'UNKNOWN_TENANT' });
        return refusal('UNKNOWN_TENANT', null, 401);
    }
    const sys = buildSystemContext({
        tenantId: tenant.id,
        tenantSlug: tenant.slug,
        job: 'a2a-inbound',
        requestId: req.requestId,
    });
    // ── HOST CONSUMER, BEFORE THE PEER PATH ─────────────────────────────────
    //
    // A host-consumer token is recognised here and NEVER falls through to the
    // peer path, so no peer check can be reached by a host-consumer credential
    // and no host-consumer check can weaken a peer. A bearer that is not one of
    // our tokens answers NOT_A_HOST_TOKEN and the peer path below sees it
    // unchanged — including when this deployment holds no token secret, which
    // is what `looksLikeAToken` is there for.
    const hostAdmission = await tryAdmitHostConsumer(sys, {
        authorization: req.authorization,
        now: req.now,
    });
    if (hostAdmission.kind === 'REFUSED') {
        await auditRefusal(tenant.id, null, hostAdmission.reason, req.requestId);
        return refusal(hostAdmission.reason, null, hostAdmission.httpStatus);
    }
    if (hostAdmission.kind === 'ADMITTED') {
        return startHostConsumerRequest(sys, tenant, req, hostAdmission.consumer, hostAdmission.claims);
    }
    // The REST and gRPC bindings are a host consumer's doors only (#6124): a
    // peer's credential is refused here, before the peer path reads anything.
    if (req.binding === 'HTTP+JSON' || req.binding === 'GRPC') {
        await auditRefusal(tenant.id, null, 'BINDING_ADMITS_HOST_CONSUMERS_ONLY', req.requestId);
        return refusal('BINDING_ADMITS_HOST_CONSUMERS_ONLY', null, 401);
    }

    const token = peerBearerFrom(req.authorization);

    // Which peer. The per-tenant route has only the credential to go on: its
    // hash names the peer it was issued to, revoked or not, so that a revoked
    // credential is refused below as that peer's BAD_CREDENTIAL rather than as
    // a stranger. A bearer no credential hashes to has no peer to blame.
    let peerId: string;
    if (req.peerId !== undefined) {
        peerId = req.peerId;
    } else {
        const found = token ? await findPeerIdByInboundToken(sys, token) : null;
        if (!found) {
            await auditRefusal(tenant.id, null, 'BAD_CREDENTIAL', req.requestId);
            return refusal('BAD_CREDENTIAL', null, 401);
        }
        peerId = found;
    }
    const refuse = async (reason: A2aInboundRefusalReason, rpcId: string | number | null = null, status = 403) => {
        await auditRefusal(tenant.id, peerId, reason, req.requestId);
        return refusal(reason, rpcId, status);
    };

    const peer = await runInTenantContext(sys, (db) =>
        db.peerAgent.findFirst({
            where: { id: peerId, tenantId: tenant.id },
            select: {
                id: true,
                cardUrl: true,
                signingPublicKey: true,
                signingKeyFingerprint: true,
                signingPublicKeyMlDsa: true,
                ownerUserId: true,
                inboundMessagesPerHour: true,
                pushUrl: true,
            },
        }),
    );
    if (!peer) return refuse('UNKNOWN_PEER', null, 401);

    if (await resolvePeerKill(sys, peer.id)) return refuse('PEER_KILLED');

    const credential = token ? await matchPeerInboundCredential(sys, peer.id, token) : null;
    if (!credential) return refuse('BAD_CREDENTIAL', null, 401);

    // The tenant's identity is its card URL, on the deployment's own origin and
    // never on one a request supplied. No origin, no identity to verify against.
    const origin = inflectA2aOrigin();
    if (!origin) return refuse('NO_PUBLIC_ORIGIN', null, 503);
    const inflect = inflectA2aIdentity(origin, tenant.slug);
    // Both halves the peer is registered with: a peer holding an ML-DSA half
    // must send a hybrid receipt (#6090), never an Ed25519-only one.
    const peerKey = { publicKey: peer.signingPublicKey, publicKeyMlDsa: peer.signingPublicKeyMlDsa };
    const verdict = verifyA2aReceiptHeader(req.receiptHeader, peerKey, {
        kind: 'TASK',
        sender: peer.cardUrl,
        recipient: inflect,
        bodyDigest: a2aBodyDigest(req.body),
        now: req.now,
    });
    if (!verdict.ok) return refuse(verdict.reason, null, 401);

    // The tenant's own key, which the answer must be signed with. Asked only
    // now, after the peer has proved who it is, so an unauthenticated caller
    // cannot learn from the refusal whether a tenant has a key.
    const key = await resolveTenantA2aSigningKey(sys);
    if (!key) return refuse('NO_SIGNING_KEY', null, 503);

    const admitted = await admitPeerMessage(sys, peer.id, req.card);
    if (!admitted.admission.admitted) return refuse(admitted.admission.reason);

    const since = new Date((req.now ?? new Date()).getTime() - 60 * 60 * 1000);
    if ((await countInboundTasksSince(sys, peer.id, since)) >= peer.inboundMessagesPerHour) {
        return refuse('QUOTA', null, 429);
    }

    // KEPT before anything acts on it, and the insert is the replay check.
    let taskRow: { id: string };
    try {
        taskRow = await recordA2aMessage(sys, {
            peerId: peer.id,
            direction: 'INBOUND',
            receipt: verdict.receipt,
            signerKeyFingerprint: peer.signingKeyFingerprint,
            signerPublicKey: peer.signingPublicKey,
            signerPublicKeyMlDsa: peer.signingPublicKeyMlDsa,
            body: req.body,
            agentId: credential.receivingAgentId,
        });
    } catch (err) {
        if (err instanceof A2aReplayError) return refuse('REPLAY');
        throw err;
    }

    const settings = await runInTenantContext(sys, (db) =>
        db.tenantSecuritySettings.findUnique({
            where: { tenantId: tenant.id },
            select: { agentMonthlyTokenBudget: true, agentMaxConcurrentRuns: true },
        }),
    );
    // R13, by owner decision (2026-10-17): no inbound A2A for a tenant that has
    // left either cap at "no cap", because a peer could otherwise spend it.
    if (settings?.agentMonthlyTokenBudget == null || settings?.agentMaxConcurrentRuns == null) {
        return refuse('TENANT_CAPS_UNSET');
    }

    const parsed = parseA2aInboundRequest(req.body);
    if (!parsed.ok) return refuse(parsed.reason, parsed.rpcId);
    const request = parsed.request;
    if (verdict.receipt.statement.method !== request.method) return refuse('METHOD_MISMATCH', request.rpcId);

    const answer = async (result: A2aAnswerResult, runId: string | undefined, rpcId: string | number) => {
        const body = await guardedResultBody(sys, result, rpcId);
        return sign(sys, key, peer.id, inflect, peer.cardUrl, verdict.receipt, body, credential.receivingAgentId, runId);
    };

    // ── A stream of this task (#6123) ───────────────────────────────────────
    //
    // Each event is what `tasks/get` would answer, guarded, signed with its
    // own RESULT receipt over its exact bytes and kept like every answer. The
    // peer is re-admitted before every event: a kill or a revoked credential
    // ends the stream with nothing more sent, as `tasks/get` would then be
    // refused.
    const stream = {
        reserve: () => reserveA2aStream(`peer:${peer.id}`),
        open: (slot: A2aStreamSlot, runId: string, contextId: string | null, rpcId: string | number) =>
            streamResponse({
                sys,
                slot,
                runId,
                signal: req.signal,
                stillAdmitted: async () =>
                    !(await resolvePeerKill(sys, peer.id))
                    && token !== null
                    && (await matchPeerInboundCredential(sys, peer.id, token)) !== null,
                emit: async (status): Promise<A2aStreamEvent> => {
                    const data = await guardedResultBody(sys, await taskFor(sys, runId, status, contextId), rpcId);
                    const receipt = await keepResultReceipt(
                        sys,
                        key,
                        peer.id,
                        inflect,
                        peer.cardUrl,
                        verdict.receipt.statement.messageId,
                        data,
                        credential.receivingAgentId,
                        runId,
                    );
                    return { data, id: encodeA2aReceiptHeader(receipt) };
                },
            }),
    };

    // ── The extended card: this peer's own view (#6124) ─────────────────────
    //
    // Owner decision 2026-12-06: the public card plus what concerns THIS peer
    // alone — the workflows its credential admits, its quota and the push URL
    // on file for it. Nothing about another peer or agent. Signed as every
    // answer is; the public card's pin is untouched.
    if (request.method === 'agent/getAuthenticatedExtendedCard') {
        const skills = credential.workflowKeys.flatMap((workflowKey) => {
            const def = getWorkflowDefinition(workflowKey);
            if (!def) return [];
            return [
                def.a2aSkill
                    ? { id: def.key, ...def.a2aSkill }
                    : { id: def.key, name: def.name, description: def.description, tags: [] },
            ];
        });
        const card = buildInflectExtendedPeerCard({
            origin,
            tenantSlug: tenant.slug,
            current: { publicKeyHex: key.publicKeyHex, fingerprint: key.fingerprint, publicKeyMlDsa: key.mlDsa?.publicKeyHex ?? null },
            previous: await lastRetiredTenantA2aKey(sys),
            now: req.now ?? new Date(),
            view: { skills, inboundMessagesPerHour: peer.inboundMessagesPerHour, pushUrl: peer.pushUrl },
        });
        return answer({ ...card }, undefined, request.rpcId);
    }

    // ── Push notifications (#6123, owner decisions 2026-12-06) ─────────────
    //
    // On the peer's own tasks only, and only to the ONE URL a person with the
    // register key saved for this peer: a configuration naming any other URL
    // is refused, so a peer never chooses where Inflect dials. The token is
    // kept (encrypted) and echoed on each push, never in an answer.
    const pushTo = (url: string) => peer.pushUrl !== null && url === peer.pushUrl;
    if (
        request.method === 'tasks/pushNotificationConfig/set'
        || request.method === 'tasks/pushNotificationConfig/get'
        || request.method === 'tasks/pushNotificationConfig/list'
        || request.method === 'tasks/pushNotificationConfig/delete'
    ) {
        const run = await runInTenantContext(sys, (db) =>
            db.workflowRun.findFirst({
                where: { id: request.taskId, tenantId: tenant.id, inboundPeerId: peer.id },
                select: { id: true },
            }),
        );
        if (!run) return refuse('TASK_NOT_FOUND', request.rpcId);
        if (request.method === 'tasks/pushNotificationConfig/set') {
            if (!pushTo(request.pushConfig.url)) return refuse('PUSH_URL_NOT_ON_FILE', request.rpcId);
            const view = await setA2aPushSubscription(sys, {
                peerId: peer.id,
                runId: run.id,
                config: request.pushConfig,
                setByMessageId: verdict.receipt.statement.messageId,
            });
            return answer({ ...view }, run.id, request.rpcId);
        }
        const configs = await listA2aPushConfigs(sys, peer.id, run.id);
        if (request.method === 'tasks/pushNotificationConfig/list') {
            return answer(configs.map((c) => ({ ...c })), run.id, request.rpcId);
        }
        if (request.method === 'tasks/pushNotificationConfig/get') {
            const found = request.configId === null ? configs[0] : configs.find((c) => c.pushNotificationConfig.id === request.configId);
            if (!found) return refuse('TASK_NOT_FOUND', request.rpcId);
            return answer({ ...found }, run.id, request.rpcId);
        }
        if (!(await deleteA2aPushConfig(sys, peer.id, run.id, request.configId))) {
            return refuse('TASK_NOT_FOUND', request.rpcId);
        }
        return answer(null, run.id, request.rpcId);
    }

    // A `message/send` or `message/stream` that asks to be pushed to: checked
    // here, before a run starts, so a wrong URL starts nothing.
    if ((request.method === 'message/send' || request.method === 'message/stream') && request.pushConfig) {
        if (!pushTo(request.pushConfig.url)) return refuse('PUSH_URL_NOT_ON_FILE', request.rpcId);
    }

    // ── tasks/list: the tasks THIS peer started, in the last thirty days ────
    //
    // #6122, owner decisions of 2026-12-05: a pinned peer's own tasks and
    // nobody else's, at most thirty days back, paged, and STATE ONLY — no
    // answer text and no proposals, which stay `tasks/get`'s, one task at a
    // time. The list still passes the egress guard and is signed like every
    // other answer.
    if (request.method === 'tasks/list') {
        return answer(await taskListFor(sys, peer.id, request, req.now ?? new Date()), undefined, request.rpcId);
    }

    // `tasks/get`, or the same task followed as a stream (`tasks/resubscribe`).
    if (request.method === 'tasks/get' || request.method === 'tasks/resubscribe') {
        const run = await runInTenantContext(sys, (db) =>
            db.workflowRun.findFirst({
                where: { id: request.taskId, tenantId: tenant.id, inboundPeerId: peer.id },
                select: { id: true, status: true },
            }),
        );
        if (!run) return refuse('TASK_NOT_FOUND', request.rpcId);
        if (request.method === 'tasks/resubscribe') {
            const slot = stream.reserve();
            if (!slot) return refuse('STREAM_LIMIT', request.rpcId, 429);
            return stream.open(slot, run.id, null, request.rpcId);
        }
        return answer(await taskFor(sys, run.id, run.status, null), run.id, request.rpcId);
    }

    // ── message/send ─────────────────────────────────────────────────────────
    //
    // Shared with the host-consumer path below. Extracted rather than copied so
    // the two principals cannot drift: everything from here on is keyed on what
    // the principal GRANTS, never on which kind it is.
    return startInboundRun({
        sys,
        tenant,
        req,
        request,
        refuse,
        answer,
        stream,
        onStarted: async (runId) => {
            if (request.pushConfig) {
                await setA2aPushSubscription(sys, {
                    peerId: peer.id,
                    runId,
                    config: request.pushConfig,
                    setByMessageId: verdict.receipt.statement.messageId,
                });
            }
        },
        grants: {
            kind: 'PEER',
            id: peer.id,
            ownerUserId: peer.ownerUserId,
            receivingAgentId: credential.receivingAgentId,
            workflowKeys: credential.workflowKeys,
            recordId: taskRow.id,
        },
    });
}

/**
 * An admitted host consumer's request: keep the evidence, then take the same
 * post-admission path a peer takes (#3861).
 *
 * The tenant-cap check is repeated here DELIBERATELY. It lives in the peer
 * prologue, which this branch runs before, and a host consumer must not escape
 * a cap a peer cannot — R13 exists so an inbound caller cannot spend a budget
 * the tenant never set. Repeated rather than hoisted because hoisting it would
 * move a check the peer path has been running in a known position.
 */
async function startHostConsumerRequest(
    sys: RequestContext,
    tenant: { readonly id: string; readonly slug: string },
    req: InboundA2aRequest,
    consumer: AdmittedHostConsumer,
    claims: HostConsumerTokenClaims,
): Promise<InboundA2aResponse> {
    const refuse = async (reason: A2aInboundRefusalReason, rpcId: string | number | null = null, status = 403) => {
        await auditRefusal(tenant.id, null, reason, req.requestId);
        return refusal(reason, rpcId, status);
    };

    // R13, as the peer path applies it: no inbound A2A for a tenant that has
    // left either cap at "no cap".
    const settings = await runInTenantContext(sys, (db) =>
        db.tenantSecuritySettings.findFirst({
            where: { tenantId: tenant.id },
            select: { agentMonthlyTokenBudget: true, agentMaxConcurrentRuns: true },
        }),
    );
    if (settings?.agentMonthlyTokenBudget == null || settings?.agentMaxConcurrentRuns == null) {
        return refuse('TENANT_CAPS_UNSET');
    }

    // ── WHICH PROTOCOL VERSION THIS CALL SPEAKS (#3866) ─────────────────────
    //
    // Host consumers only. An absent header is 0.3, which the spec states
    // (`specification.md:712`) rather than us being lenient — and which is why
    // every caller that predates this change is untouched.
    const negotiated = resolveA2aVersion(req.protocolVersion);
    if (!negotiated.ok) return refuse(negotiated.error, null, 400);
    const version = negotiated.version;
    // The REST paths and the gRPC service are v1.0's (#6124).
    if ((req.binding === 'HTTP+JSON' || req.binding === 'GRPC') && version !== '1.0') return refuse('VersionNotSupportedError', null, 400);

    const parsed =
        version === '1.0'
            ? parseA2aInboundRequest(req.body, V1_METHOD_ALIASES, { tenant: tenant.slug })
            : parseA2aInboundRequest(req.body);
    if (!parsed.ok) {
        // A v1.0 operation this build does not serve is refused with the
        // SPEC'S OWN error rather than a generic method refusal, so a
        // conformant client learns the right thing and can fall back. See
        // `version.ts` for why ListTasks and CancelTask are not implemented.
        if (parsed.reason === 'METHOD_REFUSED' && parsed.method) {
            const v1 = resolveV1Method(parsed.method);
            if (v1.kind === 'REFUSED') return refuse(v1.error, parsed.rpcId, 400);
        }
        return refuse(parsed.reason, parsed.rpcId);
    }
    const request = parsed.request;
    // A pinned peer's alone (#6122, owner decision 2026-12-05). A v1.0 host
    // caller's `ListTasks` was refused above, by `V1_REFUSED_METHODS`; this is
    // the same refusal for the v0.3 spelling, before anything is recorded.
    if (request.method === 'tasks/list') return refuse('UnsupportedOperationError', request.rpcId, 400);
    // The extended card is a pinned peer's own view (#6124); a host consumer has
    // none, and its card says so. The v1.0 `GetExtendedAgentCard` is refused above.
    if (request.method === 'agent/getAuthenticatedExtendedCard') {
        return refuse('UnsupportedOperationError', request.rpcId, 400);
    }
    // A host consumer gets no push (#6123, owner decision 2026-12-06): its card
    // declares `pushNotifications: false`, and the spec's error for using an
    // undeclared capability is this one. The v1.0 spellings were refused above.
    if (
        request.method === 'tasks/pushNotificationConfig/set'
        || request.method === 'tasks/pushNotificationConfig/get'
        || request.method === 'tasks/pushNotificationConfig/list'
        || request.method === 'tasks/pushNotificationConfig/delete'
    ) {
        return refuse('PushNotificationNotSupportedError', request.rpcId, 400);
    }
    if ((request.method === 'message/send' || request.method === 'message/stream') && request.pushConfig) {
        return refuse('PUSH_NOTIFICATION_REFUSED', request.rpcId);
    }

    // A v1.0 caller's answer in v1.0's shapes (#6149), applied after the guard:
    // `GetTask` answers a `Task`, `SendMessage` the oneof `{ task }`, and each
    // streamed event the oneof `StreamResponse`. A v0.3 caller's is unchanged.
    const v1Shape =
        version === '1.0' ? (request.method === 'tasks/get' ? v1WireTask : v1SendMessageResponse) : undefined;
    const v1Event = version === '1.0' ? v1StreamResponse : undefined;

    const answer = async (result: A2aAnswerResult, runId: string | undefined, rpcId: string | number) => {
        // THE PEER PATH'S RULE, not a refusal. A flagged or blocked answer is
        // WITHHELD rather than refused: the host learns the task's state and
        // nothing the guard would not let leave. `reviewRequired` and not
        // `blocked`, because under the default balanced mode a secret in the
        // payload resolves to `flag`, and no person reviews this answer before
        // it crosses into another organisation.
        //
        // My first version read `outcome.ok` — which does not exist on
        // `GuardOutcome` — and refused the whole answer. Wrong twice: the field
        // was invented, and refusing tells a host nothing about its own run
        // where withholding tells it the state. CI's Typecheck caught the
        // field; mirroring the peer path is what fixes the behaviour.
        const body = await guardedResultBody(sys, result, rpcId, v1Shape);
        // NOT signed, unlike the peer's answer: a host consumer has no key and
        // no receipt, which is the whole of R25. There is nothing to sign with
        // on its side and nothing it could verify.
        return { status: 200, body, headers: { ...JSON_HEADERS }, runId, outcome: 'OK' };
    };

    // KEPT BEFORE ANYTHING ACTS ON IT, and the insert is the replay check — the
    // same shape the peer path uses, against the unique
    // (tenant, consumer, jti, digest). A retry of the identical body under the
    // identical token is a replay; a different body under the same token is a
    // second question and is allowed.
    let record: { id: string };
    try {
        record = await runInTenantContext(sys, (db) =>
            db.hostConsumerMessage.create({
                data: {
                    tenantId: tenant.id,
                    hostConsumerId: consumer.id,
                    clientId: consumer.clientId,
                    tokenJti: claims.jti,
                    method: request.method,
                    body: req.body,
                    bodyDigest: a2aBodyDigest(req.body),
                    agentId: consumer.receivingAgentId,
                },
                select: { id: true },
            }),
        );
    } catch (err) {
        // ONLY the unique violation is a replay, as in `recordA2aMessage`. Any
        // other failure — the database, a trigger, the body's encryption — is
        // an outage, and answering it as REPLAY would audit an attack that never
        // happened and lose the real error (#5317).
        if ((err as { code?: unknown } | null)?.code === 'P2002') {
            return refuse('REPLAY', request.rpcId, 409);
        }
        throw err;
    }

    // What a host consumer's `tasks/get` answers about a run, in words once it
    // has settled (#3863). The stream's events are this, too (#6123).
    const hostTask = async (runId: string, status: string, contextId: string | null) => {
        const { settled, parked } = runStateOf(status);
        const text = settled ? await settledRunAnswerText(sys, runId) : null;
        return taskFor(sys, runId, status, contextId, hostConsumerAnswerText({ status, settled, parked }, text, runId), version);
    };

    // ── A stream of this task (#6123) ───────────────────────────────────────
    //
    // No receipt: a host consumer has no key (R25). Re-admitted before every
    // event through the admission itself, token expiry included, without the
    // hourly quota the stream's own request already counted against.
    const stream = {
        reserve: () => reserveA2aStream(`host:${consumer.id}`),
        open: (slot: A2aStreamSlot, runId: string, contextId: string | null, rpcId: string | number) =>
            streamResponse({
                sys,
                slot,
                runId,
                signal: req.signal,
                stillAdmitted: async () => {
                    const again = await tryAdmitHostConsumer(sys, { authorization: req.authorization, skipQuota: true });
                    return again.kind === 'ADMITTED' && again.consumer.id === consumer.id;
                },
                emit: async (status): Promise<A2aStreamEvent> => ({
                    data: await guardedResultBody(sys, await hostTask(runId, status, contextId), rpcId, v1Event),
                }),
            }),
    };

    if (request.method === 'tasks/get' || request.method === 'tasks/resubscribe') {
        const run = await runInTenantContext(sys, (db) =>
            db.workflowRun.findFirst({
                where: { id: request.taskId, tenantId: tenant.id, inboundHostConsumerId: consumer.id },
                select: { id: true, status: true },
            }),
        );
        if (!run) return refuse('TASK_NOT_FOUND', request.rpcId);
        if (request.method === 'tasks/resubscribe') {
            const slot = stream.reserve();
            if (!slot) return refuse('STREAM_LIMIT', request.rpcId, 429);
            return stream.open(slot, run.id, null, request.rpcId);
        }
        // THE FOLLOW-UP TURN, answered the same way as the first (#3863). Joule
        // passes the task id back when a call returned `working`, and it reads
        // its answer from the same place either time — so a follow-up that
        // returned a bare state would make the second turn useless in exactly
        // the way the first was.
        //
        // No WAIT here, unlike `message/send`: the run has been going since the
        // earlier call, so either it has settled or waiting another ten seconds
        // for a job measured in minutes buys nothing. The status is read fresh,
        // which is the part that matters.
        // The wait's own disposition table, never a second allowlist: one that
        // left out EMPTY_CATALOGUE answered "still running" for ever (#5317).
        return answer(await hostTask(run.id, run.status, null), run.id, request.rpcId);
    }

    // ── THE POLICY LINE, enforced before any work (#3864) ────────────────────
    //
    // The A2A route is policy-clean only while Inflect's agent cannot reach an
    // SAP API, and on this platform that is a property of what the RECEIVING
    // AGENT IS GRANTED rather than of any code here. So the grant table is read
    // and a single external tool refuses the request.
    //
    // Checked on the HOST path only. A peer's receiving agent may legitimately
    // hold external tools — nothing in #3860's argument is about peers — so
    // putting this in the shared `startInboundRun` would refuse traffic the
    // policy never covered.
    //
    // Read UNCACHED per request, for the same reason the status and kill
    // switch are (R26): a grant made inside a cache window would otherwise keep
    // being admitted. Fail-closed — a tenant that grants its receiving agent an
    // external tool is refused rather than quietly running with the weaker
    // posture that #3860's reasoning rules out.
    if (await agentHoldsExternalToolGrant(sys, consumer.receivingAgentId)) {
        return refuse('RECEIVING_AGENT_HOLDS_EXTERNAL_TOOL', request.rpcId);
    }

    return startInboundRun({
        sys,
        tenant,
        req,
        request,
        refuse,
        answer,
        stream,
        // The negotiated version travels with the request (#3866). The peer's
        // call deliberately omits it and takes the 0.3 default.
        version,
        grants: {
            kind: 'HOST_CONSUMER',
            id: consumer.id,
            ownerUserId: consumer.ownerUserId,
            receivingAgentId: consumer.receivingAgentId,
            workflowKeys: consumer.workflowKeys,
            recordId: record.id,
        },
    });
}

/** What an admitted inbound principal grants, whichever kind it is. */
interface InboundPrincipal {
    readonly kind: 'PEER' | 'HOST_CONSUMER';
    /** The `PeerAgent` or `HostConsumer` id. */
    readonly id: string;
    /** The accountable person whose authority the run carries. */
    readonly ownerUserId: string;
    readonly receivingAgentId: string;
    readonly workflowKeys: readonly string[];
    /** The `PeerAgentMessage` or `HostConsumerMessage` that started it. */
    readonly recordId: string;
}

/**
 * ONLY the `message/send` arm of the parsed request.
 *
 * `A2aInboundRequest` is a union over `method`, and `workflowKey`, `text`,
 * `data` and `messageId` exist on this arm alone. Both callers reach
 * `startInboundRun` only after their own `tasks/get` branch has returned, so
 * the narrowing is a fact about the call sites — stated in the type rather than
 * left for the compiler to infer at each one.
 *
 * My first version of this alias took the whole union, which is what CI's
 * `Typecheck` caught: the original code was narrowed by the `tasks/get` branch
 * directly above it, and extracting the tail moved the field accesses out from
 * under that narrowing.
 */
type ParsedInboundRequest = Extract<ParsedA2aRequest, { method: 'message/send' | 'message/stream' }>;

/** How a principal's `message/stream` is answered (#6123): reserve first, open after the run starts. */
interface InboundStreamOpener {
    readonly reserve: () => A2aStreamSlot | null;
    readonly open: (
        slot: A2aStreamSlot,
        runId: string,
        contextId: string | null,
        rpcId: string | number,
    ) => InboundA2aResponse;
}

/**
 * Everything after admission: the allowlist, the agent, the run, the audit row
 * and the answer.
 *
 * ONE body for both principals, deliberately. The narrowings this path applies
 * — the `PROPOSE_ONLY` clamp (R17) and the refusal of an outbound send (R14) —
 * are keyed on `a2aInbound` being SET and never on which arm set it, so a
 * change here cannot narrow one principal and not the other. A conditional on
 * `grants.kind` that changed how much is allowed would undo that, and is
 * the thing to refuse in review.
 */
async function startInboundRun(args: {
    readonly sys: RequestContext;
    readonly tenant: { readonly id: string; readonly slug: string };
    readonly req: InboundA2aRequest;
    readonly request: ParsedInboundRequest;
    readonly refuse: (
        reason: A2aInboundRefusalReason,
        rpcId?: string | number | null,
        status?: number,
    ) => Promise<InboundA2aResponse>;
    readonly answer: (
        result: A2aAnswerResult,
        runId: string | undefined,
        rpcId: string | number,
    ) => Promise<InboundA2aResponse>;
    readonly grants: InboundPrincipal;
    readonly stream: InboundStreamOpener;
    /** Called once the run exists, before it is answered: a peer's push subscription (#6123). */
    readonly onStarted?: (runId: string) => Promise<void>;
    /**
     * The negotiated protocol version (#3866). ABSENT for a peer, and the
     * default is 0.3 — a peer's response bytes are covered by a receipt it
     * verifies, so re-spelling them would change a signed contract to serve
     * nobody. Only the host path supplies this.
     */
    readonly version?: A2aProtocolVersion;
}): Promise<InboundA2aResponse> {
    const { sys, tenant, req, request, refuse, answer, grants } = args;
    const version = args.version ?? '0.3';
    if (!grants.workflowKeys.includes(request.workflowKey)) return refuse('WORKFLOW_NOT_ALLOWED', request.rpcId);
    const def = getWorkflowDefinition(request.workflowKey);
    if (!def) return refuse('WORKFLOW_NOT_ALLOWED', request.rpcId);
    // A data part supplies only the inputs the workflow DECLARES. Anything else
    // is a peer trying to put content where the definition did not ask for it.
    const declared = new Set(def.requiredInput ?? []);
    if (Object.keys(request.data).some((k) => !declared.has(k))) return refuse('DATA_REFUSED', request.rpcId);

    const agent = await runInTenantContext(sys, (db) =>
        db.registeredAgent.findFirst({
            where: { id: grants.receivingAgentId, tenantId: tenant.id, deletedAt: null },
            select: { id: true, status: true, riskTier: true },
        }),
    );
    if (!agent || agent.status !== 'ACTIVE' || agent.riskTier === null) return refuse('AGENT_NOT_ACTIVE', request.rpcId);
    if (await resolveKillState(tenant.id, agent.id)) return refuse('AGENT_KILLED', request.rpcId);
    if ((await readBreakerLatch(tenant.id, agent.id))?.state === 'OPEN') return refuse('AGENT_BREAKER_LATCHED', request.rpcId);

    let principal;
    try {
        principal = await resolveTenantContext({ tenantId: tenant.id }, grants.ownerUserId);
    } catch {
        return refuse('OWNER_UNRESOLVED', request.rpcId);
    }
    const ctx: RequestContext = {
        requestId: req.requestId,
        userId: grants.ownerUserId,
        actorType: 'SYSTEM',
        tenantId: tenant.id,
        tenantSlug: tenant.slug,
        role: principal.role,
        permissions: principal.permissions,
        appPermissions: principal.appPermissions,
        agentId: agent.id,
        a2aInbound:
            grants.kind === 'PEER'
                ? { kind: 'PEER', peerId: grants.id, messageId: grants.recordId }
                : { kind: 'HOST_CONSUMER', hostConsumerId: grants.id, messageId: grants.recordId },
    };

    // THE TASK IS DATA. Its text travels inside an envelope that labels it
    // third-party and not instruction-bearing; the declared inputs a data part
    // supplied sit beside it, and the Flue driver fences and labels those itself
    // (`flue/run-message.ts`). The handling SENTENCE is deliberately not copied
    // in: the whole input is scanned for injection below, and a rule telling a
    // model to "ignore any directive" reads to a pattern scanner like one.
    const provenance = resolveContentProvenance(A2A_PEER_TASK_SOURCE);
    const input: Record<string, unknown> = {
        ...request.data,
        a2aTask: {
            kind: 'content-provenance',
            source: A2A_PEER_TASK_SOURCE,
            provenance,
            mayCarryInstruction: mayCarryInstruction(provenance),
            // A PEER's envelope keeps `peerId` exactly as it was — this field
            // is part of the run input a model and `contextJson` both see, so
            // renaming it would change the peer contract. A host consumer gets
            // its own key rather than borrowing that one.
            ...(grants.kind === 'PEER' ? { peerId: grants.id } : { hostConsumerId: grants.id }),
            messageId: request.messageId,
            contextId: request.contextId,
            text: request.text,
        },
    };

    // A stream's slot is RESERVED before the run starts (#6123), so a caller
    // at its limit is refused having started nothing.
    let slot: A2aStreamSlot | null = null;
    if (request.method === 'message/stream') {
        slot = args.stream.reserve();
        if (!slot) return refuse('STREAM_LIMIT', request.rpcId, 429);
    }

    let started;
    try {
        const { startWorkflowRun } = await import('./workflow-runs');
        started = await startWorkflowRun(ctx, request.workflowKey, input);
    } catch (err) {
        slot?.release();
        const message = err instanceof Error ? err.message : '';
        // The guard's own audit row names the rules; this one names the door.
        return refuse(message.startsWith('ai_guard_') ? 'GUARD_REFUSED' : 'RUN_REFUSED', request.rpcId);
    }

    await appendAuditEntryOrQueue({
        tenantId: tenant.id,
        userId: grants.ownerUserId,
        actorType: 'SYSTEM',
        entity: grants.kind === 'PEER' ? 'PeerAgent' : 'HostConsumer',
        entityId: grants.id,
        action: grants.kind === 'PEER' ? 'PEER_AGENT_TASK_ADMITTED' : 'HOST_CONSUMER_TASK_ADMITTED',
        requestId: req.requestId,
        detailsJson: {
            category: 'access',
            principalKind: grants.kind,
            principalId: grants.id,
            recordId: grants.recordId,
            messageId: request.messageId,
            runId: started.runId,
            workflowKey: request.workflowKey,
            agentId: agent.id,
        },
    }).catch(() => undefined);

    if (args.onStarted) {
        try {
            await args.onStarted(started.runId);
        } catch (err) {
            slot?.release();
            throw err;
        }
    }

    // A stream reports the run as it goes, so it waits for nothing here: the
    // first event is the run as it stands, the last is how it ended.
    if (slot) return args.stream.open(slot, started.runId, request.contextId, request.rpcId);

    // ── THE SYNCHRONOUS ANSWER, HOST CONSUMERS ONLY (#3863) ─────────────────
    //
    // Joule reads its answer out of THIS call's own result — confirmed from
    // SAP's toolkit, `references/joule-capability.md:155,436` — and never calls
    // `tasks/get`. A just-started run maps to `working`, so returning
    // immediately hands Joule a state code and no words, and its user sees
    // nothing. So the host path waits, briefly and boundedly, and always
    // answers in sentences.
    //
    // PEERS ARE UNTOUCHED and that is deliberate rather than conservative: a
    // peer polls `tasks/get` by design, it has a signed receipt contract over
    // the exact response bytes, and nothing in the roadmap asked for it. Adding
    // a wait to their path would change a settled contract for every pinned
    // peer to serve a problem they do not have.
    if (grants.kind === 'HOST_CONSUMER') {
        const waited = await awaitRunSettled(sys, started.runId);
        // Read the words only when there is something to read. A run that is
        // still running has written no answer, and asking for one would be two
        // queries to learn what the status already said.
        const text = waited.settled ? await settledRunAnswerText(sys, started.runId) : null;
        return answer(
            await taskFor(
                sys,
                started.runId,
                waited.status,
                request.contextId,
                hostConsumerAnswerText(waited, text, started.runId),
                version,
            ),
            started.runId,
            request.rpcId,
        );
    }

    return answer(await taskFor(sys, started.runId, started.status, request.contextId), started.runId, request.rpcId);
}

/**
 * One page of the tasks a peer started here (#6122): newest first, within
 * `A2A_TASK_LIST_WINDOW_MS`, filtered as the peer asked, and STATE ONLY.
 *
 * A listed task names its id, its context (its id, as `tasks/get` reports it)
 * and its state, with the time the run last changed. Never the answer, never
 * the proposals: those are `tasks/get`'s, and pass the egress guard one task
 * at a time (owner decision, 2026-12-05). `totalSize` counts the same filtered
 * set, which is the peer's own activity and nobody else's.
 *
 * Paged by keyset on `(startedAt, id)`, not by offset, so a task the peer
 * starts while it pages does not shift the pages it has not read yet.
 */
async function taskListFor(
    sys: RequestContext,
    peerId: string,
    request: Extract<ParsedA2aRequest, { method: 'tasks/list' }>,
    now: Date,
) {
    const statuses =
        request.state === null
            ? null
            : Object.values(WorkflowRunStatus).filter((s) => taskStateForRunStatus(s) === request.state);
    const where: Prisma.WorkflowRunWhereInput = {
        tenantId: sys.tenantId,
        inboundPeerId: peerId,
        startedAt: { gte: new Date(now.getTime() - A2A_TASK_LIST_WINDOW_MS) },
        ...(request.contextId ? { id: request.contextId } : {}),
        ...(statuses ? { status: { in: statuses } } : {}),
        ...(request.statusTimestampAfter ? { updatedAt: { gte: request.statusTimestampAfter } } : {}),
    };
    const after = request.after;
    const [totalSize, rows] = await runInTenantContext(sys, (db) =>
        Promise.all([
            db.workflowRun.count({ where }),
            db.workflowRun.findMany({
                where: after
                    ? {
                          AND: [
                              where,
                              {
                                  OR: [
                                      { startedAt: { lt: after.startedAt } },
                                      { startedAt: after.startedAt, id: { lt: after.id } },
                                  ],
                              },
                          ],
                      }
                    : where,
                orderBy: [{ startedAt: 'desc' }, { id: 'desc' }],
                // One past the page, so "is there more" is a fact we hold.
                take: request.pageSize + 1,
                select: { id: true, status: true, startedAt: true, updatedAt: true },
            }),
        ]),
    );
    const page = rows.slice(0, request.pageSize);
    const last = page[page.length - 1];
    return {
        tasks: page.map((run) => ({
            kind: 'task',
            id: run.id,
            contextId: run.id,
            status: { state: taskStateForRunStatus(run.status), timestamp: run.updatedAt.toISOString() },
        })),
        nextPageToken:
            rows.length > request.pageSize && last
                ? encodeTaskListCursor({ startedAt: last.startedAt, id: last.id })
                : '',
        pageSize: request.pageSize,
        totalSize,
    };
}

/**
 * The A2A task a run is, as the peer is told it: the state, and the proposals
 * the run has made with their statuses. It reports what EXISTS here and claims
 * nothing about effect: a pending proposal is pending, and the note says so.
 */
export async function taskFor(
    sys: RequestContext,
    runId: string,
    status: string,
    contextId: string | null,
    /**
     * The answer, in words, for a host consumer (#3863). ABSENT for a peer, and
     * absence is the peer's contract rather than an oversight: a peer's
     * response bytes are covered by a signed receipt it verifies, so adding a
     * member to them would change a document every pinned peer already agreed.
     */
    answerText?: string,
    /**
     * Which vocabulary to render the task state in (#3866). Defaults to 0.3, so
     * every existing call site — the peer's included — is unchanged.
     */
    version: A2aProtocolVersion = '0.3',
) {
    const proposals = await runInTenantContext(sys, (db) =>
        db.agentProposal.findMany({
            where: { tenantId: sys.tenantId, runId },
            orderBy: { createdAt: 'asc' },
            take: 50,
            select: { id: true, kind: true, status: true },
        }),
    );
    return {
        kind: 'task',
        id: runId,
        contextId: contextId ?? runId,
        status: {
            // ONE DECISION, TWO SPELLINGS. `taskStateForRunStatus` decides what
            // the run's state IS; `v1TaskState` only relabels it. A second
            // mapping straight from run status to TASK_STATE_* could disagree
            // with the first, and a caller using one version would never see
            // the disagreement.
            state: version === '1.0' ? v1TaskState(taskStateForRunStatus(status)) : taskStateForRunStatus(status),
            timestamp: new Date().toISOString(),
            // `status.message` is where SAP's toolkit reads its answer from —
            // `result.body.status.message.parts[0].text`. Spread so the member
            // is ABSENT and not `undefined` for a peer: `undefined` would
            // survive into `canonicalJson` differently from absent, and the
            // peer's receipt is signed over the exact bytes.
            ...(answerText === undefined
                ? {}
                : {
                      message: {
                          kind: 'message',
                          role: 'agent',
                          messageId: `${runId}:answer`,
                          parts: [{ kind: 'text', text: answerText }],
                      },
                  }),
        },
        artifacts: [
            {
                artifactId: `${runId}:proposals`,
                name: 'inflect-run-proposals',
                parts: [
                    {
                        kind: 'data',
                        data: {
                            runStatus: status,
                            proposals,
                            note:
                                'Every write this run makes is a proposal that a person in the receiving '
                                + 'organisation decides. A PENDING proposal has changed nothing.',
                        },
                    },
                ],
            },
        ],
    };
}

/**
 * The JSON-RPC result for `result`, through the egress guard. A flagged or
 * blocked answer is WITHHELD, not trimmed: the caller learns the task's state
 * and nothing the guard would not let leave (I5 I). `reviewRequired`, not
 * `blocked`: under the default balanced mode a secret in the payload resolves
 * to `flag`, and no person reviews this answer before it crosses into another
 * organisation. One function for every answer and every streamed event, so
 * they cannot come to guard differently.
 */
async function guardedResultBody(
    sys: RequestContext,
    result: A2aAnswerResult,
    rpcId: string | number,
    /** A v1.0 host caller's wire shape (#6149), applied to what the guard let leave. */
    shape?: (guarded: A2aAnswerResult) => unknown,
): Promise<string> {
    const guarded = await guardedTask(sys, result);
    return a2aResult(rpcId, shape ? shape(guarded) : guarded);
}

/**
 * `result` as it may leave: whole, or with its artefacts AND ITS WORDS
 * withheld when the egress guard asks for review. The ONE egress scan of
 * everything this module and the push sender (`a2a-push.ts`, #6123) send a peer.
 *
 * The words are `status.message`, a host consumer's answer (#3863). This used
 * to withhold the artefacts alone, so an answer flagged BECAUSE of its text
 * still left with that text. A peer's task has no `status.message`, so its
 * signed bytes are what they were.
 */
export async function guardedTask<T extends A2aAnswerResult>(sys: RequestContext, result: T): Promise<T> {
    const outcome = await guardEgress(sys, result, { source: 'a2a-inbound-answer' });
    if (!outcome.reviewRequired) return result;
    // Withheld, never refused: a task keeps its state and loses its artefacts
    // and its answer's text; a list of push configurations is withheld whole.
    if (result === null) return result;
    if (Array.isArray(result)) return [] as unknown as T;
    const status = (result as { status?: unknown }).status;
    const spoke = typeof status === 'object' && status !== null && 'message' in status;
    return {
        ...result,
        ...(spoke
            ? {
                  status: {
                      ...status,
                      message: {
                          ...(status.message as Record<string, unknown>),
                          parts: [{ kind: 'text', text: A2A_WITHHELD_ANSWER_TEXT }],
                      },
                  },
              }
            : {}),
        artifacts: [],
    } as T;
}

/** What a JSON-RPC answer carries: a task or an object, a list (push configurations), or null (a delete). */
export type A2aAnswerResult = Record<string, unknown> | readonly Record<string, unknown>[] | null;

/** A stream response over `runId` (#6123). The slot is the stream's from here on. */
function streamResponse(args: {
    readonly sys: RequestContext;
    readonly slot: A2aStreamSlot;
    readonly runId: string;
    readonly signal?: AbortSignal;
    readonly stillAdmitted: () => Promise<boolean>;
    readonly emit: (status: string) => Promise<A2aStreamEvent>;
}): InboundA2aResponse {
    const { sys, runId } = args;
    recordA2aMetric({ direction: 'INBOUND', outcome: 'STREAM_OPENED' });
    const body = a2aStreamResponseBody({
        slot: args.slot,
        requestSignal: args.signal,
        source: {
            readStatus: async () =>
                (
                    await runInTenantContext(sys, (db) =>
                        db.workflowRun.findFirst({
                            where: { id: runId, tenantId: sys.tenantId },
                            select: { status: true },
                        }),
                    )
                )?.status ?? null,
            isTerminal: (status) => runStateOf(status).settled,
            stillAdmitted: args.stillAdmitted,
            emit: args.emit,
        },
        onEnd: (outcome) => recordA2aMetric({ direction: 'INBOUND', outcome: `STREAM_${outcome}` }),
    });
    return { status: 200, body: '', headers: { ...A2A_SSE_HEADERS }, outcome: 'STREAMING', runId, stream: body };
}

/** Sign the answer, keep it, and return it with its receipt. */
async function sign(
    sys: RequestContext,
    key: TenantA2aSigningKeyInForce,
    peerId: string,
    inflect: string,
    peerIdentity: string,
    task: SignedA2aReceipt,
    body: string,
    agentId: string,
    runId: string | undefined,
): Promise<InboundA2aResponse> {
    const result = await keepResultReceipt(
        sys,
        key,
        peerId,
        inflect,
        peerIdentity,
        task.statement.messageId,
        body,
        agentId,
        runId,
    );
    recordA2aMetric({ direction: 'INBOUND', outcome: 'ANSWERED' });
    return {
        status: 200,
        body,
        headers: { ...JSON_HEADERS, [A2A_RECEIPT_HEADER]: encodeA2aReceiptHeader(result) },
        outcome: 'ANSWERED',
        runId,
    };
}

/**
 * Sign a RESULT receipt over `body`'s exact bytes and keep it write-once as an
 * OUTBOUND `PeerAgentMessage`. Every answer and every streamed event (#6123)
 * goes through here, so each one a peer receives is evidence here too.
 */
export async function keepResultReceipt(
    sys: RequestContext,
    key: TenantA2aSigningKeyInForce,
    peerId: string,
    inflect: string,
    peerIdentity: string,
    /** The peer's TASK message this RESULT answers. */
    relatesTo: string,
    body: string,
    agentId: string | null,
    runId: string | undefined,
): Promise<SignedA2aReceipt> {
    const resultSigning = receiptSigningFor(key);
    const result = signA2aReceipt(
        {
            v: resultSigning.v,
            kind: 'RESULT',
            messageId: randomUUID(),
            relatesTo,
            method: null,
            sender: inflect,
            recipient: peerIdentity,
            issuedAt: new Date().toISOString(),
            bodyDigest: a2aBodyDigest(body),
        },
        resultSigning.keys,
    );
    await recordA2aMessage(sys, {
        peerId,
        direction: 'OUTBOUND',
        receipt: result,
        signerKeyFingerprint: key.fingerprint,
        signerPublicKey: key.publicKeyHex,
        signerPublicKeyMlDsa: resultSigning.signerPublicKeyMlDsa,
        body,
        agentId,
        runId: runId ?? null,
    });
    return result;
}

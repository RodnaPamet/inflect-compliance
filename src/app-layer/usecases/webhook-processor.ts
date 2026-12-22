/**
 * Webhook Processor — Core Processing Usecase
 *
 * Handles the full lifecycle of an incoming integration webhook:
 *   1. Refuse a delivery that presents no signature
 *   2. Verify the signature against each connection's own secret, which is
 *      also what resolves the tenant (never trust the caller)
 *   3. Persist the event (IntegrationWebhookEvent) under that tenant
 *   4. Dispatch to provider handler
 *   5. Create Evidence when provider emits evidence-worthy results
 *   6. Create IntegrationExecution records for check results
 *
 * SECURITY:
 *   - Tenant ID is resolved from IntegrationConnection, never from request
 *   - Signature verification is mandatory, and nothing of the body or the
 *     headers is stored before it succeeds. An unverified delivery leaves a
 *     hash, a size and an outcome, a bounded number of times an hour
 *     (`recordUnverifiedDelivery`)
 *   - A verified delivery is stored with an allow-list of headers, none of
 *     which carries a credential (`STORED_HEADERS`)
 *   - `data-lifecycle` deletes both kinds of row by age
 *     (`purgeIntegrationWebhookEventsOlderThan`)
 *
 * @module usecases/webhook-processor
 */
import { sideDoorTenantWhere } from '@/lib/edition/edition';
import { EvidenceType } from '@prisma/client';
import { prisma } from '@/lib/prisma';
import '../integrations/bootstrap'; // populate the provider registry in THIS module graph (see usecases/integrations)
import { registry, integrationRegistry } from '../integrations/registry';
import { isWebhookEventProvider } from '../integrations/types';
import type { WebhookProcessResult } from '../integrations/types';
import { PrismaSyncMappingStore } from '../integrations/prisma-sync-store';
import { PrismaLocalStore } from '../integrations/prisma-local-store';
import { extractSignature, verifyHmacSha256, verifyGitHubSignature } from '../integrations/webhook-crypto';
import { openTenantSecret } from '@/lib/security/tenant-sealed';
import { logger } from '@/lib/observability/logger';
import { sanitizePlainText } from '@/lib/security/sanitize';
import { getPermissionsForRole } from '@/lib/permissions';
import crypto from 'crypto';
import { buildSystemContext } from '../context-system';

/** Dedup window: ignore duplicate payloads within this period */
const DEDUP_WINDOW_MS = 5 * 60 * 1000; // 5 minutes

/**
 * How many unverified deliveries are recorded per provider in a rolling hour.
 * Anybody can send one, so the rows are bounded; past the bound a refusal is
 * still answered and still logged.
 */
export const UNVERIFIED_ROWS_PER_HOUR = 30;
const UNVERIFIED_WINDOW_MS = 60 * 60 * 1000;

/**
 * The only request headers kept with a verified delivery: which event it was
 * and which delivery, for matching it to the provider's own log. An allow-list,
 * because the credential travels in a header whose name differs per provider.
 */
export const STORED_HEADERS = [
    'content-type',
    'user-agent',
    'x-github-event',
    'x-github-delivery',
    'x-github-hook-id',
    'x-gitlab-event',
    'x-gitlab-event-uuid',
] as const;

// ─── Types ───────────────────────────────────────────────────────────

export interface WebhookInput {
    provider: string;
    rawBody: string;
    headers: Record<string, string>;
}

export type WebhookResult =
    | { status: 'processed'; eventId: string; executionsCreated: number; evidenceCreated: number }
    // No `eventId` when the outcome was not recorded: an unverified delivery past
    // the hourly bound.
    | { status: 'ignored'; eventId?: string; reason: string }
    | { status: 'auth_failed'; eventId?: string }
    | { status: 'invalid_provider' }
    | { status: 'error'; eventId: string; errorMessage: string };

// ─── Helpers ─────────────────────────────────────────────────────────

/**
 * Three states, not two.
 *
 * `absent`         — no secret configured. An operator action.
 * `undecryptable`  — openTenantSecret threw. Usually DEK drift or a rotation gone
 *                    wrong: an INFRASTRUCTURE alarm.
 * `malformed`      — decrypted fine but is not JSON. A data-shape bug.
 *
 * Collapsing all three to `{}` (the previous behaviour) meant a key-management
 * failure and an unconfigured connection were indistinguishable, so neither
 * could be alerted on correctly.
 */
type SecretState =
    | { state: 'ok'; secrets: Record<string, unknown> }
    | { state: 'absent' }
    | { state: 'undecryptable' }
    | { state: 'malformed' };

async function decryptWebhookSecret(tenantId: string, secretEncrypted: string | null): Promise<SecretState> {
    if (!secretEncrypted) return { state: 'absent' };
    let plaintext: string;
    try {
        plaintext = await openTenantSecret(tenantId, secretEncrypted);
    } catch {
        return { state: 'undecryptable' };
    }
    try {
        return { state: 'ok', secrets: JSON.parse(plaintext) };
    } catch {
        return { state: 'malformed' };
    }
}

/**
 * Unwrap a `SecretState` to the plain secrets bag, or `{}` when unusable.
 *
 * Needed because `SecretState` is STRUCTURALLY assignable to
 * `Record<string, unknown>` — so passing the wrapper straight to
 * `getWebhookSecret` typechecks cleanly and then silently yields null at
 * runtime, skipping the gate that reads it. tsc cannot catch that; this helper
 * makes the unwrap explicit at every call site.
 */
function secretsOf(state: SecretState): Record<string, unknown> {
    return state.state === 'ok' ? state.secrets : {};
}

function getWebhookSecret(secrets: Record<string, unknown>): string | null {
    // Common secret key names across providers
    for (const key of ['webhookSecret', 'webhook_secret', 'secret', 'signingSecret']) {
        if (typeof secrets[key] === 'string' && secrets[key]) {
            return secrets[key] as string;
        }
    }
    return null;
}

/** Compared as digests, so neither the content nor the length shows in the time. */
function equalInConstantTime(a: string, b: string): boolean {
    const digest = (value: string) => crypto.createHash('sha256').update(value, 'utf8').digest();
    return crypto.timingSafeEqual(digest(a), digest(b));
}

/** Verify a delivery's signature with one connection's secret. Fails closed. */
function verifyProviderSignature(
    provider: string,
    rawBody: string,
    headers: Record<string, string>,
    webhookSecret: string | null
): { verified: boolean; reason?: string } {
    // No secret configured — in dev, allow; in prod, this should be an error
    // but we log a warning and allow it (admin's responsibility to configure)
    if (!webhookSecret) {
        // FAIL CLOSED.
        //
        // This returned `{ verified: true, reason: 'no_secret_configured' }`,
        // with a comment conceding "in prod this should be an error". Combined
        // with an unscoped connection lookup that breaks on the first verified
        // match, ONE tenant leaving its secret unset made that tenant the
        // catch-all destination for any forged webhook for the provider —
        // creating IntegrationExecution rows and Evidence in a tenant
        // the sender never named.
        //
        // BEHAVIOUR CHANGE: connections with no configured secret stop
        // accepting deliveries. That is the point — they were never
        // authenticated — but it is a live functional change, not a silent
        // hardening. See the PR for the coverage query.
        logger.error('Webhook rejected: no signing secret configured for connection', {
            component: 'integrations',
            provider,
        });
        return { verified: false, reason: 'no_secret_configured' };
    }

    const signature = extractSignature(provider, headers);
    if (!signature) {
        return { verified: false, reason: 'missing_signature_header' };
    }

    // Provider-specific verification
    switch (provider) {
        case 'github': {
            const sigHeader = headers['x-hub-signature-256'] || '';
            return {
                verified: verifyGitHubSignature(rawBody, sigHeader, webhookSecret),
                reason: 'github_hmac',
            };
        }
        case 'gitlab': {
            // GitLab uses a simple token comparison in X-Gitlab-Token
            const token = headers['x-gitlab-token'] || '';
            return {
                verified: equalInConstantTime(token, webhookSecret),
                reason: 'gitlab_token',
            };
        }
        default: {
            // Generic HMAC-SHA256 verification
            return {
                verified: verifyHmacSha256(rawBody, signature, webhookSecret, 'hex'),
                reason: 'generic_hmac',
            };
        }
    }
}

// ─── Storage ─────────────────────────────────────────────────────────

/** The body's own name for the event, when it carries one as text. */
function eventTypeOf(parsedBody: unknown): string | null {
    if (typeof parsedBody !== 'object' || parsedBody === null) return null;
    const { action, event_type: eventType } = parsedBody as Record<string, unknown>;
    if (typeof action === 'string') return action;
    return typeof eventType === 'string' ? eventType : null;
}

function storedHeaders(headers: Record<string, string>): Record<string, string> {
    const kept: Record<string, string> = {};
    for (const name of STORED_HEADERS) {
        if (headers[name]) kept[name] = headers[name];
    }
    return kept;
}

/**
 * Record that a delivery was not verified, without anything the sender wrote:
 * the provider, the body's hash and size, and the outcome. No tenant, because
 * nothing has shown whose it is. Returns the row's id, or undefined when this
 * hour already holds enough of them or the write failed: the caller's answer to
 * the sender does not depend on the record.
 */
async function recordUnverifiedDelivery(delivery: {
    provider: string;
    payloadHash: string;
    sizeBytes: number;
    status: 'error' | 'ignored';
    outcome: string;
}): Promise<string | undefined> {
    const { provider, payloadHash, sizeBytes, status, outcome } = delivery;
    logger.warn('Webhook delivery not accepted', {
        component: 'integrations',
        provider,
        outcome,
        sizeBytes,
        payloadHash: payloadHash.slice(0, 12),
    });
    try {
        const recent = await prisma.integrationWebhookEvent.count({
            where: {
                provider,
                tenantId: null,
                receivedAt: { gte: new Date(Date.now() - UNVERIFIED_WINDOW_MS) },
            },
        });
        if (recent >= UNVERIFIED_ROWS_PER_HOUR) return undefined;
        const row = await prisma.integrationWebhookEvent.create({
            data: { provider, payloadHash, payloadJson: { sizeBytes }, status, errorMessage: outcome },
        });
        return row.id;
    } catch (err) {
        logger.error('Failed to record an unverified webhook delivery', {
            component: 'integrations',
            provider,
            err: err instanceof Error ? err : new Error(String(err)),
        });
        return undefined;
    }
}

// ─── Main Entry Point ────────────────────────────────────────────────

/**
 * Process an incoming webhook event end-to-end.
 *
 * This is the primary entry point called by the webhook route handler.
 * It handles every step from signature verification through evidence creation.
 */
export async function processIncomingWebhook(input: WebhookInput): Promise<WebhookResult> {
    const { provider, rawBody, headers } = input;
    const requestId = crypto.randomUUID();

    // 1. Check if we have a registered provider
    const providerImpl = registry.getProvider(provider);
    if (!providerImpl) {
        logger.warn('Webhook for unknown provider', { component: 'integrations', provider, requestId });
        return { status: 'invalid_provider' };
    }

    const payloadHash = crypto.createHash('sha256').update(rawBody).digest('hex');
    const sizeBytes = Buffer.byteLength(rawBody, 'utf8');
    const refuse = async (outcome: string): Promise<WebhookResult> => ({
        status: 'auth_failed',
        eventId: await recordUnverifiedDelivery({ provider, payloadHash, sizeBytes, status: 'error', outcome }),
    });

    // 2. No signature, no lookup. Verifying means opening every connection's
    // secret for the provider, which a delivery that presents nothing to verify
    // does not get to ask for.
    if (!extractSignature(provider, headers)) return refuse('No signature presented');

    // 3. Find connections for this provider (resolve tenant from DB, not from caller)
    const connections = await prisma.integrationConnection.findMany({
        // Infleqt Audit has no integrations (0H): its workspaces' connections
        // are not candidates.
        where: { provider, isEnabled: true, tenant: { deletedAt: null, ...sideDoorTenantWhere('integration-inbound') } },
        select: {
            id: true,
            tenantId: true,
            secretEncrypted: true,
            configJson: true,
        },
    });

    if (connections.length === 0) {
        const eventId = await recordUnverifiedDelivery({
            provider, payloadHash, sizeBytes, status: 'ignored', outcome: 'No active connections for provider',
        });
        return { status: 'ignored', eventId, reason: 'no_connections' };
    }

    // 4. Try to verify and match to a connection.
    //
    // Collect ALL matches rather than breaking on the first.
    //
    // With fail-open, "first verified wins" meant the first secretless
    // connection swallowed every forged delivery. With fail-closed a match is
    // a real HMAC match — but two connections sharing a secret is a
    // misconfiguration, and silently picking whichever the database returned
    // first would route a tenant's data to the other tenant. Refuse to guess.
    const matches: typeof connections = [];
    for (const conn of connections) {
        const secretState = await decryptWebhookSecret(conn.tenantId, conn.secretEncrypted);
        if (secretState.state !== 'ok') {
            // Emitted per-connection, not hoisted: a fleet-wide misconfiguration
            // has to be visible per connection to be actionable.
            logger.error('Webhook connection has no usable signing secret', {
                component: 'integrations',
                provider,
                connectionId: conn.id,
                secretState: secretState.state,
            });
            continue;
        }
        const webhookSecret = getWebhookSecret(secretState.secrets);
        const verification = verifyProviderSignature(provider, rawBody, headers, webhookSecret);
        if (verification.verified) matches.push(conn);
    }

    if (matches.length > 1) {
        logger.error('Webhook signature matched multiple connections — refusing to guess', {
            component: 'integrations',
            provider,
            matchCount: matches.length,
        });
        return refuse('Ambiguous signature match across connections');
    }
    const matchedConnection = matches[0];
    if (!matchedConnection) return refuse('Signature verification failed for all connections');

    // 5. Parse the body, which is now known to be the provider's.
    let parsedBody: unknown;
    try {
        parsedBody = JSON.parse(rawBody);
    } catch {
        parsedBody = rawBody; // Store raw if not JSON
    }

    // 5a. The provider's own verification, before anything is stored.
    const webhookHandler = isWebhookEventProvider(providerImpl) ? providerImpl : null;
    if (webhookHandler) {
        const webhookSecret = getWebhookSecret(
            secretsOf(await decryptWebhookSecret(matchedConnection.tenantId, matchedConnection.secretEncrypted)),
        );
        // `rawBody` is the bytes the provider signed. Without it the verifier
        // re-serialises and the HMAC can never match for payloads that do not
        // round-trip byte-identically.
        const signed = { provider, headers, body: parsedBody, rawBody, receivedAt: new Date() };
        if (webhookSecret && !webhookHandler.verifyWebhookSignature(signed, webhookSecret)) {
            return refuse('Provider signature verification failed');
        }
    }

    // 6. Replay/idempotency check — AFTER verification, SCOPED to the tenant.
    //
    // The tenant is known, and only rows that reached `processed` — i.e. passed
    // signature verification — can suppress anything. An unverified delivery
    // never reaches that state, and an identical body legitimately delivered to
    // another tenant is that tenant's own.
    //
    // Trade-off accepted: a genuine duplicate arriving while the first is still
    // in flight is not collapsed. Processing a rare in-flight duplicate is
    // strictly better than dropping a real delivery.
    const duplicateEvent = await prisma.integrationWebhookEvent.findFirst({
        where: {
            provider,
            payloadHash,
            tenantId: matchedConnection.tenantId,
            createdAt: { gte: new Date(Date.now() - DEDUP_WINDOW_MS) },
            status: 'processed',
        },
        select: { id: true },
    });

    // 6a. Persist the event under the tenant its signature named. A replay is
    // recorded by hash and size only: its body is already on the first row.
    let event;
    try {
        event = await prisma.integrationWebhookEvent.create({
            data: {
                tenantId: matchedConnection.tenantId,
                provider,
                eventType: eventTypeOf(parsedBody),
                payloadHash,
                ...(duplicateEvent
                    ? {
                        payloadJson: { sizeBytes },
                        status: 'ignored',
                        errorMessage: 'Duplicate of an already-processed delivery',
                    }
                    : {
                        payloadJson: (typeof parsedBody === 'object' && parsedBody !== null ? parsedBody : { raw: rawBody }) as object,
                        headersJson: storedHeaders(headers),
                        status: 'received',
                    }),
            },
        });
    } catch (err) {
        logger.error('Failed to persist webhook event', {
            component: 'integrations',
            provider,
            err: err instanceof Error ? err : new Error(String(err)),
        });
        return { status: 'error', eventId: '', errorMessage: 'Failed to persist event' };
    }

    if (duplicateEvent) {
        logger.info('Webhook deduplicated — verified replay detected', {
            component: 'integrations',
            provider,
            requestId,
            duplicateOf: duplicateEvent.id,
            payloadHash: payloadHash.slice(0, 12),
        });
        return { status: 'ignored', eventId: duplicateEvent.id, reason: 'duplicate_payload' };
    }

    // 7. Establish tenant execution context.
    //
    // Inbound webhook — no user is on the other end, so the actor is the
    // platform. `principal` keeps the existing `system:webhook` id (rows
    // already carry it) and `requestId` keeps the delivery's own id, which
    // is what ties the trail back to the provider's payload.
    const ctx = buildSystemContext({
        tenantId: matchedConnection.tenantId,
        job: 'webhook',
        principal: 'system:webhook',
        requestId,
        permissions: { canRead: true, canWrite: true, canAdmin: true, canAudit: true, canExport: true },
    });

    // 8. Dispatch to provider handler if it supports webhooks
    let processResult: WebhookProcessResult = { status: 'ignored' };
    let executionsCreated = 0;
    let evidenceCreated = 0;

    if (webhookHandler) {
        try {
            processResult = await webhookHandler.handleWebhook(
                ctx,
                {
                    provider,
                    eventType: event.eventType ?? undefined,
                    headers,
                    body: parsedBody,
                    receivedAt: new Date(),
                },
                {
                    ...(matchedConnection.configJson as Record<string, unknown>),
                    ...secretsOf(await decryptWebhookSecret(matchedConnection.tenantId, matchedConnection.secretEncrypted)),
                }
            );

            // 8. Create executions/evidence for triggered automation keys
            //
            // The event type is the sender's own text — the body's `action` or
            // `event_type`, persisted unchanged at step 6a — so it is sanitised
            // before it goes into an Evidence row. So is the automation key: the
            // provider returns it, and it equals a key a tenant typed on a
            // control. The provider name is a registry key (step 1).
            const evidenceEventType = sanitizePlainText(event.eventType) || 'unknown';
            if (processResult.triggeredKeys && processResult.triggeredKeys.length > 0) {
                for (const automationKey of processResult.triggeredKeys) {
                    // Find controls with this automationKey in the tenant
                    const controls = await prisma.control.findMany({
                        where: {
                            tenantId: matchedConnection.tenantId,
                            automationKey,
                            deletedAt: null,
                        },
                        select: { id: true, name: true },
                    });

                    for (const control of controls) {
                        // Create execution record
                        const execution = await prisma.integrationExecution.create({
                            data: {
                                tenantId: matchedConnection.tenantId,
                                connectionId: matchedConnection.id,
                                provider,
                                automationKey,
                                controlId: control.id,
                                status: 'PASSED',
                                triggeredBy: 'webhook',
                                resultJson: { source: 'webhook', eventId: event.id },
                                completedAt: new Date(),
                            },
                        });
                        executionsCreated++;

                        // Create evidence for the check result
                        const evidence = await prisma.evidence.create({
                            data: {
                                tenantId: matchedConnection.tenantId,
                                // Webhook-created evidence is text-based; EvidenceType enum uses FILE/LINK/TEXT.
                                // Map to TEXT as the semantically closest value for automation-generated content.
                                type: EvidenceType.TEXT,
                                title: `[${provider}] Webhook: ${sanitizePlainText(automationKey)}`,
                                content: `Automated evidence from ${provider} webhook event.\nEvent type: ${evidenceEventType}\nExecution ID: ${execution.id}`,
                                category: 'integration',
                                // SUBMITTED, not APPROVED.
                                //
                                // APPROVED here put automation-authored rows
                                // into the compliance record as reviewed
                                // evidence without any human ever seeing them —
                                // and it bypassed the evidence state machine
                                // outright: `EVIDENCE_TRANSITIONS` allows
                                // APPROVED only from SUBMITTED, and only via
                                // `reviewEvidence`, which additionally enforces
                                // segregation of duties. A direct write is not
                                // a shortcut through that gate, it is a hole in
                                // it. For a GRC product this is a
                                // record-integrity defect, not a UX one.
                                //
                                // SUBMITTED rather than DRAFT because the
                                // content IS complete — nobody is still
                                // authoring it — so it belongs in the review
                                // queue, which is exactly what SUBMITTED means
                                // here. With no submitter recorded, the
                                // no-self-approval rule leaves any reviewer
                                // eligible.
                                status: 'SUBMITTED',
                            },
                        });
                        await prisma.evidenceControlLink.create({
                            data: {
                                tenantId: matchedConnection.tenantId,
                                evidenceId: evidence.id,
                                controlId: control.id,
                                createdByUserId: null,
                            },
                        });
                        evidenceCreated++;
                    }
                }
            }

        } catch (err) {
            const errorMessage = err instanceof Error ? err.message : String(err);
            logger.error('Webhook processing error in ProviderImpl', {
                component: 'integrations',
                provider,
                eventId: event.id,
                error: err instanceof Error ? err : new Error(String(err)),
            });

            await prisma.integrationWebhookEvent.update({
                where: { id: event.id },
                data: { status: 'error', errorMessage, processedAt: new Date() },
            });

            return { status: 'error', eventId: event.id, errorMessage };
        }
    }

    // 8.5. Dispatch to sync orchestrator if the provider supports CRUD orchestration
    if (integrationRegistry.has(provider)) {
        try {
            // Build complete connection config by merging stored config + decrypted secrets.
            // This ensures the orchestrator gets all required fields (e.g. owner, repo, token for GitHub).
            const connectionSecrets = secretsOf(await decryptWebhookSecret(matchedConnection.tenantId, matchedConnection.secretEncrypted));
            const connectionConfig = {
                ...(matchedConnection.configJson as Record<string, unknown>),
                ...connectionSecrets,
            };

            const orchestrator = integrationRegistry.createOrchestrator(provider, {
                config: connectionConfig,
                store: new PrismaSyncMappingStore(),
                localStore: new PrismaLocalStore(),
                logger: {
                    log: (syncEvent: Record<string, unknown>) => logger.info('Sync event from webhook', {
                        component: 'integrations',
                        provider,
                        eventId: event.id,
                        syncEvent,
                    }),
                },
            });

            if (orchestrator) {
                const syncResult = await orchestrator.handleWebhookEvent({
                    ctx,
                    provider,
                    eventType: event.eventType || 'unknown',
                    payload: parsedBody as Record<string, unknown>,
                    connectionId: matchedConnection.id,
                });

                if (syncResult.processed) {
                    logger.info('Webhook dispatched to sync orchestrator', {
                        component: 'integrations',
                        provider,
                        eventId: event.id,
                        tenantId: matchedConnection.tenantId,
                        syncCount: syncResult.syncCount,
                        actions: syncResult.results.map(r => r.action),
                    });
                }
            }
        } catch (err) {
            // Sync orchestrator failures are logged but do NOT fail the webhook.
            // The webhook's primary job (persist event, run provider checks, create evidence)
            // has already succeeded above. Sync is a best-effort follow-on step.
            logger.error('Sync orchestrator dispatch failed', {
                component: 'integrations',
                provider,
                eventId: event.id,
                tenantId: matchedConnection.tenantId,
                error: err instanceof Error ? err : new Error(String(err)),
            });
        }
    }

    // 9. Finalize event status
    const finalStatus = processResult.status === 'error' ? 'error' : 'processed';
    await prisma.integrationWebhookEvent.update({
        where: { id: event.id },
        data: {
            status: finalStatus,
            processedAt: new Date(),
            errorMessage: processResult.errorMessage || null,
        },
    });

    logger.info('Webhook processed', {
        component: 'integrations',
        provider,
        eventId: event.id,
        tenantId: matchedConnection.tenantId,
        status: finalStatus,
        executionsCreated,
        evidenceCreated,
    });

    return {
        status: 'processed',
        eventId: event.id,
        executionsCreated,
        evidenceCreated,
    };
}

/**
 * Integration Framework — App-Layer Usecases
 *
 * Tenant-scoped operations for managing integration connections,
 * executing automation checks, and handling webhook events.
 *
 * All mutations require appropriate RBAC permissions.
 * All reads are scoped to the calling tenant.
 *
 * @module usecases/integrations
 */
import { MAPPING_CONFIG_KEY } from '@/lib/legacy-access/canonical';
import { CONVENTION_CONFIG_KEY } from './legacy-username-convention';
import { Prisma, EvidenceType, type IntegrationExecutionStatus } from '@prisma/client';
import type { RequestContext } from '../types';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { selfAccountIdsFromConnection } from '../integrations/identity-writer-factory';
import { matchesSelf } from './identity-disable-account';
// Side-effect: register every provider into the registry IN THIS MODULE GRAPH.
// The registry is a module singleton; relying on `instrumentation.ts` to
// populate it does NOT work when Next bundles instrumentation and the route
// handler into different module instances (the dropdown then renders empty and
// automation-runner/identity-sync resolve no provider). Importing bootstrap
// here guarantees the registry is populated wherever these usecases load.
import '../integrations/bootstrap';
import { registry } from '../integrations/registry';
import { isScheduledCheckProvider } from '../integrations/types';
import { isPostureProvider } from '../integrations/posture-providers';
import type { CheckResult, EvidencePayload, ConnectionValidationResult } from '../integrations/types';
import { integrationEvidenceText } from '../integrations/evidence-text';
import { openTenantSecret, sealTenantSecret } from '@/lib/security/tenant-sealed';
import { ANTHROPIC_WORKSPACE_PROVIDER } from '@/lib/agentic/managed-agents/store';
import { managedAgentsOnFor } from '@/lib/agentic/agent-switches-policy';
import { assertManagedAgentsOn } from '@/lib/agentic/managed-agents-switch';
import { logEvent } from '../events/audit';
import { notFound, badRequest, forbidden, conflict } from '@/lib/errors/types';
import {
    CONNECTION_NAME_INVALID_CHARACTERS,
    connectionNameHasInvalidCharacters,
} from '@/lib/text/connection-name';
import {
    validateProviderConfig,
    validateProviderSecrets,
    redirectsStoredCredential,
} from '../integrations/config-schema';
// The ONE list of HRIS provider ids, imported rather than restated — see the
// note on its declaration for why a second copy is the specific defect that
// module exists to prevent.
import { HRIS_PROVIDERS, isHrisProviderId } from '../integrations/providers/hris';
import { LEAVER_PASS_AUTOMATION_SUFFIX } from './identity-leaver-pass';
import { JOINER_PASS_AUTOMATION_SUFFIX } from './identity-joiner-run';
import { AGENTIC_PASS_PROVIDER } from '@/lib/agentic/owner-orphan';
import { logger } from '@/lib/observability/logger';
import { CONNECTION_STALE_AFTER_SECONDS } from '@/lib/observability/connection-freshness';
import { runIdentitySync } from './identity-sync';
import { runHrisSyncJob } from '@/app-layer/jobs/hris-sync';
import { IDENTITY_ROSTER_PAGE_SIZE, IDENTITY_ROSTER_SEARCH_MAX_LENGTH } from '@/lib/identity-roster';
import {
    POSTURE_CONNECTION_PROVIDERS,
} from '@/app-layer/integrations/cloud-posture/provider-name';
import {
    providerStalenessVerdict,
    type StoredCredential,
} from '@/app-layer/integrations/cloud-posture/provider-staleness';
import { reportPostureProviderStaleness } from './posture-provider-staleness';
import { resetExternalWriteForNewAddress } from './external-write-policy';
import { lockHrisConnections } from './hris-connection-lock';
import { assertMayChangeIdentityConnection, identityTrustChanges } from './identity-connection-trust';
import { STORED_CREDENTIAL_HOST_CHANGED } from '@/lib/integrations/config-form-values';

/** Providers whose connection-level sync runs a directory/account sync. */
const IDENTITY_SYNC_PROVIDERS = new Set(['okta', 'google-workspace', 'entra-id', 'active-directory']);

// ─── Connection Management ───────────────────────────────────────────

/**
 * List all integration connections for the tenant.
 * Secrets are never returned — only metadata.
 */
/**
 * Config toggles that WEAKEN a security control, surfaced into the audit entry.
 *
 * Integration config changes were already audited, but the entry recorded only
 * "Updated integration: <name>" — so switching OFF TLS certificate
 * verification against a directory service produced a record indistinguishable
 * from renaming the connection. For a flag that is switched on during setup
 * and never switched back, "something changed" is not a usable record: the
 * question an auditor asks is *when did verification stop*, and the trail could
 * not answer it.
 *
 * Listed explicitly rather than pattern-matched. A new weakening flag should
 * have to be added here by someone who thought about it, the same reason
 * `liveValidation` is required rather than inferred.
 */
const SECURITY_WEAKENING_FLAGS = ['allowSelfSignedTls', 'insecureSkipVerify', 'disableCertValidation'] as const;

/**
 * Flags that GRANT write authority over a customer's directory or HRIS
 * (#2892 finding 2).
 *
 * Separate from the list above because they are not the same kind of thing —
 * nothing here weakens a transport — but they belong in the same audit field
 * for the same reason, and the reason is stronger. `writesEnabled` is the one
 * flag standing between a leaver pass and disabling real accounts in a real
 * directory: with it off the writer refuses to construct, with it on the pass
 * writes. Turning it on used to produce
 * `INTEGRATION_CONNECTION_UPDATED { summary: 'Updated integration: <name>',
 * securityFlagsEnabled: [] }` — a record indistinguishable from renaming the
 * connection.
 *
 * Actor, timestamp and connection id were always on the row, so the grant was
 * bounded to a set of updates; what could not be recovered was WHICH update
 * granted it. That is the same question the TLS list exists to answer.
 *
 * `writesEnabled` is the leaver's key on both directory providers and
 * `joinerWritesEnabled` the joiner's (each provider's `write-direction.ts`);
 * `writeBackEnabled` is the HRIS equivalent (`hris/write-back.ts`).
 */
const WRITE_AUTHORITY_FLAGS = ['writesEnabled', 'joinerWritesEnabled', 'writeBackEnabled'] as const;

/**
 * Both lists, because the audit field carries both.
 *
 * The field is still `securityFlagsEnabled`: it is written into
 * `detailsJson` and read by nothing else in the repo, but renaming a key that
 * already exists on historical audit rows would split one fact across two
 * spellings for no gain.
 *
 * A coverage note, measured rather than assumed: `insecureSkipVerify` and
 * `disableCertValidation` appear in ZERO provider files, so before this change
 * the live coverage of this mechanism was one flag on one provider
 * (`allowSelfSignedTls`). They are kept because an unreferenced key costs
 * nothing and catches a provider that adds it later, but the list's length
 * should not be mistaken for its reach.
 */
const AUDITED_CONFIG_FLAGS = [...SECURITY_WEAKENING_FLAGS, ...WRITE_AUTHORITY_FLAGS] as const;

/**
 * The audited flags currently ON, for the audit entry. Empty when none.
 *
 * Reports flags that are ON, not flags that CHANGED — so a row says what the
 * connection's posture became, and a reader reconstructs the transition from
 * the previous row.
 */
function enabledSecurityFlags(configJson: unknown): string[] {
    if (!configJson || typeof configJson !== 'object') return [];
    const cfg = configJson as Record<string, unknown>;
    return AUDITED_CONFIG_FLAGS.filter((k) => cfg[k] === true || cfg[k] === 'true');
}

export async function listIntegrationConnections(ctx: RequestContext) {
    return runInTenantContext(ctx, async (db) => {
        const rows = await db.integrationConnection.findMany({
            where: { tenantId: ctx.tenantId },
            select: {
                id: true,
                provider: true,
                name: true,
                isEnabled: true,
                configJson: true,
                lastTestedAt: true,
                lastTestStatus: true,
                // H1-3 — credential health as observed by BACKGROUND syncs.
                // Distinct from lastTest*, which is the operator's Test button.
                authFailedAt: true,
                authFailureReason: true,
                // #3672 — integration passport P11, the accountable owner.
                ownerUserId: true,
                createdAt: true,
                updatedAt: true,
                _count: { select: { executions: true } },
            },
            orderBy: { createdAt: 'desc' },
        });
        // Which connections store a secret at all (#4581). A second, id-only
        // read rather than selecting `secretEncrypted`, so the ciphertext never
        // enters this result: the list used to report `hasSecret: true` for
        // every row, internal checks with no secret included.
        const withSecret = await db.integrationConnection.findMany({
            where: { tenantId: ctx.tenantId, secretEncrypted: { not: null }, id: { in: rows.map((r) => r.id) } },
            select: { id: true },
        });
        const stored = new Set(withSecret.map((r) => r.id));
        return rows.map((r) => ({ ...r, hasSecret: stored.has(r.id) }));
    });
}

/**
 * Get a single connection by ID (tenant-scoped, no secrets).
 */
export async function getIntegrationConnection(ctx: RequestContext, connectionId: string) {
    return runInTenantContext(ctx, async (db) => {
        const conn = await db.integrationConnection.findFirst({
            where: { id: connectionId, tenantId: ctx.tenantId },
            select: {
                id: true,
                provider: true,
                name: true,
                isEnabled: true,
                configJson: true,
                lastTestedAt: true,
                lastTestStatus: true,
                // H1-3 — credential health as observed by BACKGROUND syncs.
                // Distinct from lastTest*, which is the operator's Test button.
                authFailedAt: true,
                authFailureReason: true,
                createdAt: true,
                updatedAt: true,
            },
        });
        if (!conn) throw notFound('Integration connection not found');
        return conn;
    });
}

/**
 * ONE ENABLED HRIS CONNECTION PER TENANT. Refused here, at config time.
 *
 * ═══ WHAT TWO ENABLED HRIS CONNECTIONS DO ═══
 *
 * The departure reconcile in `usecases/hris-sync` is TENANT-scoped —
 * `{ tenantId, source: 'HRIS', status: { not: 'TERMINATED' },
 *    syncedAt: { lt: passStartedAt } }` — and it cannot be connection-scoped,
 * because `Employee` carries `externalId` and `source` and no `connectionId`
 * (`prisma/schema/personnel.prisma`).
 *
 * So two enabled HRIS connections on one tenant do not split the roster between
 * them. Each pass stamps ITS OWN people with a fresh `syncedAt` and then marks
 * everyone carrying an older stamp TERMINATED — which is the whole of the other
 * connection's population. `hris-sync-dispatch` fans out one job per enabled
 * connection with no per-tenant collapse, and `acquireSyncLock` is keyed on the
 * CONNECTION, so the two runs never contend for the lock that would have
 * serialised them. They simply alternate, and whichever commits last wins the
 * night.
 *
 * This is not cosmetic churn. TERMINATED is the status that makes an employee a
 * candidate for a real directory disable on the 05:00 leaver pass, so the
 * losing connection's ENTIRE roster becomes disable-eligible — every night, for
 * whichever half lost. The live shape is a BambooHR → Workday migration, which
 * is exactly the window in which an operator reads roster churn as migration
 * noise.
 *
 * ═══ WHY REFUSING IS THE FIX, NOT A STOPGAP ═══
 *
 * One authoritative HRIS per tenant is the product intent. The joiner design
 * writes an Entra-generated work email BACK to the HRIS, which needs a single
 * system of record to write into; a second authoritative roster is not a
 * feature this product is trying to have.
 *
 * REFUSED AT CONFIG TIME rather than collapsed in the dispatcher. Collapsing
 * would stop syncing one of the two while it still reads "Enabled" in the admin
 * UI — a connection that looks live and silently ingests nothing, which is a
 * worse failure than the one being fixed. Refusing at the moment an operator
 * asks for the second connection says so out loud and names the connection
 * holding the slot.
 *
 * ═══ WHAT THIS DOES AND DOES NOT REACH ═══
 *
 * It fires on ENABLING, not just on creating: an update whose resulting state
 * is enabled is checked the same way a create is. That matters because a
 * create-only guard would leave every tenant that ALREADY has two enabled HRIS
 * connections exactly as broken as before, silently.
 *
 * What it still cannot do is repair such a tenant on its own. Nothing here runs
 * unless somebody writes; a tenant nobody touches keeps alternating. What
 * changes is that the FIRST write to either connection now refuses and names the
 * other one, instead of succeeding and leaving the operator no wiser.
 *
 * DISABLING IS NEVER REFUSED, and that is the way out. `willBeEnabled === false`
 * returns immediately, and `removeIntegrationConnection` (the admin UI's
 * Disable button) is not gated at all — so an operator holding two enabled HRIS
 * connections can always disable one, after which every other write is
 * permitted again.
 */
async function assertSoleEnabledHrisConnection(
    db: PrismaTx,
    tenantId: string,
    args: { provider: string; willBeEnabled: boolean; selfId?: string },
): Promise<void> {
    // Ordered cheapest-first, and the first two arms are the ones that keep this
    // guard off every non-HRIS connection and every disabling write.
    if (!args.willBeEnabled) return;
    if (!isHrisProviderId(args.provider)) return;

    const holder = await db.integrationConnection.findFirst({
        where: {
            tenantId,
            provider: { in: [...HRIS_PROVIDERS] },
            isEnabled: true,
            // Excluded on the update path, so re-saving the connection that
            // already holds the slot is not refused by itself.
            ...(args.selfId ? { id: { not: args.selfId } } : {}),
        },
        select: { id: true, provider: true, name: true },
        // Oldest first so the message names the SAME connection on every
        // attempt, rather than whichever row the planner happened to return.
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
    if (!holder) return;

    throw conflict(
        `This tenant already has an enabled HRIS connection: "${holder.name}" (provider ${holder.provider}, ` +
            `id ${holder.id}). Only one HRIS connection can be enabled per tenant. The employee roster is ` +
            `reconciled per TENANT rather than per connection, so a second enabled HRIS connection would mark ` +
            `"${holder.name}"'s entire roster TERMINATED on its next nightly pass — and TERMINATED is what makes ` +
            `an employee a candidate for a directory disable. To migrate between HRIS vendors, disable ` +
            `"${holder.name}" first, then enable this one.`,
    );
}

/**
 * A stored credential stays with the host, and the customer account there, it
 * was saved for: a save or a Test that names another needs the credential typed
 * again. `reason` is what the form words in the reader's language
 * (`isStoredCredentialHostRefusal`).
 */
function storedCredentialHostChanged(field: string) {
    return badRequest(
        `Changing "${field}" points this connection at a different host or customer account, so ` +
            'the stored credential cannot be used with it. Re-enter the credential with this change.',
        { reason: STORED_CREDENTIAL_HOST_CHANGED, field },
    );
}

/**
 * Create or update an integration connection.
 * Secrets are encrypted before storage.
 */
/**
 * CONFIG KEYS ANOTHER USECASE OWNS (#5067).
 *
 * `legacyAccessMapping` is written only by the mapping save (with its version
 * history) and `legacyUsernameConvention` only by the convention adoption; both
 * update the column directly. The connection form round-trips `configJson` as
 * strings, so an Edit sent both back as "[object Object]", the wholesale
 * replace below stored that, and the next pull refused MAPPING_MISSING. So
 * this path never writes them: a request's values are dropped, and an update
 * keeps the stored ones.
 */
const USECASE_WRITTEN_CONFIG_KEYS: readonly string[] = [MAPPING_CONFIG_KEY, CONVENTION_CONFIG_KEY];

function withoutUsecaseWrittenKeys<T>(config: T): T {
    if (!config || typeof config !== 'object' || Array.isArray(config)) return config;
    const out = { ...(config as Record<string, unknown>) };
    for (const key of USECASE_WRITTEN_CONFIG_KEYS) delete out[key];
    return out as T;
}

function carryUsecaseWrittenKeys(stored: unknown, next: unknown): unknown {
    if (!stored || typeof stored !== 'object' || Array.isArray(stored)) return next;
    const kept: Record<string, unknown> = {};
    for (const key of USECASE_WRITTEN_CONFIG_KEYS) {
        if (key in (stored as Record<string, unknown>)) kept[key] = (stored as Record<string, unknown>)[key];
    }
    if (Object.keys(kept).length === 0) return next;
    return { ...((next as Record<string, unknown> | null) ?? {}), ...kept };
}

export async function upsertIntegrationConnection(
    ctx: RequestContext,
    input: {
        id?: string;
        provider: string;
        /**
         * Required on a create. Optional on an update (#5317): a stored label
         * is left alone, so an update that does not send it keeps it whatever
         * it holds.
         */
        name?: string;
        configJson?: Record<string, unknown>;
        secrets?: Record<string, unknown>;
        isEnabled?: boolean;
    }
) {
    if (!ctx.permissions?.canAdmin) throw forbidden('Admin only');

    // A name that IS sent is judged here as well as in the route's schema,
    // because this usecase has callers that never pass through that schema
    // (the A2A peer flow builds its connection's name). Owner decision
    // 2026-11-15 on #5317: control characters and lone surrogates are refused
    // with a 400; a stored label is never rewritten.
    if (input.name !== undefined) {
        if (input.name === '') throw badRequest('name is required');
        if (connectionNameHasInvalidCharacters(input.name)) {
            throw badRequest(
                'A connection name may not contain control characters or broken (unpaired) characters.',
                { reason: CONNECTION_NAME_INVALID_CHARACTERS },
            );
        }
    } else if (!input.id) {
        throw badRequest('name is required');
    }

    // Validate provider is registered
    const providerImpl = registry.getProvider(input.provider);
    if (!providerImpl) throw badRequest(`Unknown provider: ${input.provider}`);
    // The Anthropic workspace is offered only while the Managed Agents switch
    // is on for this workspace (#5964): the provider is always registered, so
    // the registry no longer answers that. Refused by name, before anything is
    // validated or written. An update cannot reach the connection under another
    // provider's name: the stored row's provider is checked below.
    if (input.provider === ANTHROPIC_WORKSPACE_PROVIDER) await assertManagedAgentsOn({ tenantId: ctx.tenantId });

    // Encrypt secrets if provided — VALIDATED FIRST.
    //
    // This used to encrypt whatever it was handed, four lines above the
    // comment below that calls validation "the boundary that stops the next
    // one being stored at all". The boundary only covered `configJson`, and
    // `mergeConnection` returns `{ ...config, ...secrets }`, so the unchecked
    // bag was a way around the checked one (#2843 finding 16).
    let secretEncrypted: string | undefined;
    /*
        Kept for the staleness comparison below (#5476), and the canonical form
        is the point. Comparing CIPHERTEXTS would report every save as a
        rotation, because sealing uses a fresh IV and the same plaintext
        encrypts differently every time.
    */
    let suppliedSecretCanonical: string | undefined;
    if (input.secrets && Object.keys(input.secrets).length > 0) {
        const validatedSecrets = validateProviderSecrets(input.provider, input.secrets, {
            configFields: providerImpl.configSchema.configFields ?? [],
            secretFields: providerImpl.configSchema.secretFields ?? [],
        });
        suppliedSecretCanonical = canonicalSecret(validatedSecrets);
        secretEncrypted = await sealTenantSecret(ctx.tenantId, JSON.stringify(validatedSecrets));
    }

    // Validate BEFORE anything is written. configJson was previously stored
    // verbatim, which is how a tenant-admin string reached a token POST carrying
    // client credentials (Workday), four credentialed calls (Okta) and an LDAPS
    // bind target (Active Directory). Each was fixed at its call site; this is
    // the boundary that stops the next one being stored at all.
    const validatedConfig = withoutUsecaseWrittenKeys(validateProviderConfig(input.provider, input.configJson));

    // ONE expression for the resulting enabled state, read by the HRIS guard AND
    // by both writes below — so the state the guard measures cannot drift from
    // the state the write produces.
    //
    // Note what `?? true` means on the UPDATE path: an update that OMITS
    // `isEnabled` RE-ENABLES a disabled connection. That request is an enable,
    // and the guard has to treat it as one.
    const willBeEnabled = input.isEnabled ?? true;

    const saved = await runInTenantContext(ctx, async (db) => {
        // Before anything is read: the count of enabled HRIS connections below
        // holds only against saves that have finished.
        if (willBeEnabled && isHrisProviderId(input.provider)) await lockHrisConnections(db, ctx.tenantId);

        if (input.id) {
            // Update existing
            const existing = await db.integrationConnection.findFirst({
                where: { id: input.id, tenantId: ctx.tenantId },
            });
            if (!existing) throw notFound('Connection not found');

            // The secrets and config above were validated against
            // `input.provider`, and the write below never changes the row's
            // provider. A caller naming another registered provider would store
            // values shaped for THAT provider on this connection (#5143), so a
            // mismatch is refused before anything is written — the same refusal
            // the Test path gives.
            if (existing.provider !== input.provider) {
                throw badRequest(
                    `This connection is a ${existing.provider} connection, not ${input.provider}. ` +
                        'A connection keeps the provider it was created with.',
                );
            }

            const nextConfig =
                input.configJson != null
                    ? carryUsecaseWrittenKeys(existing.configJson, validatedConfig)
                    : undefined;
            await assertMayChangeIdentityConnection(db, ctx, {
                connectionId: existing.id,
                fields: identityTrustChanges({
                    provider: existing.provider,
                    stored: existing,
                    willBeEnabled,
                    nextConfig,
                    suppliesCredential: secretEncrypted !== undefined,
                }),
            });

            // `existing.provider`, NOT `input.provider`. The update below writes
            // name / configJson / secrets / isEnabled and never `provider`, so
            // the row keeps the provider it was created with whatever the caller
            // passes. Reading the guard's provider off the INPUT would let
            // `{ id: <bamboohr connection>, provider: 'github' }` enable a second
            // HRIS connection without this guard ever looking at it.
            await assertSoleEnabledHrisConnection(db, ctx.tenantId, {
                provider: existing.provider,
                willBeEnabled,
                selfId: existing.id,
            });

            /**
             * A HOST CHANGE MAY NOT INHERIT THE OLD CREDENTIAL.
             *
             * `secretEncrypted` is preserved when the caller sends no secrets —
             * necessary, because the admin UI never gets the stored secret back
             * and so cannot resend it. But `configJson` is replaced on the same
             * request, so without this check an `admin.manage` holder could
             * move ONLY the destination host and keep the credential, and the
             * scheduled runner would then post the tenant's real integration
             * password to a host of their choosing. The allowlist does not stop
             * it: it answers "is this the vendor?", never "is this YOUR tenant
             * of the vendor?" — and a free personal developer instance passes.
             *
             * Refused rather than silently cleared. Clearing would leave a
             * connection that looks configured and fails at the next scheduled
             * run, and the operator would be debugging a credential they did
             * not knowingly drop. Re-entering it is one field, and it makes the
             * redirect an act somebody performed on purpose.
             */
            if (input.configJson != null && !secretEncrypted && existing.secretEncrypted) {
                const redirected = redirectsStoredCredential(
                    existing.provider,
                    (existing.configJson as Record<string, unknown>) ?? {},
                    validatedConfig,
                );
                if (redirected) throw storedCredentialHostChanged(redirected);
            }

            const updated = await db.integrationConnection.update({
                where: { id: input.id },
                data: {
                    // Absent means "keep the stored name" (#5317).
                    ...(input.name !== undefined ? { name: input.name } : {}),
                    configJson: nextConfig as Prisma.InputJsonValue | undefined,
                    ...(secretEncrypted ? { secretEncrypted } : {}),
                    isEnabled: willBeEnabled,
                },
            });

            // The rung and what was reviewed for it were decided about the
            // address the connection called until now.
            if (input.configJson != null) {
                await resetExternalWriteForNewAddress(db, ctx, existing, validatedConfig);
            }

            /*
                THE GATEWAY'S COPY IS NOW BEHIND — #5476, criterion 4.

                A posture connection's gateway credential provider is written by
                an operator and attached by name; rotating the credential here
                leaves the gateway holding the previous one, so every later scan
                benchmarks an account this tenant no longer has on record.

                Reported AFTER the update, inside the same transaction: a refused
                save reports nothing, and a reported rotation is one that
                committed. The previous credential is decrypted only to tell a
                real change from a re-save of the same value — an unreadable one
                is reported rather than assumed current.
            */
            const previousCredential = await (async (): Promise<StoredCredential> => {
                if (!existing.secretEncrypted) return { kind: 'none' };
                try {
                    return {
                        kind: 'readable',
                        canonical: canonicalSecret(
                            await decryptConnectionSecrets(ctx.tenantId, existing.secretEncrypted),
                        ),
                    };
                } catch {
                    return { kind: 'unreadable' };
                }
            })();
            const stalenessVerdict = providerStalenessVerdict({
                isPostureConnection: (POSTURE_CONNECTION_PROVIDERS as readonly string[]).includes(
                    existing.provider,
                ),
                suppliedCanonical: suppliedSecretCanonical,
                previous: previousCredential,
            });
            await reportPostureProviderStaleness(db, ctx, {
                verdict: stalenessVerdict,
                connectionId: updated.id,
                provider: existing.provider,
                ownerUserId: existing.ownerUserId ?? null,
            });

            await logEvent(db, ctx, {
                action: 'INTEGRATION_CONNECTION_UPDATED',
                entityType: 'IntegrationConnection',
                entityId: updated.id,
                detailsJson: {
                    category: 'entity_lifecycle',
                    entityName: 'IntegrationConnection',
                    operation: 'updated',
                    provider: input.provider,
                    // Names the weakening flags explicitly so the trail can
                    // answer "when did certificate verification stop?".
                    securityFlagsEnabled: enabledSecurityFlags(input.configJson),
                    summary: `Updated integration: ${updated.name}`,
                },
            });

            return updated;
        }

        // Create new
        await assertMayChangeIdentityConnection(db, ctx, {
            connectionId: null,
            fields: identityTrustChanges({
                provider: input.provider,
                stored: null,
                willBeEnabled,
                nextConfig: validatedConfig,
                suppliesCredential: secretEncrypted !== undefined,
            }),
        });
        await assertSoleEnabledHrisConnection(db, ctx.tenantId, {
            provider: input.provider,
            willBeEnabled,
        });

        const created = await db.integrationConnection.create({
            data: {
                tenantId: ctx.tenantId,
                provider: input.provider,
                // Checked present at the top: a create without a name is refused.
                name: input.name as string,
                configJson: validatedConfig as Prisma.InputJsonValue,
                secretEncrypted,
                isEnabled: willBeEnabled,
            },
        });

        await logEvent(db, ctx, {
            action: 'INTEGRATION_CONNECTION_CREATED',
            entityType: 'IntegrationConnection',
            entityId: created.id,
            detailsJson: {
                category: 'entity_lifecycle',
                entityName: 'IntegrationConnection',
                operation: 'created',
                provider: input.provider,
                securityFlagsEnabled: enabledSecurityFlags(input.configJson),
                    summary: `Created integration: ${input.name}`,
            },
        });

        return created;
    });

    // #4173 (owner decision 3 of 2026-11-25): a workspace that CONNECTS its
    // own Anthropic workspace no longer runs in Inflect's, so what Inflect
    // created for it there is cleaned up by recorded id (Step 5c's clean-up)
    // and its hosted opt-in is withdrawn. After the save has COMMITTED, and
    // never failing it: what the first attempt leaves stays OPEN and is
    // retried by the data-lifecycle job.
    if (saved.provider === ANTHROPIC_WORKSPACE_PROVIDER && saved.isEnabled) {
        // Lazily: the clean-up loads the Anthropic SDK seam, which no other
        // connection's save needs.
        const { cleanUpHostedOnOwnWorkspaceConnected } = await import('@/app-layer/usecases/hosted-managed-agents-own-workspace');
        await cleanUpHostedOnOwnWorkspaceConnected(ctx, saved.id);
    }
    return saved;
}

/**
 * Remove (soft-disable) an integration connection.
 */
export async function removeIntegrationConnection(ctx: RequestContext, connectionId: string) {
    if (!ctx.permissions?.canAdmin) throw forbidden('Admin only');

    const removed = await runInTenantContext(ctx, async (db) => {
        const existing = await db.integrationConnection.findFirst({
            where: { id: connectionId, tenantId: ctx.tenantId },
        });
        if (!existing) throw notFound('Connection not found');

        await db.integrationConnection.update({
            where: { id: connectionId },
            data: { isEnabled: false },
        });

        await logEvent(db, ctx, {
            action: 'INTEGRATION_CONNECTION_DISABLED',
            entityType: 'IntegrationConnection',
            entityId: connectionId,
            detailsJson: {
                category: 'entity_lifecycle',
                entityName: 'IntegrationConnection',
                // 'disabled', not 'deleted'. This usecase sets isEnabled=false —
                // it does not delete the row — and its own action name, its
                // summary and the UI all say "disabled". `operation` is the
                // STRUCTURED field, and Epic C.4 ships only detailsJson to the
                // audit stream while dropping free-text `details`, so the SIEM
                // read "deleted" while the only surface saying "disabled" was
                // the one no machine sees.
                operation: 'disabled',
                provider: existing.provider,
                summary: `Disabled integration: ${existing.name}`,
            },
        });

        return { ok: true as const, provider: existing.provider };
    });

    // STEP 5c (#4166): removing a customer's Anthropic workspace deletes what
    // Inflect created there — every session it recorded, kept ones included,
    // and its agents archived. After the disable has COMMITTED, and never
    // failing the removal: what the first attempt leaves is retried by the
    // data-lifecycle job with the disabled row's key, which stays.
    if (removed.provider === ANTHROPIC_WORKSPACE_PROVIDER) {
        // Lazily: the clean-up loads the Anthropic SDK seam, which no other
        // connection's removal needs.
        const { openConnectionRemovalCleanup } = await import('@/app-layer/usecases/managed-agents-cleanup');
        await openConnectionRemovalCleanup(ctx, connectionId);
    }
    return { ok: true };
}

// ─── Automation Execution ────────────────────────────────────────────

/**
 * Test a connection's credentials, using the STORED secrets when the caller
 * did not resend them.
 *
 * ═══ WHY THIS EXISTS: THE TEST BUTTON USED TO BREAK HEALTHY CONNECTIONS ═══
 *
 * The route called `validateConnection(body.configJson ?? {}, body.secrets ?? {})`
 * — the secrets from the REQUEST, never the ones on the row. Secrets are
 * deliberately never rendered back to the client (that is the whole point of
 * `secretFields`), so the admin UI cannot resend them and `body.secrets` is
 * empty for every saved connection. Every provider with `liveValidation: true`
 * and a required secret therefore reported "invalid" for a connection that was
 * working perfectly — and the route then PERSISTED that verdict as
 * `lastTestStatus: 'error'`, so a healthy connection was marked broken by the
 * act of testing it.
 *
 * That is worse than a cosmetic wrong answer: `lastTestStatus` is what an
 * operator reads when a sync looks wrong, so it pointed at the credential
 * every time the real cause was elsewhere.
 *
 * REQUEST SECRETS WIN over stored ones, because both cases are real: testing a
 * saved connection sends none (use what is stored), and rotating a credential
 * sends the new value before saving it (test what was typed). Merging per-key
 * rather than choosing one side means a provider with two secrets can have one
 * rotated and the other left alone. That merge is for the host the secrets were
 * saved for; a test of another host uses only what was typed.
 */
export async function testConnectionCredentials(
    ctx: RequestContext,
    input: { connectionId?: string; provider: string; configJson?: Record<string, unknown>; secrets?: Record<string, unknown> },
): Promise<ConnectionValidationResult> {
    const providerImpl = registry.getProvider(input.provider);
    if (!providerImpl) throw badRequest(`Unknown provider: ${input.provider}`);
    // As the save (#5964): no Test of the Anthropic workspace while the Managed
    // Agents switch is off, before any stored secret is read. A stored
    // connection of that provider cannot be tested under another name: the
    // row's provider is checked below.
    if (input.provider === ANTHROPIC_WORKSPACE_PROVIDER) await assertManagedAgentsOn({ tenantId: ctx.tenantId });

    let storedConfig: Record<string, unknown> = {};
    let secretEncrypted: string | null = null;
    if (input.connectionId) {
        const connection = await runInTenantContext(ctx, (db) =>
            db.integrationConnection.findFirst({
                where: { id: input.connectionId, tenantId: ctx.tenantId },
                // `provider` is selected so the caller's claim about it can be
                // CHECKED rather than trusted — see the refusal below.
                select: { provider: true, configJson: true, secretEncrypted: true },
            }),
        );
        if (!connection) throw notFound('Connection not found');

        // ═══ THE PROVIDER IS THE ROW'S, NOT THE CALLER'S ═══
        //
        // `providerImpl` is resolved from `input.provider`, and the secrets
        // come from the row. Without this check those are allowed to disagree:
        // a caller names any registered provider and this hands that provider's
        // client the decrypted secret bag of a connection belonging to a
        // different one. The bags are plain records, so a bind password lands
        // wherever the chosen provider sends its credential.
        if (connection.provider !== input.provider) {
            throw badRequest(
                `This connection is a ${connection.provider} connection, not ${input.provider}. ` +
                    'Testing it as a different provider would hand one integration\'s stored ' +
                    'credential to another integration\'s client.',
            );
        }

        storedConfig = (connection.configJson as Record<string, unknown>) ?? {};
        secretEncrypted = connection.secretEncrypted;
    }

    // The checks a save makes, on what this request CHANGES. A value equal to
    // the stored one was accepted when it was saved, and some stored keys are
    // written by other usecases, so resending the stored config is never refused.
    const sentConfig = input.configJson ?? {};
    validateProviderConfig(
        input.provider,
        Object.fromEntries(
            Object.entries(sentConfig).filter(
                ([key, value]) => JSON.stringify(value) !== JSON.stringify(storedConfig[key]),
            ),
        ),
    );
    const sentSecrets = validateProviderSecrets(input.provider, input.secrets, {
        configFields: providerImpl.configSchema.configFields ?? [],
        secretFields: providerImpl.configSchema.secretFields ?? [],
    });

    // ═══ A STORED SECRET IS TESTED ONLY AGAINST THE HOST IT WAS SAVED FOR ═══
    //
    // The save path's rule (`redirectsStoredCredential`), and it is asked
    // whether or not secrets were sent: a request that names another host and
    // ONE of the provider's secrets would otherwise have the rest filled in
    // from the row. So a test of another host uses what was typed and nothing
    // stored, and one with nothing typed is refused before anything is sent.
    const typedSecrets = Object.fromEntries(
        Object.entries(sentSecrets).filter(([, value]) => String(value ?? '').trim() !== ''),
    );
    const redirected = secretEncrypted
        ? redirectsStoredCredential(input.provider, storedConfig, sentConfig)
        : null;
    if (redirected && Object.keys(typedSecrets).length === 0) {
        throw storedCredentialHostChanged(redirected);
    }
    const storedSecrets = redirected ? {} : await decryptConnectionSecrets(ctx.tenantId, secretEncrypted);

    // A token exchange the Test makes may ROTATE the stored refresh token
    // (Workday, OrangeHRM). The rotated pair is written back onto the saved
    // connection, or the Test leaves it holding a dead one (#5194, #5195).
    // Only for the stored credential: a credential typed into the form is not
    // saved by testing it.
    const connectionId = input.connectionId;
    const testsStoredSecrets = connectionId !== undefined && Object.keys(sentSecrets).length === 0;
    const persistSecret = testsStoredSecrets
        ? async (patch: Record<string, unknown>) => {
              Object.assign(storedSecrets, patch);
              const sealed = await sealTenantSecret(ctx.tenantId, JSON.stringify(storedSecrets));
              await runInTenantContext(ctx, (db) =>
                  db.integrationConnection.update({
                      where: { id: connectionId },
                      data: { secretEncrypted: sealed },
                  }),
              );
          }
        : undefined;

    const result = await providerImpl.validateConnection(
        { ...storedConfig, ...sentConfig },
        redirected ? typedSecrets : { ...storedSecrets, ...sentSecrets },
        { persistSecret },
    );

    if (input.connectionId) {
        await updateConnectionTestStatus(ctx, input.connectionId, result.valid ? 'ok' : 'error');
    }
    return result;
}

/**
 * Decrypt the secrets for a connection. Used internally by execution logic.
 * @internal
 */
/**
 * A credential bag as ONE comparable string — #5476.
 *
 * Key order is normalised because two saves of the same credential can serialise
 * their keys differently and would otherwise read as a rotation. Values are
 * compared, never logged, and this string never leaves the function that
 * compares it.
 */
function canonicalSecret(secrets: Record<string, unknown>): string {
    return JSON.stringify(
        Object.keys(secrets)
            .sort()
            .map((k) => [k, secrets[k]]),
    );
}

async function decryptConnectionSecrets(
    tenantId: string,
    secretEncrypted: string | null,
): Promise<Record<string, unknown>> {
    if (!secretEncrypted) return {};
    try {
        return JSON.parse(await openTenantSecret(tenantId, secretEncrypted));
    } catch {
        logger.error('Failed to decrypt integration secrets', { component: 'integrations' });
        return {};
    }
}

/**
 * Run an automation check for a specific Control.
 * Resolves the Control's automationKey → provider → executes check → persists result.
 */
export async function runAutomationForControl(
    ctx: RequestContext,
    controlId: string,
    options: { triggeredBy?: 'scheduled' | 'manual' | 'webhook'; jobRunId?: string } = {}
) {
    const triggeredBy = options.triggeredBy ?? 'manual';

    return runInTenantContext(ctx, async (db) => {
        // 1. Fetch control + automationKey
        const control = await db.control.findFirst({
            where: { id: controlId, tenantId: ctx.tenantId, deletedAt: null },
            select: { id: true, automationKey: true, tenantId: true, name: true },
        });
        if (!control) throw notFound('Control not found');
        if (!control.automationKey) throw badRequest('Control has no automationKey');

        // 2. Resolve provider
        const resolution = registry.resolveByAutomationKey(control.automationKey);
        if (!resolution) throw badRequest(`No provider for automationKey: ${control.automationKey}`);

        const { provider, parsed } = resolution;
        if (!isScheduledCheckProvider(provider)) {
            throw badRequest(`Provider ${parsed.provider} does not support scheduled checks`);
        }

        // 3. Find active connection for this provider+tenant
        const connection = await db.integrationConnection.findFirst({
            where: {
                tenantId: ctx.tenantId,
                provider: parsed.provider,
                isEnabled: true,
            },
        });
        if (!connection) throw badRequest(`No active connection for provider: ${parsed.provider}`);

        // 4. Create PENDING execution record
        const execution = await db.integrationExecution.create({
            data: {
                tenantId: ctx.tenantId,
                connectionId: connection.id,
                provider: parsed.provider,
                automationKey: control.automationKey,
                controlId: control.id,
                status: 'RUNNING',
                triggeredBy,
                jobRunId: options.jobRunId,
            },
        });

        // 5. Execute check
        const startTime = Date.now();
        let result: CheckResult;

        try {
            const secrets = await decryptConnectionSecrets(ctx.tenantId, connection.secretEncrypted);
            result = await provider.runCheck({
                automationKey: control.automationKey,
                parsed,
                tenantId: ctx.tenantId,
                controlId: control.id,
                connectionConfig: {
                    ...(connection.configJson as Record<string, unknown>),
                    ...secrets,
                },
                triggeredBy,
                jobRunId: options.jobRunId,
            });
        } catch (err) {
            // Check execution failed at runtime
            const durationMs = Date.now() - startTime;
            const errorMessage = err instanceof Error ? err.message : String(err);

            await db.integrationExecution.update({
                where: { id: execution.id },
                data: {
                    status: 'ERROR',
                    errorMessage,
                    durationMs,
                    completedAt: new Date(),
                },
            });

            logger.error('Integration check execution error', {
                component: 'integrations',
                provider: parsed.provider,
                automationKey: control.automationKey,
                controlId: control.id,
                error: errorMessage,
            });

            return { execution: { ...execution, status: 'ERROR', errorMessage, durationMs } };
        }

        const durationMs = result.durationMs ?? (Date.now() - startTime);

        // 6. Persist result
        let evidenceId: string | undefined;

        // 7. Optionally create evidence
        if (result.status === 'PASSED' || result.status === 'FAILED') {
            const evidencePayload: EvidencePayload | null = provider.mapResultToEvidence(
                {
                    automationKey: control.automationKey,
                    parsed,
                    tenantId: ctx.tenantId,
                    controlId: control.id,
                    connectionConfig: {},
                    triggeredBy,
                },
                result
            );

            if (evidencePayload) {
                // The payload carries the provider's own text (repository and
                // branch names, change numbers, check names); it is sanitised
                // before it is stored. See `integrations/evidence-text`.
                const text = integrationEvidenceText(evidencePayload);
                const evidence = await db.evidence.create({
                    data: {
                        tenantId: ctx.tenantId,
                        // Integration EvidencePayload.type uses a wider vocabulary
                        // (DOCUMENT/SCREENSHOT/LOG/CONFIGURATION/REPORT) than the
                        // Prisma EvidenceType enum (FILE/LINK/TEXT). Integration-created
                        // evidence is always text-based content; map to TEXT.
                        type: EvidenceType.TEXT,
                        title: text.title,
                        content: text.content,
                        category: text.category,
                        status: 'APPROVED',
                    },
                });
                await db.evidenceControlLink.create({
                    data: {
                        tenantId: ctx.tenantId,
                        evidenceId: evidence.id,
                        controlId: control.id,
                        createdByUserId: ctx.userId ?? null,
                    },
                });
                evidenceId = evidence.id;
            }
        }

        // 8. Update execution with result
        await db.integrationExecution.update({
            where: { id: execution.id },
            data: {
                status: result.status,
                resultJson: result.details as Prisma.InputJsonValue,
                evidenceId,
                errorMessage: result.errorMessage,
                durationMs,
                completedAt: new Date(),
            },
        });

        logger.info('Integration check completed', {
            component: 'integrations',
            provider: parsed.provider,
            automationKey: control.automationKey,
            status: result.status,
            durationMs,
        });

        return {
            execution: {
                id: execution.id,
                status: result.status,
                summary: result.summary,
                durationMs,
                evidenceId,
            },
        };
    });
}

/**
 * P1 — run everything a CONNECTION can produce, on demand.
 *
 * The only run path today is `runAutomationForControl` (buried on control
 * pages). This surfaces a connection-level trigger: for identity providers it
 * runs the directory/account sync; for every provider it runs each control
 * wired to that provider's automation keys. Used by the "Sync now" action and
 * fired once on connect so a fresh connection produces a visible first result.
 */
export async function syncConnection(
    ctx: RequestContext,
    connectionId: string,
    options: { triggeredBy?: 'manual' | 'scheduled' } = {}
) {
    const triggeredBy = options.triggeredBy ?? 'manual';
    const connection = await runInTenantContext(ctx, (db) =>
        db.integrationConnection.findFirst({
            where: { id: connectionId, tenantId: ctx.tenantId, isEnabled: true },
            select: { id: true, provider: true, name: true },
        })
    );
    if (!connection) throw notFound('Connection not found or disabled');

    // Identity providers: run the directory sync (populates ConnectedIdentityAccount).
    //
    // `errorMessage` rides along when the sync recorded one (#4466). An ERROR or
    // PARTIAL sync returns normally rather than throwing, so without it the page
    // that pressed "Sync now" could say the directory read failed but not why —
    // and the reason is only otherwise on the execution row. It is the same
    // sentence the sync wrote there, served to the same admin.manage holder.
    let identity: { status: string; upserted: number; deprovisioned: number; errorMessage?: string } | null = null;
    if (IDENTITY_SYNC_PROVIDERS.has(connection.provider)) {
        const res = await runIdentitySync({ tenantId: ctx.tenantId, connectionId: connection.id });
        identity = {
            status: res.status,
            upserted: res.upserted,
            deprovisioned: res.deprovisioned,
            ...(res.errorMessage ? { errorMessage: res.errorMessage } : {}),
        };
    }

    /**
     * HRIS providers: run the roster sync (populates `Employee`).
     *
     * ═══ WHY THIS ARM HAD TO EXIST ═══
     *
     * Without it an HRIS connection matched NEITHER arm of this function — not
     * the identity branch above (`IDENTITY_SYNC_PROVIDERS` is directory
     * providers only) and not the control loop below (an HRIS provider wires no
     * `automationKey`, and OrangeHRM's `supportedChecks` is empty). So "Sync
     * now" returned `{identity: null, checks: [], counts: {total: 0}}` — a
     * SUCCESS response for a run that did nothing at all. A customer who had
     * just connected their HRIS saw a green result and an empty roster, and had
     * no way to tell that from a sync that ran and found nobody, until the next
     * 04:00 UTC pass.
     *
     * ═══ THROUGH THE JOB, NOT THE USECASE, AND THAT IS NOT A STYLE CHOICE ═══
     *
     * `runHrisSyncJob` takes the per-connection sync lock; `runHrisSync` does
     * not — the lock lives in the job (`jobs/hris-sync.ts`). Calling the usecase
     * directly from here would let a manual click run CONCURRENTLY with the
     * scheduled pass, and the two share `syncCursor` and `syncPassStartedAt`:
     * whichever completes first clears both and runs the departure reconcile
     * against its own `passStartedAt`, marking TERMINATED every employee the
     * other run has not reached yet. That is the wrongful-mass-termination
     * hazard, and the job's own docblock names a manual re-run as the way in.
     *
     * A contended click therefore returns SKIPPED rather than queueing or
     * racing, which is the honest answer: another run is already doing this.
     */
    let hris: { status: string; upserted: number; managersLinked: number; errorMessage?: string } | null = null;
    if (isHrisProviderId(connection.provider)) {
        const res = await runHrisSyncJob({ tenantId: ctx.tenantId, connectionId: connection.id });
        hris = {
            status: res.status,
            upserted: res.upserted,
            managersLinked: res.managersLinked,
            // Same reason as the identity arm above.
            ...(res.errorMessage ? { errorMessage: res.errorMessage } : {}),
        };
    }

    // Run every control wired to this provider's automation keys (`provider.check`).
    const controls = await runInTenantContext(ctx, (db) =>
        db.control.findMany({
            where: { tenantId: ctx.tenantId, deletedAt: null, automationKey: { startsWith: `${connection.provider}.` } },
            select: { id: true },
            take: 200,
        })
    );
    const checks: Array<{ controlId: string; status: string }> = [];
    for (const c of controls) {
        // guardrail-allow: n+1 — one bounded check run per wired control; each is
        // an independent execution with its own IntegrationExecution row.
        try {
            const r = await runAutomationForControl(ctx, c.id, { triggeredBy });
            checks.push({ controlId: c.id, status: r.execution?.status ?? 'ERROR' });
        } catch {
            checks.push({ controlId: c.id, status: 'ERROR' });
        }
    }

    return {
        connectionId: connection.id,
        provider: connection.provider,
        identity,
        hris,
        checks,
        counts: {
            total: checks.length,
            passed: checks.filter((c) => c.status === 'PASSED').length,
            failed: checks.filter((c) => c.status === 'FAILED').length,
            error: checks.filter((c) => c.status === 'ERROR').length,
        },
    };
}

// ─── Webhook Handling ────────────────────────────────────────────────

/**
 * Handle an incoming integration webhook event.
 * Persists the raw event, resolves the provider, and dispatches processing.
 */
export async function handleIncomingWebhook(
    tenantId: string | null,
    provider: string,
    payload: {
        eventType?: string;
        headers: Record<string, string>;
        body: unknown;
    }
) {
    const { prisma } = await import('@/lib/prisma');

    // 1. Persist raw event
    const event = await prisma.integrationWebhookEvent.create({
        data: {
            tenantId,
            provider,
            eventType: payload.eventType,
            payloadJson: payload.body as object,
            headersJson: payload.headers as object,
            status: 'received',
        },
    });

    // 2. Resolve webhook handler
    const webhookProvider = registry.getWebhookProvider(provider);
    if (!webhookProvider) {
        await prisma.integrationWebhookEvent.update({
            where: { id: event.id },
            data: { status: 'ignored', errorMessage: `No handler for provider: ${provider}` },
        });
        return { eventId: event.id, status: 'ignored' as const };
    }

    // 3. Process (in a try/catch to ensure event status is updated)
    try {
        // For now, mark as processed — real webhook handling comes in a later prompt
        await prisma.integrationWebhookEvent.update({
            where: { id: event.id },
            data: { status: 'processed', processedAt: new Date() },
        });

        return { eventId: event.id, status: 'processed' as const };
    } catch (err) {
        const errorMessage = err instanceof Error ? err.message : String(err);
        await prisma.integrationWebhookEvent.update({
            where: { id: event.id },
            data: { status: 'error', errorMessage },
        });
        return { eventId: event.id, status: 'error' as const, errorMessage };
    }
}

// ─── Execution History ───────────────────────────────────────────────

/**
 * List recent executions for a control.
 */
export async function listExecutionsForControl(
    ctx: RequestContext,
    controlId: string,
    options: { limit?: number } = {}
) {
    return runInTenantContext(ctx, (db) =>
        db.integrationExecution.findMany({
            where: { tenantId: ctx.tenantId, controlId },
            select: {
                id: true,
                provider: true,
                automationKey: true,
                status: true,
                resultJson: true,
                evidenceId: true,
                durationMs: true,
                triggeredBy: true,
                errorMessage: true,
                executedAt: true,
                completedAt: true,
            },
            orderBy: { executedAt: 'desc' },
            take: options.limit ?? 20,
        })
    );
}

/**
 * R3-P1 — tenant-wide automated-check history (IntegrationExecution across the
 * whole tenant, not scoped to a single control). Backs the "Automated checks"
 * view on the unified /tests surface, so "show me all my control testing" has
 * ONE place instead of the checks being visible only per-control. Carries the
 * control ref so each check row names the control it exercised.
 */
export async function listAllControlChecks(
    ctx: RequestContext,
    options: { limit?: number } = {}
) {
    return runInTenantContext(ctx, (db) =>
        db.integrationExecution.findMany({
            where: {
                tenantId: ctx.tenantId,
                // NEITHER JML PASS IS A CONTROL CHECK. Both produce no evidence
                // and attest nothing — they are lifecycle actions that happen to
                // be stored in the same table — so listing either here would
                // misdescribe it to whoever reads this page.
                //
                // It is also the narrower choice on access: this list is
                // reachable with `controls.view`, while every leaver and joiner
                // surface is gated at OWNER (`admin.tenant_lifecycle`). Excluding
                // them keeps where-we-store-a row from quietly deciding
                // who-can-see-it — and the joiner's rows name which of a
                // customer's people the product would CREATE an account for, and
                // under what address, which is the same class of authority.
                //
                // AT THE QUERY, AND AS AN `AND` OF TWO `not`s RATHER THAN A
                // CALLER-SIDE FILTER. One `automationKey` key cannot carry two
                // `not`s, and pushing either exclusion into the route or the page
                // would let the next caller of this usecase reintroduce the
                // exposure without touching anything that looks
                // security-relevant. The joiner suffix was missed when #2687 gave
                // the joiner a runtime: until then no `.joiner_pass` row existed,
                // so this query was right by accident rather than by
                // construction.
                //
                // The AGENTIC passes (#3670) are excluded for the same two
                // reasons, by provider rather than by key so the next agentic
                // pass inherits the exclusion: the owner-orphan pass and the
                // credential-hygiene pass are lifecycle actions, not control
                // checks, and their rows name agents, owners and credentials
                // behind `admin.tenant_lifecycle`, not `controls.view`.
                AND: [
                    { automationKey: { not: { endsWith: LEAVER_PASS_AUTOMATION_SUFFIX } } },
                    { automationKey: { not: { endsWith: JOINER_PASS_AUTOMATION_SUFFIX } } },
                    { provider: { not: AGENTIC_PASS_PROVIDER } },
                ],
            },
            select: {
                id: true,
                provider: true,
                automationKey: true,
                status: true,
                controlId: true,
                triggeredBy: true,
                errorMessage: true,
                executedAt: true,
                control: { select: { id: true, name: true, code: true } },
            },
            orderBy: { executedAt: 'desc' },
            take: options.limit ?? 200,
        })
    );
}

/**
 * P1 — list a CONNECTION's check executions (independent of any control).
 * Powers the per-connection outcome view so a connector's value doesn't
 * depend on which controls happen to be wired to it.
 */
/**
 * The few facts a connection's own page needs to name it (#4870): its name,
 * its provider, whether it is enabled and who answers for it.
 *
 * The page used to take its title from the first check run's provider, so it
 * named no connection at all until one had run, and never the connection's
 * own name, which is what tells two Okta connections apart. Its owner card
 * downloaded every connection in the workspace to learn one connection's
 * provider. No configuration and no secret: those stay on the list read.
 */
export async function getConnectionHeader(ctx: RequestContext, connectionId: string) {
    const connection = await runInTenantContext(ctx, (db) =>
        db.integrationConnection.findFirst({
            where: { tenantId: ctx.tenantId, id: connectionId },
            select: { id: true, name: true, provider: true, isEnabled: true, ownerUserId: true },
        }),
    );
    if (!connection) throw notFound('This connection no longer exists in this workspace.');
    return connection;
}

export async function listExecutionsForConnection(
    ctx: RequestContext,
    connectionId: string,
    options: { limit?: number } = {}
) {
    return runInTenantContext(ctx, (db) =>
        db.integrationExecution.findMany({
            where: { tenantId: ctx.tenantId, connectionId },
            select: {
                id: true,
                provider: true,
                automationKey: true,
                controlId: true,
                status: true,
                resultJson: true,
                evidenceId: true,
                durationMs: true,
                triggeredBy: true,
                errorMessage: true,
                executedAt: true,
                completedAt: true,
            },
            orderBy: { executedAt: 'desc' },
            take: options.limit ?? 50,
        })
    );
}

/**
 * The NEWEST execution of one kind on one connection, read on its own (#5313,
 * item 10).
 *
 * The reconciliation queue and the legacy runs card used to find "the latest
 * match run" by filtering the 50 newest rows `listExecutionsForConnection`
 * returns. A connection whose last match run had been followed by 50 pulls,
 * syncs or other runs therefore read as never matched, and its queue as
 * having nothing to review. Ask for the kind, and the answer does not depend
 * on how busy the connection has been since.
 *
 * One bounded row: `findFirst`, newest `executedAt` first, `id` breaking a tie
 * so the same rows always give the same answer. `status` narrows to one
 * outcome when the caller needs it (the queue reads PASSED runs only). `null`
 * means no such run exists on this connection in this tenant.
 */
export async function getLatestExecutionForConnection(
    ctx: RequestContext,
    connectionId: string,
    automationKey: string,
    options: { status?: IntegrationExecutionStatus } = {}
) {
    return runInTenantContext(ctx, (db) =>
        db.integrationExecution.findFirst({
            where: {
                tenantId: ctx.tenantId,
                connectionId,
                automationKey,
                ...(options.status ? { status: options.status } : {}),
            },
            select: {
                id: true,
                provider: true,
                automationKey: true,
                controlId: true,
                status: true,
                errorMessage: true,
                triggeredBy: true,
                executedAt: true,
                completedAt: true,
            },
            orderBy: [{ executedAt: 'desc' }, { id: 'desc' }],
        })
    );
}

/**
 * P1 — browse the identity accounts synced from Okta / Google Workspace.
 * Gives ConnectedIdentityAccount a roster surface (like Personnel/Devices) so
 * a directory sync produces something visible + the CONNECTED_APP access
 * review can be pre-checked instead of throwing on empty.
 *
 * SEARCH IS WHAT MAKES THE `take` BELOW A PAGE SIZE RATHER THAN A REACHABILITY
 * LIMIT (#2418). The roster is not bounded per tenant — a sync stores up to
 * 5000 accounts per connection — so before `q` existed, an account sorting
 * past row 500 could not be reached from the admin page at all, and that page
 * is where an operator marks an account never-offboard. Filtering in SQL, not
 * over the already-cut page, is the whole point: a client-side filter of a
 * truncated list can only hide rows, never reveal the ones that were cut.
 *
 * BOTH FILTERS ARE OPT-IN, AND THAT IS LOAD-BEARING. Called with no options
 * this returns exactly what it always returned, because the access-reviews
 * directory gate reads this route unfiltered and infers "nothing synced" from
 * a short page. Under a filter a short page means "the matches fit" — it says
 * nothing about the directory — so a caller that passes `q` or `provider` must
 * never feed the result to that comparison. See src/lib/identity-roster.ts.
 */
export async function listConnectedAccounts(
    ctx: RequestContext,
    options: { provider?: string; q?: string; limit?: number } = {}
) {
    // Clamped, not rejected — see IDENTITY_ROSTER_SEARCH_MAX_LENGTH. An
    // all-whitespace term is no term at all, and must not collapse the roster
    // to the rows whose email happens to contain a space.
    const q = options.q?.trim().slice(0, IDENTITY_ROSTER_SEARCH_MAX_LENGTH) ?? '';
    return runInTenantContext(ctx, (db) =>
        db.connectedIdentityAccount.findMany({
            where: {
                tenantId: ctx.tenantId,
                ...(options.provider ? { provider: options.provider } : {}),
                // NESTED INSIDE THE SAME OBJECT AS `tenantId`, so Prisma ANDs
                // the whole disjunction with the tenant scope rather than
                // beside it. A top-level sibling `OR:` here would still be
                // ANDed, but the row-level policy is what actually holds the
                // boundary (`runInTenantContext`); this keeps the query itself
                // readable as "this tenant, matching any of these fields".
                //
                // `externalUserId` is searched but never rendered: it is the
                // id an operator copies out of the provider's own console
                // (an Entra object id, an Okta user id), and pasting it is the
                // most precise way to reach ONE row when two connections carry
                // the same human under the same email.
                ...(q
                    ? {
                          OR: [
                              { email: { contains: q, mode: 'insensitive' as const } },
                              { displayName: { contains: q, mode: 'insensitive' as const } },
                              { externalUserId: { contains: q, mode: 'insensitive' as const } },
                          ],
                      }
                    : {}),
            },
            select: {
                id: true,
                provider: true,
                email: true,
                displayName: true,
                status: true,
                isAdmin: true,
                mfaEnrolled: true,
                // SELECTED FOR A COMPARISON, NOT FOR THE WIRE. `matchesSelf`
                // weighs both the directory id and the email, because an
                // account is known by an objectGUID, a DN or a
                // userPrincipalName depending on who names it. The field is
                // destructured away before the row is returned, so the rule
                // above — searched but never rendered — still holds.
                externalUserId: true,
                // The break-glass flag and its reason. Added as FIELDS on each
                // row — the response SHAPE is unchanged, still `{ accounts: [] }`
                // — which matters because the access-review page consumes this
                // endpoint through a broken `Array.isArray` check that currently
                // fails open (see the task filed for it). Adding fields cannot
                // disturb that; changing the shape would.
                isProtected: true,
                protectionReason: true,
                lastActiveAt: true,
                syncedAt: true,
                // WHICH DIRECTORY OBSERVED THIS ACCOUNT. Two connections for
                // one provider is a supported configuration —
                // IntegrationConnection is unique on (tenantId, provider,
                // NAME) and the account key is
                // (tenantId, connectionId, externalUserId) — so ONE human can
                // legitimately hold two rows here, carrying the same provider,
                // the same email and the same display name.
                //
                // `isProtected` is per ROW, and IdentityAccountLink is
                // deliberately not unique on employeeId, so each of those rows
                // links and is decided on separately. Without this field the
                // roster renders them as two identical lines and an operator
                // protecting "the account" cannot tell which one they just
                // protected, or that there is a second.
                //
                // Scalar, and the name FLATTENED below, for the same reason
                // `identityLink` is: fields are safe to add here, a nested
                // object on every row is a shape change.
                connectionId: true,
                connection: { select: { name: true } },
                // Presence only. `connectedAccountId` carries a field-level
                // @unique on the link side, so this is one row or none — a
                // relation select, not an N+1.
                identityLink: { select: { id: true } },
            },
            orderBy: [{ provider: 'asc' }, { email: 'asc' }],
            // Capped, with no `truncated` flag on the wire — so a caller can
            // read PRESENCE off this list but never ABSENCE. The constant is
            // shared with the access-reviews directory gate, which compares
            // the row count against it before it dares call a provider
            // unsynced. See src/lib/identity-roster.ts.
            //
            // Unchanged by `q` / `provider` ON PURPOSE: the cap applies to the
            // MATCHES, which is what makes a full page under a search mean
            // "narrow further" rather than "this is everything".
            take: options.limit ?? IDENTITY_ROSTER_PAGE_SIZE,
        }).then(async (rows) => {
            const reasons = await latestUnresolvedReasons(db, ctx.tenantId);
            // What WE last did to these accounts, for rows the mirror has not
            // re-observed since. See the helper for why this is a read-side
            // join and not a second writer of the mirror.
            const linkIds = rows
                .map((r) => r.identityLink?.id)
                .filter((id): id is string => typeof id === 'string');
            const writes =
                linkIds.length === 0
                    ? new Map<string, LatestWrite>()
                    : await latestSettledWritesByLink(db, ctx.tenantId, linkIds);
            // FLATTENED to scalar fields. Both relation objects are stripped
            // because this response is consumed by the access-review page
            // through an `Array.isArray` check that fails open — the docblock
            // above says adding FIELDS is safe and changing the SHAPE is not,
            // and a nested object on every row is closer to the second.
            // ── Which row is the one this integration authenticates AS (#2881 f54) ──
            //
            // The AD self-lockout rail refuses to disable the account the
            // connection binds as, and that refusal is the product's own
            // protection. In production it was invisible: 0 of 37 accounts
            // carried `isProtected`, and the page offering a protect button
            // gave no indication of which row most needed it — neither
            // connection stores `bindDN` in `configJson`, so an operator has no
            // way to know which of 26 AD rows is the service account.
            //
            // DERIVED THROUGH THE RAIL'S OWN FUNCTIONS, never re-implemented.
            // `selfAccountIdsFromConnection` is what the writer factory hands
            // the snapshot reader, and `matchesSelf` is what rail 0a asks. So
            // the badge agrees with the refusal by construction: a marked row
            // WILL be refused, and an unmarked roster means the rail cannot
            // recognise its own account — which is itself the finding, made
            // visible instead of latent.
            //
            // Socket-free, and bounded by the number of CONNECTIONS rather than
            // accounts: one read of the connections already referenced by this
            // page, not one per row.
            const connectionIds = [...new Set(rows.map((r) => r.connectionId))];
            const selfIdsByConnection = new Map<string, readonly string[]>();
            if (connectionIds.length > 0) {
                const conns = await db.integrationConnection.findMany({
                    where: { id: { in: connectionIds }, tenantId: ctx.tenantId },
                    select: { id: true, configJson: true, secretEncrypted: true },
                });
                for (const c of conns) {
                    selfIdsByConnection.set(c.id, await selfAccountIdsFromConnection(ctx.tenantId, c));
                }
            }

            return rows.map(({ identityLink, connection, externalUserId, ...account }) => {
                const write = identityLink ? (writes.get(identityLink.id) ?? null) : null;
                return {
                    ...account,
                    // The operator-legible half of `connectionId`, which is a cuid.
                    // Flattened rather than passed through as `connection: { name }`
                    // — see the select above and the docblock on this usecase.
                    connectionName: connection.name,
                    // A FIELD, like `isProtected` beside it — the response
                    // shape stays `{ accounts: [...] }` for the access-review
                    // gate that reads this body through a tolerant check.
                    isSelfAccount: matchesSelf(
                        { externalUserId, email: account.email },
                        selfIdsByConnection.get(account.connectionId),
                    ),
                    linked: identityLink !== null,
                    // Only meaningful when unlinked. A linked account carries no
                    // reason, rather than a stale one from before it linked.
                    unlinkedReason: identityLink === null ? (reasons.get(account.id) ?? null) : null,
                    // ── The write this page could not see (#2480) ──
                    //
                    // FOUR SCALARS, not a nested `lastWrite` object, for the same
                    // reason everything else here is flattened: the access-review
                    // gate reads this body through a tolerant check and new sibling
                    // fields cannot disturb it.
                    //
                    // `lastWriteOutcome` travels WITH the action and is not
                    // optional. FAILED is a positive claim that the directory is
                    // UNCHANGED, REVERTED means re-enabled, and INDETERMINATE means
                    // settled-but-unknown. Rendering any of those as "disabled"
                    // would be a worse lie than the staleness this fixes.
                    lastWriteAction: write?.action ?? null,
                    lastWriteOutcome: write?.outcome ?? null,
                    lastWriteAt: write?.settledAt ?? null,
                    // The comparison the caller must not re-derive: a write is only
                    // news if the mirror has NOT re-observed the account since. Once
                    // the next sync lands, `status` is authoritative again and this
                    // goes quiet on its own.
                    writeNewerThanSync:
                        write !== null &&
                        (account.syncedAt === null || write.settledAt > account.syncedAt),
                };
            });
        })
    );
}

interface LatestWrite {
    action: string;
    outcome: string;
    settledAt: Date;
}

/**
 * What WE last did to each account, keyed by link id — the fact the roster had
 * and did not read (#2480).
 *
 * WHY THIS IS A READ-SIDE JOIN AND NOT A MIRROR WRITE. `ConnectedIdentityAccount`
 * records what the DIRECTORY said at last observation, and it has exactly three
 * writers (`identity-sync` twice, `identity-account-protection` once). None is
 * the disable path, and that is deliberate: making the disable write `SUSPENDED`
 * would have the mirror assert an observation it never made, and if Azure AD
 * Connect or an administrator reverted the change the mirror would then be
 * confidently wrong in the other direction. The staleness is not the bug. The bug
 * was that the page had this row one join away and never asked.
 *
 * SETTLED ONLY. An unsettled row is a write still in flight or stranded
 * INDETERMINATE-and-unreconciled; neither is something to render as a completed
 * action beside a status.
 *
 * THE CAP TRUNCATES IN THE SAFE DIRECTION, which is the property to preserve if
 * anyone tunes it. Ordering globally by `settledAt desc` and taking a page's
 * worth means a link whose latest write falls outside the cap simply shows the
 * mirror alone — today's behaviour. It can never surface an OLDER write as the
 * latest, because anything older sorts below something newer that is already in.
 *
 * `detail` IS NOT SELECTED, on purpose: it is on the Epic B encryption manifest,
 * so selecting it decrypts per row and puts free text naming a person on the
 * wire. `priorStateJson` and `externalUserId` stay off for the same class of
 * reason — the roster deliberately searches `externalUserId` and never renders it.
 *
 * LIMITATION, stated rather than papered over: `IdentityWriteJournal.linkId` is
 * nullable (`ON DELETE SET NULL`) so the journal outlives an employee deletion.
 * Such a row cannot join here — but an account whose link is gone already renders
 * as unlinked on this page, and a leaver disable always carries the link because
 * `beginWrite` requires it.
 */
async function latestSettledWritesByLink(
    db: PrismaTx,
    tenantId: string,
    linkIds: string[],
): Promise<Map<string, LatestWrite>> {
    const rows = await db.identityWriteJournal.findMany({
        // `tenantId` beside the RLS policy, matching every other journal read.
        where: { tenantId, linkId: { in: linkIds }, settledAt: { not: null } },
        orderBy: [{ settledAt: 'desc' }, { attemptedAt: 'desc' }],
        take: IDENTITY_ROSTER_PAGE_SIZE,
        select: { linkId: true, action: true, outcome: true, settledAt: true },
    });

    const out = new Map<string, LatestWrite>();
    for (const r of rows) {
        // First win per link — the order above makes the first row the latest.
        if (r.linkId && r.settledAt && !out.has(r.linkId)) {
            out.set(r.linkId, { action: r.action, outcome: r.outcome, settledAt: r.settledAt });
        }
    }
    return out;
}

/**
 * Why the last reconcile could not link each account, keyed by account id.
 *
 * WHY THIS READS AN EXECUTION ROW RATHER THAN RECOMPUTING. The reconciler is the
 * only thing that knows WHY — it holds the employee roster and the ambiguity
 * rules at the moment it ran — and it persists that verdict on the sync's own
 * IntegrationExecution row. Recomputing here would be a second implementation of
 * the matching rules, free to drift from the one that actually decides.
 *
 * The corollary is that this is a SNAPSHOT, and the caller must treat it as one:
 * `linked` is read live from the relation and is authoritative; the reason is
 * from the last sync and is only offered for accounts that are still unlinked.
 *
 * An absent reason is not "no problem" — it is "the last reconcile did not name
 * this one", which happens when the sample hit MAX_UNRESOLVED_REPORTED. The
 * caller renders that as unknown, never as fine.
 */
async function latestUnresolvedReasons(
    db: PrismaTx,
    tenantId: string,
): Promise<Map<string, string>> {
    const rows = await db.integrationExecution.findMany({
        where: { tenantId, automationKey: { endsWith: '.sync' } },
        select: { automationKey: true, resultJson: true, executedAt: true },
        orderBy: { executedAt: 'desc' },
        // Bounded, and deliberately more than one: the map is built across
        // providers, and each provider's latest sync is a different row.
        take: 20,
    });

    const seenProvider = new Set<string>();
    const out = new Map<string, string>();
    for (const row of rows) {
        // Only the MOST RECENT sync per provider contributes. An older one
        // would resurrect a reason for an account that has since linked.
        if (seenProvider.has(row.automationKey)) continue;
        seenProvider.add(row.automationKey);

        const result = row.resultJson;
        if (result === null || typeof result !== 'object' || Array.isArray(result)) continue;
        const reconcile = (result as Record<string, unknown>).linkReconcile;
        if (reconcile === null || typeof reconcile !== 'object' || Array.isArray(reconcile)) continue;
        const unresolved = (reconcile as Record<string, unknown>).unresolved;
        if (!Array.isArray(unresolved)) continue;

        for (const entry of unresolved) {
            if (entry === null || typeof entry !== 'object') continue;
            const { connectedAccountId, reason } = entry as Record<string, unknown>;
            if (typeof connectedAccountId === 'string' && typeof reason === 'string') {
                out.set(connectedAccountId, reason);
            }
        }
    }
    return out;
}

/**
 * List all automation keys available in the registry.
 * Used by the UI to populate control automationKey dropdowns.
 */
export function listAvailableAutomationKeys(): string[] {
    return registry.listAllAutomationKeys();
}

/**
 * List all registered integration providers with their metadata.
 * Used by the admin UI to show available integrations.
 */
// P3 — connector categories for the grouped Integrations hub. Central map so
// the grouping lives in one place (the OTHER `IntegrationBundle.type` taxonomy
// isn't exposed to this registry).
const PROVIDER_CATEGORY: Record<string, string> = {
    okta: 'identity',
    'google-workspace': 'identity',
    'entra-id': 'identity',
    'active-directory': 'identity',
    'aws-posture': 'cloud',
    'azure-posture': 'cloud',
    'gcp-posture': 'cloud',
    github: 'scm',
    bamboohr: 'hris',
    workday: 'hris',
    // #2548. Categorised rather than left to fall to
    // `other`: the hub groups by category, and an HRIS connector sitting in the
    // catch-all bucket is harder to recognise as one, not easier to ignore.
    orangehrm: 'hris',
    // Step 1c. A category of its own rather than `identity`: those four are
    // DIRECTORIES we read accounts from, and a legacy application is the opposite
    // end of the problem — a system with its own access table and no directory
    // behind it. Grouping them would tell an operator these connectors do the same
    // job, and the whole premise of the recertification roadmap is that they do not.
    'legacy-mcp': 'legacy',
    sharepoint: 'document',
    personnel: 'internal',
    device: 'internal',
    training: 'internal',
};

export function listAvailableProviders() {
    return registry.listProviders().map(describeProvider);
}

/**
 * The providers THIS workspace may connect (#5964): every registered one,
 * except the Anthropic workspace while the Managed Agents switch is off for
 * it. The integrations page offers the card only for a provider listed here,
 * so off hides the card. The connection itself is kept, and the page does not
 * list a card-owned provider's connections anywhere else.
 */
export async function listAvailableProvidersFor(ctx: RequestContext) {
    const managedAgentsOn = await managedAgentsOnFor({ tenantId: ctx.tenantId });
    return listAvailableProviders().filter((p) => p.id !== ANTHROPIC_WORKSPACE_PROVIDER || managedAgentsOn);
}

function describeProvider(p: ReturnType<typeof registry.listProviders>[number]) {
    return ({
        id: p.id,
        displayName: p.displayName,
        description: p.description,
        supportedChecks: p.supportedChecks,
        configSchema: p.configSchema,
        // P2 — setup guidance + honest test-validation kind.
        setupGuide: p.setupGuide,
        liveValidation: p.liveValidation ?? false,
        // P3 — hub category (identity / cloud / scm / hris / document / internal).
        category: PROVIDER_CATEGORY[p.id] ?? 'other',
    });
}

/**
 * Update a connection's test status.
 * Used by the route handler after validating a connection.
 */
export async function updateConnectionTestStatus(
    ctx: RequestContext,
    connectionId: string,
    status: string
) {
    return runInTenantContext(ctx, (db) =>
        db.integrationConnection.updateMany({
            where: { id: connectionId, tenantId: ctx.tenantId },
            data: {
                lastTestedAt: new Date(),
                lastTestStatus: status,
            },
        })
    );
}

// ─── Diagnostics ─────────────────────────────────────────────────────

/**
 * Get integration diagnostics for a tenant.
 * Returns recent executions, webhook events, and error counts.
 * Admin-only. Secrets never included.
 */
export async function getIntegrationDiagnostics(ctx: RequestContext) {
    return runInTenantContext(ctx, async (db) => {
        const dayAgo = new Date(Date.now() - 24 * 60 * 60 * 1000);

        const [recentExecutions, recentWebhooks, errorCount24h] = await Promise.all([
            db.integrationExecution.findMany({
                where: { tenantId: ctx.tenantId },
                select: {
                    id: true,
                    provider: true,
                    automationKey: true,
                    status: true,
                    triggeredBy: true,
                    errorMessage: true,
                    durationMs: true,
                    executedAt: true,
                    completedAt: true,
                },
                orderBy: { executedAt: 'desc' },
                take: 10,
            }),
            db.integrationWebhookEvent.findMany({
                where: { tenantId: ctx.tenantId },
                select: {
                    id: true,
                    provider: true,
                    eventType: true,
                    status: true,
                    errorMessage: true,
                    createdAt: true,
                    processedAt: true,
                },
                orderBy: { createdAt: 'desc' },
                take: 10,
            }),
            db.integrationExecution.count({
                where: {
                    tenantId: ctx.tenantId,
                    status: 'ERROR',
                    executedAt: { gte: dayAgo },
                },
            }),
        ]);

        return {
            recentExecutions,
            recentWebhooks,
            errorCount24h,
            generatedAt: new Date().toISOString(),
        };
    });
}

/**
 * GAP-3 — per-connection freshness for the admin integrations-health view.
 *
 * For every ENABLED connection, the seconds since its last SUCCESSFUL
 * IntegrationExecution or passed connection test. A connection whose collector
 * has silently died, that keeps failing, or that has never once succeeded
 * surfaces as `isStale`. Bounded queries (enabled connections + a grouped
 * max-per-connection over the successful statuses + one over any status for
 * `lastRunAt`); never a per-connection query in a loop.
 *
 * Freshness counts successes only (owner decision 2026-10-30, #4581 D). It
 * used to count a run of ANY status, so a connection whose nightly runs all
 * errored on a revoked credential read Fresh, and only Last success showed it.
 * A failed run is still reported, as `lastRunAt`; it just no longer vouches for
 * the connection.
 *
 * WHAT COUNTS AS A SUCCESS is provider-dependent, and the split is deliberate:
 * cloud-posture providers (`isPostureProvider`) count PASSED **or** FAILED,
 * because a posture benchmark that reaches the account and finds a gap
 * persists FAILED — a successful collection with an unwelcome answer, which
 * is exactly the distinction the collectors already encode when they
 * `clearAuthFailure` on FAILED as well as PASSED. Every other provider counts
 * PASSED only: github and servicenow emit FAILED for "found a gap" too, but a
 * genuinely broken one of those is the commoner cause, and widening fleet-wide
 * would let a dead connector read "collected" for up to 48 h longer than it
 * should. See `integrations/posture-providers.ts`.
 *
 * The DB-backed OTel gauge `integration.connection.freshness_seconds`
 * (src/lib/observability/connection-freshness.ts) reports the same signal
 * platform-wide for alerting; this is the tenant-scoped, on-demand view, and
 * the two share the provider predicate so they cannot drift.
 */
export async function getConnectionsHealth(ctx: RequestContext) {
    return runInTenantContext(ctx, async (db) => {
        const connections = await db.integrationConnection.findMany({
            where: { tenantId: ctx.tenantId, isEnabled: true },
            select: {
                id: true, provider: true, name: true, createdAt: true,
                lastTestedAt: true, lastTestStatus: true,
                // #4389 — a connection whose sync has nobody to run as. Read
                // from the CONNECTION, not from executions: a connection in
                // this state produces no execution rows at all, which is
                // exactly why it was invisible.
                syncBlockedAt: true, syncBlockedReason: true,
            },
            orderBy: [{ provider: 'asc' }, { name: 'asc' }],
            take: 500,
        });

        const now = Date.now();
        if (connections.length === 0) {
            return { connections: [], staleThresholdSeconds: CONNECTION_STALE_AFTER_SECONDS, generatedAt: new Date(now).toISOString() };
        }

        const connIds = connections.map((c) => c.id);
        // Latest SUCCESSFUL run — the "last success" signal. Split by provider
        // so the status allowlist widens for posture WITHOUT widening for
        // anything else, and still in ONE grouped query (an OR of the two
        // (id-set, allowlist) pairs), not a query per provider.
        const posturePassedIds: string[] = [];
        const otherPassedIds: string[] = [];
        for (const c of connections) (isPostureProvider(c.provider) ? posturePassedIds : otherPassedIds).push(c.id);
        const succeededWhere: Prisma.IntegrationExecutionWhereInput[] = [];
        // Posture: a FAILED benchmark READ the account and found a gap, so it
        // collected. Explicit allowlist, never `{ not: 'ERROR' }` — that would
        // admit RUNNING (every posture run inserts one at its start) and reset
        // the clock on a job that has not finished.
        if (posturePassedIds.length > 0) {
            succeededWhere.push({ status: { in: ['PASSED', 'FAILED'] }, connectionId: { in: posturePassedIds } });
        }
        // Everything else: PASSED only.
        if (otherPassedIds.length > 0) {
            succeededWhere.push({ status: { in: ['PASSED'] }, connectionId: { in: otherPassedIds } });
        }
        const groupedPassed = await db.integrationExecution.groupBy({
            by: ['connectionId'],
            where: { tenantId: ctx.tenantId, OR: succeededWhere },
            _max: { completedAt: true, executedAt: true },
        });
        // Latest run of ANY status, reported as `lastRunAt` so a failing
        // connection still shows that it ran. It does NOT feed freshness
        // (#4581 D): a failed run proves the job is scheduled, not that the
        // connection works.
        const groupedAny = await db.integrationExecution.groupBy({
            by: ['connectionId'],
            where: { tenantId: ctx.tenantId, connectionId: { in: connIds } },
            _max: { completedAt: true, executedAt: true },
        });
        const lastSuccessByConn = new Map<string, Date>();
        for (const g of groupedPassed) {
            if (!g.connectionId) continue;
            const ts = g._max.completedAt ?? g._max.executedAt;
            if (ts) lastSuccessByConn.set(g.connectionId, ts);
        }
        const lastRunByConn = new Map<string, Date>();
        for (const g of groupedAny) {
            if (!g.connectionId) continue;
            const ts = g._max.completedAt ?? g._max.executedAt;
            if (ts) lastRunByConn.set(g.connectionId, ts);
        }

        const rows = connections.map((c) => {
            const lastSuccess = lastSuccessByConn.get(c.id) ?? null;
            // "Activity" = the most recent SUCCESSFUL run (by the provider's
            // own allowlist above) or passed connection test. Either is proof
            // the connection works; a run that failed is not (#4581 D). A
            // connection tested OK but not yet run still reads fresh.
            const lastRun = lastRunByConn.get(c.id) ?? null;
            const testOk = c.lastTestStatus === 'ok' ? c.lastTestedAt ?? null : null;
            const lastActivity = [lastSuccess, testOk].filter((d): d is Date => d != null)
                .sort((a, b) => b.getTime() - a.getTime())[0] ?? null;
            const secondsSinceLastSuccess = lastSuccess ? Math.max(0, Math.round((now - lastSuccess.getTime()) / 1000)) : null;
            const secondsSinceActivity = lastActivity ? Math.max(0, Math.round((now - lastActivity.getTime()) / 1000)) : null;
            const isStale = secondsSinceActivity == null || secondsSinceActivity > CONNECTION_STALE_AFTER_SECONDS;
            return {
                connectionId: c.id,
                provider: c.provider,
                name: c.name,
                lastSuccessAt: lastSuccess ? lastSuccess.toISOString() : null,
                secondsSinceLastSuccess,
                hasEverSucceeded: lastSuccess != null,
                isStale,
                // P1 — the nuanced signal the panel now renders.
                lastRunAt: lastRun ? lastRun.toISOString() : null,
                lastActivityAt: lastActivity ? lastActivity.toISOString() : null,
                secondsSinceActivity,
                lastTestedAt: c.lastTestedAt ? c.lastTestedAt.toISOString() : null,
                lastTestStatus: c.lastTestStatus,
                // A machine token, not a sentence — the UI owns the words, so
                // the copy can change without a migration (#4389).
                syncBlockedAt: c.syncBlockedAt ? c.syncBlockedAt.toISOString() : null,
                syncBlockedReason: c.syncBlockedReason,
            };
        });

        return {
            connections: rows,
            staleThresholdSeconds: CONNECTION_STALE_AFTER_SECONDS,
            staleCount: rows.filter((r) => r.isStale).length,
            // Counted separately from `staleCount` because the two need
            // different actions: a stale connection may just be quiet, a
            // blocked one needs somebody's permissions changed (#4389).
            blockedCount: rows.filter((r) => r.syncBlockedAt != null).length,
            generatedAt: new Date(now).toISOString(),
        };
    });
}

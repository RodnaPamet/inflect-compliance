/**
 * Seal the WEBHOOK rules nobody has edited since the sealed columns existed.
 *
 * SQL cannot do this: both columns are in the Epic B manifest, so the
 * ciphertext is made by the application under the tenant's own key. The values
 * go through the same two resolvers an edit uses, so there is one definition of
 * what a sealed rule looks like.
 *
 * Idempotent: a sealed rule is skipped, and one that never had an address or a
 * key is too. It changes how a rule is stored and not what it does, so it moves
 * neither its author nor the person it acts as.
 *
 * The daily `data-lifecycle` job runs {@link sealWebhookRules} over every
 * workspace, so an upgrade needs no operator step; once everything is sealed it
 * changes nothing. `scripts/migrate-webhook-secrets.ts` runs the same function by
 * hand and can do a dry run.
 */
import { Prisma } from '@prisma/client';
import { prisma } from '@/lib/prisma';
import { runInTenantContext } from '@/lib/db-context';
import { logger } from '@/lib/observability/logger';
import { buildTenantSystemJobContext } from '../context-system';
import { isUnsealedWebhook, openWebhookConfig, resolveWebhookDestinationWrite } from './webhook-destination';
import { effectiveWebhookSecret, withoutSecretRef } from './webhook-secret';

export interface SealWebhookRulesResult {
    scanned: number;
    /** Rules sealed, or that would be in a dry run. */
    sealed: number;
    skipped: number;
}

/**
 * Every WEBHOOK rule, not only those with nothing sealed: a build that does not
 * know the sealed column (an old container during a deploy, or after a
 * rollback) writes the address in clear beside a sealed one.
 * `isUnsealedWebhook` decides, because SQL cannot compare the two.
 */
const CANDIDATES = { actionType: 'WEBHOOK', sourceModule: null } as const;

export interface SealWebhookRulesSweep extends SealWebhookRulesResult {
    /** Workspaces whose rules could not be sealed in this run. */
    failedTenants: number;
}

/** Every live workspace, or one. A workspace that fails is left for the next run. */
export async function sealWebhookRules(
    options: { tenantId?: string; dryRun?: boolean } = {},
): Promise<SealWebhookRulesSweep> {
    const tenants = await prisma.tenant.findMany({
        where: {
            deletedAt: null,
            ...(options.tenantId ? { id: options.tenantId } : {}),
            automationRules: { some: CANDIDATES },
        },
        select: { id: true, slug: true },
    });
    const total: SealWebhookRulesSweep = { scanned: 0, sealed: 0, skipped: 0, failedTenants: 0 };
    for (const tenant of tenants) {
        try {
            const result = await sealWebhookRulesInTenant(tenant, options);
            total.scanned += result.scanned;
            total.sealed += result.sealed;
            total.skipped += result.skipped;
        } catch (err) {
            total.failedTenants++;
            logger.error('automation.webhook_sealing_failed', {
                component: 'webhook-backfill',
                tenantId: tenant.id,
                errorName: err instanceof Error ? err.name : 'unknown',
            });
        }
    }
    return total;
}

export async function sealWebhookRulesInTenant(
    tenant: { id: string; slug: string },
    options: { dryRun?: boolean } = {},
): Promise<SealWebhookRulesResult> {
    const ctx = await buildTenantSystemJobContext({
        tenantId: tenant.id,
        tenantSlug: tenant.slug,
        job: 'migrate-webhook-secrets',
    });
    return runInTenantContext(ctx, async (db) => {
        // Held until the commit, so an edit made meanwhile is not overwritten
        // with the values read here.
        await db.$queryRaw`
            SELECT "id" FROM "AutomationRule"
            WHERE "tenantId" = ${tenant.id} AND "actionType" = 'WEBHOOK' AND "sourceModule" IS NULL
            FOR UPDATE`;
        // guardrail-allow: unbounded — the sweep has to see every such rule.
        const rules = await db.automationRule.findMany({
            where: { tenantId: tenant.id, ...CANDIDATES },
            select: {
                id: true,
                actionType: true,
                actionConfigJson: true,
                webhookSecretEncrypted: true,
                webhookDestinationEncrypted: true,
            },
        });
        const result: SealWebhookRulesResult = { scanned: rules.length, sealed: 0, skipped: 0 };
        for (const rule of rules) {
            const legacyKey = withoutSecretRef(rule.actionConfigJson) !== rule.actionConfigJson;
            const stored = isUnsealedWebhook(rule) ? openWebhookConfig(rule) : null;
            if (!legacyKey && !stored) {
                result.skipped++;
                continue;
            }
            result.sealed++;
            if (options.dryRun) continue;
            const { config, destination } = stored
                ? resolveWebhookDestinationWrite({ effectiveActionType: 'WEBHOOK', incomingConfig: stored, existing: rule })
                : { config: withoutSecretRef(rule.actionConfigJson), destination: undefined };
            await db.automationRule.update({
                where: { id: rule.id },
                data: {
                    actionConfigJson: config as Prisma.InputJsonValue,
                    ...(destination !== undefined ? { webhookDestinationEncrypted: destination } : {}),
                    ...(legacyKey ? { webhookSecretEncrypted: effectiveWebhookSecret(rule) } : {}),
                },
            });
        }
        return result;
    });
}

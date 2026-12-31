/**
 * What the gates of one request ask about a workspace and one of its people, in ONE statement.
 *
 * Every request of every module passes the same gates: the person's module roles, the modules
 * the organization was granted and the workspace switched off, how they are paid for, whether
 * the workspace enforces its single sign-on, and which edition it runs. Asked one by one they
 * were six statements a request, before the first one of the page itself (Islestone module, H8).
 *
 * This only reads. What an answer means is decided where it always was: `module-grants.server`,
 * `sso-enforcement` and `tenant-edition` take these facts in place of their own reads, and read
 * for themselves when nobody hands them any. It is read by the platform's own connection, as
 * those reads are, so each condition here names its workspace, organization or person itself.
 */
import type { ModuleSubscriptionFacts } from '@/lib/billing/module-plans';
import type { ModuleRoleRow } from '@/lib/modules/role-layers';
import prisma from '@/lib/prisma';
import { oncePerRequest } from '@/lib/server/request-once';

export interface GateFacts {
    /** The person's role rows in this workspace. */
    readonly moduleRoles: ModuleRoleRow[];
    /** The modules the organization holds a live grant for. */
    readonly granted: readonly string[];
    /** The modules the workspace switched off. */
    readonly optedOut: readonly string[];
    readonly subscriptions: readonly ModuleSubscriptionFacts[];
    /** An enabled provider of this workspace is enforced. */
    readonly enforcesSso: boolean;
    /** The organization's edition as stored; `null` without an organization. */
    readonly edition: string | null;
}

/** A date as the database counts it, in milliseconds. */
type Millis = number | null;
type SubscriptionRow = Omit<ModuleSubscriptionFacts, 'trialEndsAt' | 'graceEndsAt' | 'endedAt' | 'exportUntil'> & {
    trialEndsAt: Millis;
    graceEndsAt: Millis;
    endedAt: Millis;
    exportUntil: Millis;
};
type Row = Omit<GateFacts, 'subscriptions'> & { subscriptions: SubscriptionRow[] };

const at = (ms: Millis): Date | null => (ms === null ? null : new Date(ms));

/** Asked once a render and once a request of several reads. */
export const gateFactsOnce = oncePerRequest(readGateFacts);

async function readGateFacts(tenantId: string, organizationId: string | null, userId: string): Promise<GateFacts> {
    const [row] = await prisma.$queryRaw<Row[]>`
        SELECT
            COALESCE((SELECT jsonb_agg(jsonb_build_object('module', r."module", 'role', r."role"))
                        FROM "public"."TenantModuleRole" r
                       WHERE r."tenantId" = ${tenantId} AND r."userId" = ${userId}), '[]') AS "moduleRoles",
            ARRAY(SELECT g."module"::text
                    FROM "public"."OrganizationModuleGrant" g
                   WHERE g."organizationId" = ${organizationId} AND g."revokedAt" IS NULL) AS "granted",
            ARRAY(SELECT x."module"::text
                    FROM "public"."TenantModuleOptOut" x
                   WHERE x."tenantId" = ${tenantId}) AS "optedOut",
            COALESCE((SELECT jsonb_agg(jsonb_build_object(
                                'offer', s."offer", 'status', s."status", 'seats', s."seats",
                                'trialEndsAt', extract(epoch FROM s."trialEndsAt") * 1000,
                                'graceEndsAt', extract(epoch FROM s."graceEndsAt") * 1000,
                                'endedAt', extract(epoch FROM s."endedAt") * 1000,
                                'exportUntil', extract(epoch FROM s."exportUntil") * 1000))
                        FROM "public"."OrganizationModuleSubscription" s
                       WHERE s."organizationId" = ${organizationId}), '[]') AS "subscriptions",
            EXISTS (SELECT 1
                      FROM "public"."TenantIdentityProvider" p
                     WHERE p."tenantId" = ${tenantId} AND p."isEnabled" AND p."isEnforced") AS "enforcesSso",
            (SELECT o."productEdition"::text FROM "public"."Organization" o WHERE o."id" = ${organizationId}) AS "edition"`;
    if (!row) throw new Error('gate-facts: the database answered without a row');
    return {
        ...row,
        subscriptions: row.subscriptions.map((s) => ({ ...s, trialEndsAt: at(s.trialEndsAt), graceEndsAt: at(s.graceEndsAt), endedAt: at(s.endedAt), exportUntil: at(s.exportUntil) })),
    };
}

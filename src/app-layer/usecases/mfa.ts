/**
 * MFA Policy Usecases
 *
 * Tenant-scoped MFA policy management:
 * - getTenantSecuritySettings: read current MFA policy
 * - updateTenantMfaPolicy: gated on `canAdmin`, so OWNER and ADMIN both —
 *   update MFA policy and session settings
 * - getUserMfaStatus: check if current user has MFA enrolled for current tenant
 */
import { prisma } from '@/lib/prisma';
import type { RequestContext } from '../types';
import type { UpdateMfaPolicyInputType } from '../schemas/mfa.schemas';
import type { MfaPolicy } from '@prisma/client';
import { everySignInOwesACode } from '@/lib/auth/second-factor-floor';
import { anyoneHasSecondFactor } from '@/lib/auth/second-factors';
import type { PasskeyHost } from '@/lib/auth/passkey-host';
import { effectiveMfaPolicy } from '@/lib/auth/workspace-mfa';
import { listPasskeys, type PasskeySummary } from './passkeys';
import { forbidden, badRequest } from '@/lib/errors/types';
import { logEvent } from '../events/audit';

// ─── Types ──────────────────────────────────────────────────────────

export interface TenantSecuritySettingsResult {
    mfaPolicy: MfaPolicy;
    sessionMaxAgeMinutes: number | null;
    /** Every sign-in owes a code whatever the policy says (`second-factor-floor.ts`). */
    everySignInOwesACode: boolean;
}

export interface UserMfaStatusResult {
    isEnrolled: boolean;
    isVerified: boolean;
    enrolledAt: Date | null;
    verifiedAt: Date | null;
    tenantMfaPolicy: MfaPolicy;
    mfaRequired: boolean;
    /**
     * The caller's last factor cannot be removed here: the policy they are held
     * to is REQUIRED, as `removeOwnSecondFactor` asks it.
     */
    lastFactorStays: boolean;
    /** The caller's passkeys in this workspace, newest first. */
    passkeys: PasskeySummary[];
    /** Whether a passkey can be added or used on the address the request came to. */
    passkeysAvailable: boolean;
}

// ─── Get Tenant Security Settings ───────────────────────────────────

/**
 * Returns the current MFA policy and session settings for the tenant.
 * Returns defaults (DISABLED, null) if no settings record exists.
 */
export async function getTenantSecuritySettings(
    ctx: RequestContext,
): Promise<TenantSecuritySettingsResult> {
    const settings = await prisma.tenantSecuritySettings.findUnique({
        where: { tenantId: ctx.tenantId },
    });

    return {
        mfaPolicy: settings?.mfaPolicy ?? 'DISABLED',
        sessionMaxAgeMinutes: settings?.sessionMaxAgeMinutes ?? null,
        everySignInOwesACode: everySignInOwesACode(),
    };
}

// ─── Update Tenant MFA Policy ───────────────────────────────────────

/**
 * Updates the MFA policy for the tenant. Gated on `canAdmin`, which is
 * `ROLE_ORDER[role] >= 4` — OWNER (5) and ADMIN (4), not ADMIN alone.
 * Creates the settings record if it doesn't exist.
 */
export async function updateTenantMfaPolicy(
    ctx: RequestContext,
    input: UpdateMfaPolicyInputType,
): Promise<TenantSecuritySettingsResult> {
    if (!ctx.permissions.canAdmin) {
        throw forbidden('Only admins can update MFA policy');
    }

    // ── Anti-lockout safeguard ───────────────────────────────────────
    // If switching to REQUIRED, verify at least one member who could switch
    // it BACK has MFA enrolled.
    //
    // The population is OWNER + ADMIN, and both halves are load-bearing.
    // `canAdmin` is `ROLE_ORDER[role] >= 4` (src/lib/tenant-context.ts), which
    // OWNER=5 satisfies — so an OWNER reaches this function, but a query
    // filtering `role: 'ADMIN'` cannot see one. That made the safeguard a
    // no-op on the DEFAULT tenant shape: `createTenantWithOwner` writes one
    // OWNER and no ADMIN, so the id list came back empty, the enrolment
    // count was skipped, and REQUIRED was accepted with nobody enrolled.
    //
    // The previous test suite pinned that as correct — "tenant with zero
    // ADMINs (no lockout possible) … no one to lock out". There is always
    // someone: the trigger in 20260424220000_epic1_last_owner_trigger raises
    // if any tenant would reach zero `role = 'OWNER' AND status = 'ACTIVE'`
    // rows, so every tenant has at least one active OWNER by construction.
    //
    // `status: 'ACTIVE'` because a DEACTIVATED or REMOVED member cannot sign
    // in, so their enrolment does not make the policy recoverable. INVITED
    // likewise — no session has ever existed.
    //
    // Not covered here: a custom role whose base `role` is below ADMIN but
    // whose `permissionsJson` grants admin rights. That lives on
    // `TenantCustomRole` and would need a join; the built-in roles are the
    // population this query can honestly express.
    if (input.mfaPolicy === 'REQUIRED') {
        const adminCapableMemberships = await prisma.tenantMembership.findMany({
            where: {
                tenantId: ctx.tenantId,
                role: { in: ['OWNER', 'ADMIN'] },
                status: 'ACTIVE',
            },
            select: { userId: true },
        });

        const adminCapableUserIds = adminCapableMemberships.map(m => m.userId);

        // Retained as a guard rather than relying on `{ in: [] }` counting
        // zero. It should now be unreachable — the trigger above guarantees
        // an active OWNER — so reaching it means that invariant broke, and
        // skipping the count is the same answer the old code gave.
        if (adminCapableUserIds.length > 0) {
            if (!(await anyoneHasSecondFactor(ctx.tenantId, adminCapableUserIds))) {
                throw badRequest(
                    'Cannot enable REQUIRED MFA: at least one active owner or admin must be ' +
                    'enrolled in MFA first. Please set up MFA for your account before enabling ' +
                    'this policy.',
                );
            }
        }
    }

    // The values in force BEFORE the write, so each change is audited with
    // both (#4117). An absent row reads as the defaults the GET reports.
    const prior = await getTenantSecuritySettings(ctx);

    const settings = await prisma.tenantSecuritySettings.upsert({
        where: { tenantId: ctx.tenantId },
        create: {
            tenantId: ctx.tenantId,
            mfaPolicy: input.mfaPolicy as MfaPolicy,
            sessionMaxAgeMinutes: input.sessionMaxAgeMinutes ?? null,
        },
        update: {
            mfaPolicy: input.mfaPolicy as MfaPolicy,
            sessionMaxAgeMinutes: input.sessionMaxAgeMinutes ?? null,
        },
    });

    // One event per field that changed, each naming the old and new value. A
    // save that changes nothing writes none. Not wrapped in a try, as in the
    // other security-settings writer: a failed audit write fails the request
    // rather than reporting an unrecorded change to sign-in rules as a clean
    // success.
    if (prior.mfaPolicy !== settings.mfaPolicy) {
        await logEvent(prisma, ctx, {
            action: 'MFA_POLICY_CHANGED',
            entityType: 'TenantSecuritySettings',
            entityId: ctx.tenantId,
            details: `MFA policy changed from ${prior.mfaPolicy} to ${settings.mfaPolicy}`,
            detailsJson: {
                category: 'entity_lifecycle',
                entityName: 'TenantSecuritySettings',
                operation: 'updated',
                changedFields: ['mfaPolicy'],
                before: { mfaPolicy: prior.mfaPolicy },
                after: { mfaPolicy: settings.mfaPolicy },
            },
        });
    }
    if (prior.sessionMaxAgeMinutes !== settings.sessionMaxAgeMinutes) {
        const describe = (v: number | null) => (v === null ? 'the default' : `${v} minutes`);
        await logEvent(prisma, ctx, {
            action: 'SESSION_MAX_AGE_CHANGED',
            entityType: 'TenantSecuritySettings',
            entityId: ctx.tenantId,
            details:
                `Maximum session age changed from ${describe(prior.sessionMaxAgeMinutes)} ` +
                `to ${describe(settings.sessionMaxAgeMinutes)}`,
            detailsJson: {
                category: 'entity_lifecycle',
                entityName: 'TenantSecuritySettings',
                operation: 'updated',
                changedFields: ['sessionMaxAgeMinutes'],
                before: { sessionMaxAgeMinutes: prior.sessionMaxAgeMinutes },
                after: { sessionMaxAgeMinutes: settings.sessionMaxAgeMinutes },
            },
        });
    }

    return {
        mfaPolicy: settings.mfaPolicy,
        sessionMaxAgeMinutes: settings.sessionMaxAgeMinutes,
        everySignInOwesACode: everySignInOwesACode(),
    };
}


// ─── Get User MFA Status ────────────────────────────────────────────

/**
 * Returns the MFA enrollment status for the current user in the current tenant.
 * Includes whether MFA is required: by the tenant's policy, or because this is
 * the caller's primary workspace, where every sign-in owes its code.
 * `sessionPrimaryTenantId` is the session's own `tenantId`; `host` is the
 * address the request came to, when passkeys work there. `isEnrolled` and
 * `isVerified` are the authenticator app's.
 */
export async function getUserMfaStatus(
    ctx: RequestContext,
    sessionPrimaryTenantId?: string | null,
    host: PasskeyHost | null = null,
): Promise<UserMfaStatusResult> {
    const [enrollment, settings, passkeys] = await Promise.all([
        prisma.userMfaEnrollment.findUnique({
            where: {
                userId_tenantId_type: {
                    userId: ctx.userId,
                    tenantId: ctx.tenantId,
                    type: 'TOTP',
                },
            },
        }),
        prisma.tenantSecuritySettings.findUnique({
            where: { tenantId: ctx.tenantId },
        }),
        listPasskeys(ctx, host),
    ]);

    const policy = settings?.mfaPolicy ?? 'DISABLED';
    // A Client and a guest of a project are always held to REQUIRED (`ALWAYS_ASKED_ROLES`).
    const heldToRequired = effectiveMfaPolicy(policy, ctx.role) === 'REQUIRED';

    return {
        isEnrolled: !!enrollment,
        isVerified: enrollment?.isVerified ?? false,
        enrolledAt: enrollment?.createdAt ?? null,
        verifiedAt: enrollment?.verifiedAt ?? null,
        tenantMfaPolicy: policy,
        mfaRequired: heldToRequired || (sessionPrimaryTenantId === ctx.tenantId && everySignInOwesACode()),
        lastFactorStays: heldToRequired,
        passkeys,
        passkeysAvailable: host !== null,
    };
}

/**
 * MFA Enrollment Usecases
 *
 * TOTP enrollment lifecycle:
 * - startMfaEnrollment: generates secret, encrypts, stores unverified
 * - verifyMfaEnrollment: validates TOTP code, marks as verified
 * - removeMfaEnrollment: removes one's own authenticator, or, as an admin,
 *   every second factor another member holds in the workspace
 *
 * The passkey, the other second factor, is `passkeys.ts`; who may add or
 * remove a factor is decided here for both.
 *
 * SECURITY: Secrets are encrypted with AES-256-GCM. Never logged in plaintext.
 */
import { prisma } from '@/lib/prisma';
import { auth } from '@/auth';
import { appendAuditEntry } from '@/lib/audit';
import { logEvent } from '../events/audit';
import { logger } from '@/lib/observability';
import type { RequestContext } from '../types';
import type { VerifyMfaInputType } from '../schemas/mfa.schemas';
import {
    generateTotpSecret,
    generateTotpUri,
    encryptTotpSecret,
    decryptTotpSecret,
    matchTotpStep,
} from '@/lib/security/totp-crypto';
import { badRequest, conflict, ConflictError, forbidden, internal } from '@/lib/errors/types';
import { sendEmail } from '@/lib/mailer';
import { supportLine } from '@/lib/support/support-line';
import {
    isOwnerManagedRole,
    OWNER_MANAGED_MFA_RESET_REFUSAL,
    ownerManagedMfaResetMessage,
} from '@/lib/roles';
import { env } from '@/env';
import { recordMfaEnrolled } from '@/lib/observability/business-metrics';
import { assertActingAsPerson } from '../policies/person-only.policies';
import { hasSecondFactor, heldSecondFactors } from '@/lib/auth/second-factors';
import { effectiveMfaPolicy, workspaceStillAsksThisSession } from '@/lib/auth/workspace-mfa';
import { LAST_SECOND_FACTOR_STAYS, MFA_CHALLENGE_REQUIRED } from '@/lib/auth/mfa-refusals';
import { currentSessionIdFromCookies } from '@/lib/security/session-tracker';

// ─── Types ──────────────────────────────────────────────────────────

export interface MfaEnrollmentStartResult {
    secret: string;     // Base32-encoded TOTP secret (shown ONCE to user)
    uri: string;        // otpauth:// URI for QR code
    enrollmentId: string;
}

export interface MfaEnrollmentVerifyResult {
    success: boolean;
    enrollmentId: string;
}

// ─── Start Enrollment ───────────────────────────────────────────────

/**
 * Starts MFA enrollment for the current user.
 * Generates a TOTP secret, encrypts it, and stores an unverified enrollment.
 * If an unverified enrollment already exists, replaces it. A verified one is
 * refused: it is removed first, which takes having proven it.
 *
 * Returns the plaintext secret and otpauth URI for the user to scan.
 * The secret is ONLY returned here — it cannot be retrieved after.
 */
export async function startMfaEnrollment(
    ctx: RequestContext,
): Promise<MfaEnrollmentStartResult> {
    await assertMayAddSecondFactor(ctx);
    const authSecret = getAuthSecret();

    const enrollmentKey = {
        userId_tenantId_type: { userId: ctx.userId, tenantId: ctx.tenantId, type: 'TOTP' as const },
    };
    const existing = await prisma.userMfaEnrollment.findUnique({
        where: enrollmentKey,
        select: { isVerified: true },
    });
    if (existing?.isVerified) {
        throw conflict('MFA is already enrolled and verified. Remove existing enrollment first.');
    }

    // Generate new TOTP secret
    const secret = generateTotpSecret();
    const encrypted = encryptTotpSecret(secret, authSecret);

    // Look up user email for the URI
    const user = await prisma.user.findUniqueOrThrow({
        where: { id: ctx.userId },
        select: { email: true },
    });

    // Upsert: replace any existing unverified enrollment, or create new. The
    // filter keeps a row verified since the read above: the write then meets
    // the unique key and answers 409 rather than replacing it.
    const enrollment = await prisma.userMfaEnrollment.upsert({
        where: { ...enrollmentKey, isVerified: false },
        create: {
            userId: ctx.userId,
            tenantId: ctx.tenantId,
            type: 'TOTP',
            secretEncrypted: encrypted,
            isVerified: false,
        },
        update: {
            secretEncrypted: encrypted,
            isVerified: false,
            verifiedAt: null,
        },
    });

    const uri = generateTotpUri(secret, user.email);

    // Starting changes nothing a sign-in checks — the row is unverified until
    // a code proves it, and a verified one is never started over — but it is
    // the first half of adding a factor, so it is recorded (#4646).
    await logEvent(prisma, ctx, {
        action: 'MFA_ENROLLMENT_STARTED',
        entityType: 'UserMfaEnrollment',
        entityId: enrollment.id,
        details: 'Started setting up an authenticator app for MFA',
        detailsJson: mfaAccessDetails(ctx.userId, 'mfa_enrollment_started'),
    });

    return {
        secret,
        uri,
        enrollmentId: enrollment.id,
    };
}

// ─── Verify Enrollment ──────────────────────────────────────────────

/**
 * Verifies a TOTP code against the user's enrollment.
 * If valid, marks the enrollment as verified.
 * If no enrollment exists or it's already verified, throws.
 */
export async function verifyMfaEnrollment(
    ctx: RequestContext,
    input: VerifyMfaInputType,
): Promise<MfaEnrollmentVerifyResult> {
    await assertMayAddSecondFactor(ctx);
    const authSecret = getAuthSecret();

    const enrollment = await prisma.userMfaEnrollment.findUnique({
        where: {
            userId_tenantId_type: {
                userId: ctx.userId,
                tenantId: ctx.tenantId,
                type: 'TOTP',
            },
        },
    });

    if (!enrollment) {
        throw badRequest('No MFA enrollment found. Start enrollment first.');
    }

    if (enrollment.isVerified) {
        throw badRequest('MFA is already verified for this account.');
    }

    // Decrypt secret and verify code
    const secret = decryptTotpSecret(enrollment.secretEncrypted, authSecret);
    const step = matchTotpStep(secret, input.code);

    if (step === null) {
        return { success: false, enrollmentId: enrollment.id };
    }

    // Mark as verified, and record the step: the code that proved the
    // enrolment is spent and cannot also pass the sign-in challenge.
    await prisma.userMfaEnrollment.update({
        where: { id: enrollment.id },
        data: {
            isVerified: true,
            verifiedAt: new Date(),
            lastAcceptedTotpStep: step,
        },
    });

    await countAsThisSessionsPass(ctx);

    recordMfaEnrolled({ method: 'totp' });
    // The second factor now applies at sign-in: the event an auditor of an
    // authentication control most needs, and it was not recorded (#4646).
    await logEvent(prisma, ctx, {
        action: 'MFA_ENROLLED',
        entityType: 'UserMfaEnrollment',
        entityId: enrollment.id,
        details: 'Verified an authenticator app for MFA',
        detailsJson: mfaAccessDetails(ctx.userId, 'mfa_enrolled'),
    });
    return { success: true, enrollmentId: enrollment.id };
}

/**
 * A factor just proved is the proof a challenge asks for, so it counts as this
 * session's pass here. Without it, somebody held at sign-in until they enrol
 * was asked for a second code straight after the first, and had to wait for
 * the authenticator to show one. It adds nothing an attacker lacks: whoever
 * enrolled the factor could answer the challenge. No live session named:
 * nothing is recorded, and the challenge asks.
 */
export async function countAsThisSessionsPass(ctx: RequestContext): Promise<void> {
    const sessionId = await currentSessionIdFromCookies();
    if (!sessionId) return;
    await prisma.userSession.updateMany({
        where: { sessionId, userId: ctx.userId, revokedAt: null, expiresAt: { gt: new Date() } },
        data: { mfaPassedTenantIds: { push: ctx.tenantId } },
    });
}

// ─── Who may add one ────────────────────────────────────────────────

/**
 * Refuse adding a second factor to a session that has not given the one the
 * account already holds here.
 *
 * The set-up pages and APIs stay reachable while a code is owed
 * (`isMfaAllowedPath`), or nobody could set up their first factor. With one
 * already there, that opening would let somebody holding only the password add
 * a factor of their own and answer the challenge with it, so only the FIRST
 * one is open. And while the primary workspace holds the whole session, the
 * only set-up open is the primary's own.
 */
export async function assertMayAddSecondFactor(ctx: RequestContext): Promise<void> {
    assertActingAsPerson(ctx, 'Enrolling a second factor');
    const session = await auth();
    if (!session?.user || session.user.id !== ctx.userId) {
        throw forbidden('Enrolling a second factor needs your own signed-in session.');
    }
    const heldByAnother = session.user.mfaPending === true && session.user.tenantId !== ctx.tenantId;
    const owesExisting =
        heldByAnother
        || ((await hasSecondFactor(ctx.userId, ctx.tenantId))
            && (await workspaceStillAsksThisSession({
                userId: ctx.userId,
                tenantId: ctx.tenantId,
                primaryPending: session.user.mfaPending === true,
                // As for a removal: the claim's answer can predate the factor.
                claimedTenantIds: [],
                pendingTenantIds: session.user.mfaPendingTenantIds ?? [],
                sessionId: currentSessionIdFromCookies,
            })));
    if (owesExisting) {
        throw forbidden(
            'Complete the MFA challenge before adding a second factor. You already have one, '
            + 'and adding another requires having proven it.',
            { reason: MFA_CHALLENGE_REQUIRED },
        );
    }
}

// ─── Remove Enrollment ──────────────────────────────────────────────

/**
 * Removes MFA enrollment for a user. Allowed for:
 * - The user themselves (self-service; not their last factor where one is
 *   required, `removeOwnSecondFactor`)
 * - An admin (force-remove for any user in the tenant)
 *
 * THE ADMIN BRANCH IS AN AUTHORIZATION DECISION, AND IT IS AUDITED HERE.
 *
 * Removing somebody else's second factor is the highest-value action on this
 * surface: it turns an account defended by two factors into one defended by a
 * password. A refused attempt at it is precisely what a reviewer looks for
 * after a compromise, and until #2117 it left no trace — `forbidden()` throws
 * and writes nothing, and `AUTHZ_DENIED` was written only by
 * `requirePermission` at the route layer.
 *
 * The route cannot carry that gate. `DELETE /security/mfa/enroll` is dual-mode:
 * with no body it removes the CALLER's enrolment and every member may do it;
 * with `targetUserId` it is an admin action. One route-level permission would
 * either break self-service or admit everyone, so the decision has to live
 * where the two modes are distinguishable — which is here.
 *
 * The write is best-effort and swallows its own failures, matching
 * `auditPermissionDenied`: a refusal must reach the caller even if audit
 * storage is down. It is awaited rather than fired-and-forgotten because
 * `appendAuditEntry` takes a per-tenant advisory lock inside its own
 * transaction, and this function holds none.
 */
export async function removeMfaEnrollment(
    ctx: RequestContext,
    targetUserId?: string,
): Promise<{ removed: boolean }> {
    const effectiveUserId = targetUserId || ctx.userId;
    await assertMayRemoveSecondFactor(ctx, effectiveUserId);

    const byAdmin = effectiveUserId !== ctx.userId;
    // An admin's reset is for somebody who can no longer give their second
    // factor, or whose account is not theirs any more, so it leaves none. One's
    // own passkeys are removed one at a time (`removePasskey`).
    const removed = byAdmin
        ? (
              await prisma.$transaction([
                  prisma.userMfaEnrollment.deleteMany({
                      where: { userId: effectiveUserId, tenantId: ctx.tenantId, type: 'TOTP' },
                  }),
                  prisma.userPasskey.deleteMany({
                      where: { userId: effectiveUserId, tenantId: ctx.tenantId },
                  }),
              ])
          ).reduce((sum, { count }) => sum + count, 0)
        : await removeOwnSecondFactor(ctx, 'authenticator');

    // A second factor taken away — by its owner, or by an admin for somebody
    // else — is recorded, naming whose it was (#4646). Nothing removed,
    // nothing recorded.
    if (removed > 0) {
        await logEvent(prisma, ctx, {
            action: 'MFA_REMOVED',
            // The enrolment row is gone; the member whose factor it was is not.
            entityType: 'User',
            entityId: effectiveUserId,
            details: byAdmin
                ? 'Removed another member\'s MFA'
                : 'Removed their own MFA authenticator',
            detailsJson: mfaAccessDetails(
                effectiveUserId,
                byAdmin ? 'mfa_removed_by_admin' : 'mfa_removed',
            ),
        });
        // The person is told when somebody else took their second factor
        // away (#4926): a reset they did not ask for is worth knowing about.
        if (byAdmin) await notifyMfaReset(ctx, effectiveUserId);
    }

    return { removed: removed > 0 };
}

/**
 * Remove one of the caller's own factors, and answer how many rows went. The
 * caller has asked `assertMayRemoveSecondFactor`.
 *
 * Where a factor is required (`effectiveMfaPolicy`: the workspace's policy, and
 * always for a Client) the last one stays, 409. Without it the first set-up is
 * open again, to whoever signs in first with the password alone. An
 * authenticator app never verified is no factor, so removing it is no loss.
 *
 * The lock makes two removals at once take turns: each would otherwise count
 * the factor the other was removing.
 */
export async function removeOwnSecondFactor(
    ctx: RequestContext,
    factor: 'authenticator' | { passkeyId: string },
): Promise<number> {
    const mine = { userId: ctx.userId, tenantId: ctx.tenantId };
    return prisma.$transaction(async (tx) => {
        await tx.$executeRawUnsafe(
            `SELECT pg_advisory_xact_lock(hashtext($1))`,
            `second-factors:${ctx.tenantId}:${ctx.userId}`,
        );
        const { authenticator, passkeyIds } = await heldSecondFactors(tx, ctx.userId, ctx.tenantId);
        const isHeld = factor === 'authenticator' ? authenticator : passkeyIds.includes(factor.passkeyId);
        if (isHeld && (authenticator ? 1 : 0) + passkeyIds.length === 1) {
            const settings = await tx.tenantSecuritySettings.findUnique({
                where: { tenantId: ctx.tenantId },
                select: { mfaPolicy: true },
            });
            if (effectiveMfaPolicy(settings?.mfaPolicy ?? 'DISABLED', ctx.role) === 'REQUIRED') {
                throw new ConflictError(
                    'This is your last second factor, and this workspace requires one. Set up another first, '
                    + 'or ask an administrator of the workspace to reset your MFA.',
                    { reason: LAST_SECOND_FACTOR_STAYS },
                );
            }
        }
        const { count } =
            factor === 'authenticator'
                ? await tx.userMfaEnrollment.deleteMany({ where: { ...mine, type: 'TOTP' } })
                : await tx.userPasskey.deleteMany({ where: { id: factor.passkeyId, ...mine } });
        return count;
    });
}

/**
 * Refuse removing a second factor of `effectiveUserId` (one's own, or as an
 * admin another member's), and audit the refusal.
 */
export async function assertMayRemoveSecondFactor(
    ctx: RequestContext,
    effectiveUserId: string,
): Promise<void> {
    // A session that has not given this workspace's code may not remove an
    // enrolment, its own least of all.
    //
    // The state check lives here because the edge cannot make it: the
    // enrolment page and its APIs stay reachable while a code is owed
    // (`isMfaAllowedPath`), or somebody not yet enrolled could never enrol,
    // and that opening is by path, not by method, so this DELETE is in it.
    //
    // It holds for the admin branch too, deliberately: an administrator who
    // has not completed their own challenge should not be removing anybody's
    // second factor.
    //
    // It is asked of a SESSION: an API key or an agent has none, and `auth()`
    // returning null must not read as "nothing owed".
    if (ctx.apiKeyId || ctx.agentId) {
        await auditMfaRemovalDenied(ctx, effectiveUserId);
        assertActingAsPerson(ctx, 'Removing a second factor');
    }
    const session = await auth();
    if (!session?.user || session.user.id !== ctx.userId) {
        await auditMfaRemovalDenied(ctx, effectiveUserId);
        throw forbidden('Removing a second factor needs your own signed-in session.');
    }
    const owesCode = await workspaceStillAsksThisSession({
        userId: ctx.userId,
        tenantId: ctx.tenantId,
        primaryPending: session.user.mfaPending === true,
        // A workspace in the claim was asked at sign-in. That answer is too old
        // for one's own authenticator, which may have been added since: a
        // session never asked for a code has not proven it.
        claimedTenantIds:
            effectiveUserId === ctx.userId ? [] : (session.user.memberships ?? []).map((m) => m.tenantId),
        pendingTenantIds: session.user.mfaPendingTenantIds ?? [],
        sessionId: currentSessionIdFromCookies,
    });
    if (owesCode) {
        await auditMfaRemovalDenied(ctx, effectiveUserId);
        throw forbidden(
            'Complete the MFA challenge before changing enrollment. Removing a '
            + 'second factor requires having proven it.',
            { reason: MFA_CHALLENGE_REQUIRED },
        );
    }

    // Non-admins can only remove their own enrollment
    if (effectiveUserId !== ctx.userId && !ctx.permissions.canAdmin) {
        await auditMfaRemovalDenied(ctx, effectiveUserId);
        throw forbidden('Only admins can remove other users\' MFA enrollment');
    }

    // Resetting an OWNER's or an AI_ADMIN's second factor takes an Owner
    // (#4926; owner decision, 2026-11-02), as deactivating one does. Read on
    // the membership in THIS tenant, whatever its status.
    if (effectiveUserId !== ctx.userId) {
        const target = await prisma.tenantMembership.findUnique({
            where: { tenantId_userId: { tenantId: ctx.tenantId, userId: effectiveUserId } },
            select: { role: true },
        });
        if (target && isOwnerManagedRole(target.role) && !ctx.appPermissions.admin.owner_management) {
            await auditMfaRemovalDenied(ctx, effectiveUserId);
            throw forbidden(ownerManagedMfaResetMessage(target.role), {
                reason: OWNER_MANAGED_MFA_RESET_REFUSAL,
            });
        }
    }
}

// ─── Helpers ────────────────────────────────────────────────────────

/**
 * Email a member whose MFA an admin reset (#4926). Best-effort: the reset has
 * happened and is audited, so a mail failure is logged, never thrown.
 */
async function notifyMfaReset(ctx: RequestContext, targetUserId: string): Promise<void> {
    try {
        const [target, actor, tenant] = await Promise.all([
            prisma.user.findUnique({ where: { id: targetUserId }, select: { email: true } }),
            prisma.user.findUnique({ where: { id: ctx.userId }, select: { name: true, email: true } }),
            prisma.tenant.findUnique({ where: { id: ctx.tenantId }, select: { name: true } }),
        ]);
        if (!target?.email) return;
        const workspace = tenant?.name ?? 'your workspace';
        const by = actor?.name?.trim() || actor?.email || 'An administrator';
        await sendEmail({
            to: target.email,
            subject: `Your MFA was reset in ${workspace}`,
            text:
                `${by} reset your multi-factor authentication in ${workspace}.\n\n` +
                'Your authenticator app and passkeys no longer work there. The next time you sign in to this '
                + 'workspace, you will set up an authenticator app or a passkey again.\n\n' +
                'If you did not ask for this, tell an Owner of the workspace straight away.' +
                supportLine().text.map((line) => `\n${line}`).join(''),
        });
    } catch (err) {
        logger.error('failed to send the MFA reset notice', {
            component: 'mfa-enrollment',
            tenantId: ctx.tenantId,
            error: err instanceof Error ? err.message : String(err),
        });
    }
}

/**
 * The `detailsJson` of an MFA enrolment change. `access` is the category an
 * auditor filters authentication events on; its schema is strict and its
 * operations a closed set, so the change is an access `permission_changed`
 * and `detail` names which one.
 */
export function mfaAccessDetails(
    targetUserId: string,
    detail:
        | 'mfa_enrollment_started'
        | 'mfa_enrolled'
        | 'mfa_removed'
        | 'mfa_removed_by_admin'
        | 'passkey_added'
        | 'passkey_removed',
) {
    return { category: 'access', operation: 'permission_changed', targetUserId, detail } as const;
}

/**
 * Record a refused attempt to strip another user's MFA.
 *
 * Shape mirrors `auditPermissionDenied` in the permission middleware so the two
 * are one population when an auditor filters on `action: 'AUTHZ_DENIED'` — same
 * entity, same `category: 'access'`, same never-throws contract. `entityId`
 * names the coarse predicate the check actually read (`permissions.canAdmin`),
 * not a `PermissionKey`, because this decision is not keyed on one and claiming
 * otherwise would put a key in the trail that no route gates on.
 *
 * `targetUserId` is recorded: who was attacked is the whole point of the row,
 * and it is an opaque id, not an email.
 */
async function auditMfaRemovalDenied(ctx: RequestContext, targetUserId: string): Promise<void> {
    try {
        await appendAuditEntry({
            tenantId: ctx.tenantId,
            userId: ctx.userId,
            entity: 'Permission',
            entityId: 'permissions.canAdmin',
            action: 'AUTHZ_DENIED',
            details: 'Denied removal of another user\'s MFA enrollment',
            detailsJson: {
                category: 'access',
                event: 'authz_denied',
                operation: 'mfa_enrollment_remove',
                role: ctx.role,
                targetUserId,
            },
        });
    } catch (err) {
        logger.error('failed to record an MFA-removal denial', {
            component: 'mfa-enrollment',
            tenantId: ctx.tenantId,
            error: err instanceof Error ? err.message : String(err),
        });
    }
}

function getAuthSecret(): string {
    const secret = env.AUTH_SECRET;
    if (!secret) {
        throw internal('AUTH_SECRET environment variable is required for MFA operations');
    }
    return secret;
}

/**
 * Auth utilities for Inflect Compliance.
 *
 * This module bridges Auth.js v5 sessions to the existing API route
 * interface (getSession, getSessionOrThrow, requireRole, etc.).
 *
 * Role hierarchy (Chunk 1):
 *   ADMIN > EDITOR > READER
 *   AUDITOR is a special role with read-only + audit access.
 *
 * TenantMembership is now authoritative for role assignment.
 * User.role and User.tenantId are deprecated backward-compat fields.
 */
import { auth } from '@/auth';
// `next/headers` is imported DYNAMICALLY, at its single use site below — never
// statically here.
//
// This module is reachable from the BullMQ worker: every usecase imports
// `@/app-layer/context`, which imports `getSessionOrThrow` from this file. A
// top-level `import { cookies } from 'next/headers'` therefore had to resolve
// inside `scripts/worker.ts`, where `next/headers` is not resolvable — the
// worker died at module load with ERR_MODULE_NOT_FOUND before registering a
// single executor, so NO background job ran at all.
//
// `src/auth.ts:466` and `src/lib/security/session-tracker.ts:88` already do it
// this way. This file was the one that did not.
import prisma from './prisma';
import type { Role, User } from '@prisma/client';
import { env } from '@/env';
import { unauthorized, forbidden } from '@/lib/errors/types';
import type { SignInMethod } from '@/lib/auth/sso-enforcement';
import { mfaChallengeSlug } from '@/lib/auth/session-mfa';

export interface JwtPayload {
    userId: string;
    tenantId: string;
    email: string;
    role: Role;
    /**
     * Set when single sign-on opened the session: the only tenant it may
     * reach. Every DB-backed tenant and org gate refuses any other — see
     * `src/lib/auth/sso-session.ts`.
     */
    ssoTenantId?: string | null;
    /** How the session was opened; "Enforce SSO" reads it (`src/lib/auth/sso-enforcement.ts`). */
    signInMethod?: SignInMethod | null;
    /**
     * Workspaces the Microsoft Entra ID group gate refused at sign-in. Every
     * DB-backed tenant gate refuses them — see `src/lib/auth/entra-gate-scope.ts`.
     */
    entraGateDeniedTenantIds?: string[];
    /**
     * The workspaces the session's membership claim names (capped at
     * `MAX_JWT_MEMBERSHIPS`), and those of them still waiting for this
     * session's MFA code. A workspace outside the claim was never asked at
     * sign-in; the tenant gate asks it (`workspaceStillAsksThisSession`).
     * Absent only on a payload no real session produces.
     */
    membershipTenantIds?: string[];
    /** The membership claim was cut short, so it does not name every workspace. */
    membershipsTruncated?: boolean;
    mfaPendingTenantIds?: string[];
    /** The primary workspace still wants this session's code, which holds the whole session. */
    mfaPending?: boolean;
    /** The workspace whose challenge the session has to pass next, for a page to be sent there. */
    mfaChallengeSlug?: string | null;
}

// Legacy JWT secret — used only for reading old cookies during migration

/**
 * Get the current session by:
 * 1. Trying Auth.js session first
 * 2. Falling back to legacy JWT cookie for migration
 *
 * tenantId and role are resolved from TenantMembership (default membership).
 */
export async function getSession(): Promise<JwtPayload | null> {
    // 1. Try Auth.js session
    const session = await auth();
    if (session?.user) {
        return {
            userId: session.user.id,
            tenantId: session.user.tenantId ?? '',
            email: session.user.email ?? '',
            role: session.user.role ?? 'READER',
            ssoTenantId: session.user.ssoTenantId ?? null,
            signInMethod: session.user.signInMethod ?? null,
            entraGateDeniedTenantIds: session.user.entraGateDeniedTenantIds ?? [],
            membershipTenantIds: (session.user.memberships ?? []).map((m) => m.tenantId),
            membershipsTruncated: session.user.membershipsTruncated === true,
            mfaPendingTenantIds: session.user.mfaPendingTenantIds ?? [],
            mfaPending: session.user.mfaPending === true,
            mfaChallengeSlug: mfaChallengeSlug(session.user),
        };
    }

    // The legacy `token` cookie fallback used to live here, and it was a
    // SECOND session mechanism that honoured none of the first one's
    // revocation.
    //
    // It read the cookie, `jwt.verify`'d it against JWT_SECRET, and
    // returned a full session — userId, tenantId, email, role — straight
    // into `getSessionOrThrow`, which builds the RequestContext every
    // usecase runs on (src/app-layer/context.ts). It checked no
    // `sessionVersion`, no `UserSession.revokedAt`, and never called
    // `verifyAndTouchSession`.
    //
    // So a password change or reset (which bumps sessionVersion and
    // revokes every UserSession), an admin revoking a session from
    // /admin/members, and the Epic C.3 concurrent-session cap all left a
    // legacy cookie working for the rest of its 7-day life.
    //
    // Three comments asserted nothing read it — the writer's said "no
    // `cookies.get('token')` anywhere" while this function did exactly
    // that, twenty lines from its own gate. `LEGACY_JWT_SECRET` reads
    // `env.JWT_SECRET`, a core auth variable set in production, so the
    // `if` that looked like a kill switch was always true.
    //
    // Removing the reader is what makes outstanding cookies inert. The
    // writer is gone too (api/auth/register), and the signup client has
    // always called `signIn('credentials', …)` immediately afterwards, so
    // this cookie was never the session it appeared to be.
    return null;
}

export async function getSessionOrThrow(): Promise<JwtPayload> {
    const session = await getSession();
    if (!session) throw unauthorized();
    return session;
}

export async function getCurrentUser(): Promise<User | null> {
    const session = await getSession();
    if (!session) return null;
    return prisma.user.findUnique({ where: { id: session.userId } });
}

// ─── RBAC helpers (Chunk 1: unified roles) ───

/**
 * Linear hierarchy for standard roles.
 * AUDITOR is sidecar — not in the linear chain.
 */
const ROLE_HIERARCHY: Record<Role, number> = {
    OWNER: 5,
    ADMIN: 4,
    EDITOR: 3,
    AUDITOR: 2,
    READER: 1,
    // #3699 — a sidecar like AUDITOR: READER's rung in the linear chain. Its
    // agent authority lives in its PermissionSet, not here.
    AI_ADMIN: 1,
    // #6041 — below the chain: `hasMinRole(x, 'READER')` is false.
    EXTERNAL_AUDITOR: 0,
    // Infleqt Audit 2a — below the chain, as EXTERNAL_AUDITOR.
    CLIENT: 0,
    // Module map, 8.4f — below the chain, as the two above.
    PROJECT_GUEST: 0,
};

export function hasMinRole(userRole: Role, minRole: Role): boolean {
    return ROLE_HIERARCHY[userRole] >= ROLE_HIERARCHY[minRole];
}

// ─── Permission-based helpers ───

/**
 * Can read tenant/scope data (all roles).
 *
 * Epic 1 — OWNER is strictly superior to ADMIN per CLAUDE.md's RBAC
 * section. These five legacy helpers each include OWNER explicitly
 * because OWNER is the canonical role for every tenant created via
 * `createTenantWithOwner` (and every seed tenant after the GAP-07
 * step-6 alignment). The modern `requirePermission(<key>, ...)` path
 * via `PermissionSet` already treats OWNER correctly (see
 * `src/lib/permissions.ts::getPermissionsForRole`); these helpers
 * are the legacy path used by policies + a few admin-style routes.
 */
export function canRead(role: Role): boolean {
    // AI_ADMIN (#3699) reads like a READER.
    return ['OWNER', 'ADMIN', 'EDITOR', 'READER', 'AUDITOR', 'AI_ADMIN'].includes(role);
}

/** Can write/mutate data (OWNER, ADMIN, EDITOR) */
export function canWrite(role: Role): boolean {
    return ['OWNER', 'ADMIN', 'EDITOR'].includes(role);
}

/** Can perform admin operations (OWNER, ADMIN) */
export function canAdmin(role: Role): boolean {
    return role === 'OWNER' || role === 'ADMIN';
}

/** Can perform audit-specific operations (OWNER, ADMIN, AUDITOR) */
export function canAudit(role: Role): boolean {
    return ['OWNER', 'ADMIN', 'AUDITOR'].includes(role);
}

/** Can export data (OWNER, ADMIN, EDITOR, AUDITOR) */
export function canExport(role: Role): boolean {
    return ['OWNER', 'ADMIN', 'EDITOR', 'AUDITOR'].includes(role);
}

/** Can edit data — alias for canWrite for backward compat */
export function canEdit(role: Role): boolean {
    return canWrite(role);
}

export function requireRole(session: JwtPayload, minRole: Role): void {
    if (!hasMinRole(session.role, minRole)) {
        throw forbidden('Forbidden: insufficient permissions');
    }
}

// ─── Membership-based role checks ───

/**
 * Check if a user has a specific role (or higher) on a tenant.
 * Resolves from TenantMembership table.
 */
export async function hasTenantRole(
    userId: string,
    tenantId: string,
    requiredRole: Role
): Promise<boolean> {
    const membership = await prisma.tenantMembership.findUnique({
        where: { tenantId_userId: { tenantId, userId } },
    });
    if (!membership) return false;
    return hasMinRole(membership.role, requiredRole);
}

// ─── Legacy helpers kept for backward compatibility ───

// One hashing module: these are src/lib/auth/passwords.ts's, re-exported
// for the legacy import path. This file kept its own bcryptjs loader until
// 2026-10-26.
export { hashPassword, verifyPassword } from '@/lib/auth/passwords';

// signToken / verifyToken removed with the legacy `token` cookie they
// existed for. signToken had exactly one caller (api/auth/register) and
// verifyToken had none — the deprecation note above them had already
// spelled out this deletion; what kept it from happening was the belief
// that the cookie was unread, which src/lib/auth.ts's own fallback
// disproved.


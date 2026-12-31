/**
 * SCIM 2.0 User Lifecycle Usecases
 *
 * Maps SCIM user operations to local User + TenantMembership lifecycle.
 *
 * ═══════════════════════════════════════════════════════════════════════
 * LIFECYCLE MAPPING
 * ═══════════════════════════════════════════════════════════════════════
 *
 * SCIM create → create User + TenantMembership (ACTIVE, READER by default)
 *   … for a person who already has an account and is not tied to the
 *     workspace → invite them; they join by accepting (scim-invited-users.ts)
 * SCIM get/list → read User + membership for tenant, and the invited
 * SCIM patch/put → update User fields + membership active/inactive
 * SCIM deactivate (active=false) → set membership status=DEACTIVATED
 * SCIM activate (active=true) → set membership status=ACTIVE
 * SCIM delete → set membership status=DEACTIVATED (soft-delete)
 *
 * ═══════════════════════════════════════════════════════════════════════
 * ROLE MAPPING POLICY
 * ═══════════════════════════════════════════════════════════════════════
 *
 * By default, SCIM provisions users with READER role.
 *
 * Allowed SCIM-to-local role mappings (explicit allow-list):
 *   - "reader"  → READER (default)
 *   - "editor"  → EDITOR
 *   - "auditor" → AUDITOR
 *   - "admin"   → BLOCKED (never via SCIM — requires manual admin action)
 *
 * IdPs can set role via:
 *   PATCH { op: "replace", path: "roles", value: [{ value: "editor" }] }
 *   POST  { ..., "urn:ietf:params:scim:schemas:extension:enterprise:2.0:User": { "department": "editor" } }
 *
 * ═══════════════════════════════════════════════════════════════════════
 * SAFETY INVARIANTS
 * ═══════════════════════════════════════════════════════════════════════
 *
 * 1. SCIM NEVER creates or promotes to ADMIN. The ceiling is
 *    `SCIM_ASSIGNABLE_ROLES` in `@/lib/scim/roles` — ONE list, also read by the
 *    SCIM Groups push path, which used to resolve roles through the Entra
 *    group→role mappings where ADMIN is a legal target (#2200).
 * 1b. SCIM never MUTATES an ADMIN or OWNER membership either — not its role and
 *    (since #2200) not its status. Deactivating an admin is a privileged act.
 * 2. Deactivation is reversible (status=DEACTIVATED, not hard-delete)
 * 3. All operations are tenant-scoped via ScimContext.tenantId
 * 4. Historical records (audit, evidence, tasks) remain intact after deprovisioning
 * 5. All mutations emit structured audit events (SCIM_USER_*)
 * 6. SCIM never makes a member of somebody who belongs elsewhere: a person with
 *    an account of their own joins by accepting an invitation.
 * 7. `User.name` is every workspace's, so SCIM writes it only for a person
 *    this workspace may act for (`@/lib/auth/membership-agreement`).
 */
import prisma from '@/lib/prisma';
import { runInTenantContext } from '@/lib/db-context';
import { Prisma } from '@prisma/client';
import { logger } from '@/lib/observability/logger';
import { hashForLookup } from '@/lib/security/encryption';
import { hashEmailForLog } from '@/lib/auth/security-events';
import { readPersonReach } from '@/lib/auth/membership-agreement';
import { CONFINED_ROLES } from '@/lib/roles';
import { scimRoleForEdition } from '@/lib/scim/edition-role';
import { parseScimEqFilter } from '@/lib/scim/filter';
import { ScimForbiddenError, type ScimContext } from '@/lib/scim/auth';
import {
    SCIM_ASSIGNABLE_ROLES,
    SCIM_DEFAULT_ROLE,
    isScimProtectedRole,
    isScimStatusProtectedRole,
    type ScimAssignableRole,
} from '@/lib/scim/roles';
import { SCIM_SCHEMAS, type ScimUser } from '@/lib/scim/types';
import {
    normaliseScimPatchOperations,
    readScimBoolean,
    type NormalisedScimPatchOperation,
} from '@/lib/scim/patch';
import { buildSystemContext } from '../context-system';
import { emitScimAudit } from '../events/scim-audit';
import { notifyAdminsOfScimStoppedAccess, notifyOwnersOfScimAiAdminDeprovision } from '../notifications/scim-deprovision';
import { lockAuditorIndependence } from './auditor-independence';
import {
    clearStandingInTx,
    reportAuditorsOfEndedMembersInTx,
    standingClearedDetails,
    type HeldStanding,
} from './membership-standing';
import { isActiveMemberLocked, recordStoppedAccessAcross, stopLeaverAccessInTx, type StoppedAccess } from './leaver-access';
import {
    changeInvitedScimUser,
    findScimInviteById,
    inviteScimUser,
    readScimInvitedPeople,
    scimResourceIdOf,
    toInvitedScimUser,
    withdrawScimUser,
} from './scim-invited-users';

// ─── Constants ───────────────────────────────────────────────────────

/**
 * Allow-list for SCIM role mapping, keyed by the lowercased value an IdP sends.
 *
 * DERIVED from `SCIM_ASSIGNABLE_ROLES` rather than spelled out again: the
 * ceiling is now shared with the SCIM Groups push path, and two hand-written
 * copies of "which roles may SCIM assign" is exactly how ADMIN became reachable
 * from one path and not the other (#2200). "admin" and "owner" are absent
 * because they are absent from the ceiling — there is one place to change.
 */
const SCIM_ROLE_MAP: Record<string, ScimAssignableRole> = Object.fromEntries(
    SCIM_ASSIGNABLE_ROLES.map((role) => [role.toLowerCase(), role]),
);

// ─── Membership Protection ───────────────────────────────────────────

/**
 * Refuse a SCIM STATUS write against a membership whose role no SCIM path could
 * itself have assigned (ADMIN / OWNER today). AI_ADMIN is not refused here: a
 * Groups push can assign it, so a deprovision can remove it
 * (`isScimStatusProtectedRole`, #3699 deploy 2).
 *
 * The role writes below already skipped ADMIN. The STATUS writes did not — so a
 * token holder could not change an ADMIN's role but could switch that ADMIN
 * off, which is the more useful half of the two if you are trying to take a
 * tenant's administrators away from it (#2200).
 *
 * This throws rather than skipping silently, unlike the role writes: a DELETE
 * that answers 204 while having written nothing tells the IdP the user was
 * deprovisioned when they were not. `ScimForbiddenError` extends
 * `ScimAuthError`, so every SCIM route's existing catch renders it as a
 * SCIM-shaped 403 with no route change.
 */
function assertScimMayWrite(
    membership: { role: string },
    operation: string,
    userId: string,
    tenantId: string,
): void {
    if (!isScimStatusProtectedRole(membership.role)) return;
    logger.warn('SCIM write refused against a protected membership', {
        component: 'scim', operation, userId, tenantId, role: membership.role,
    });
    throw new ScimForbiddenError(
        `SCIM cannot modify a ${membership.role} membership; change it in the admin UI`,
    );
}

/**
 * After a SCIM write took an AI_ADMIN membership from ACTIVE to DEACTIVATED,
 * tell the workspace's Owners (owner decision, 2026-10-25). AI_ADMIN is the
 * one owner-managed role SCIM may switch off (`isScimStatusProtectedRole`).
 *
 * Best-effort: the deprovision is committed, and a SCIM response that failed
 * over a notification would tell the IdP the user is still active.
 */
async function noticeAiAdminDeprovision(
    tenantId: string,
    before: { id: string; role: string; status: string; userId: string },
    deactivatedAt: Date,
): Promise<void> {
    if (before.role !== 'AI_ADMIN' || before.status !== 'ACTIVE') return;
    try {
        await notifyOwnersOfScimAiAdminDeprovision(prisma, {
            tenantId,
            userId: before.userId,
            membershipId: before.id,
            deactivatedAt,
        });
    } catch (err) {
        logger.warn('SCIM AI-admin deprovision notice failed', {
            component: 'scim', tenantId, userId: before.userId,
            error: err instanceof Error ? err.message : String(err),
        });
    }
}

// ─── Role Resolution ─────────────────────────────────────────────────

/**
 * Safely resolve a SCIM role value to a local Role enum.
 *
 * If the value is not in the allow-list (or is "admin"), returns
 * the default READER role and a warning flag.
 */
export function resolveScimRole(
    scimRoleValue?: string
): { role: ScimAssignableRole; blocked: boolean; requestedRole?: string } {
    if (!scimRoleValue) return { role: SCIM_DEFAULT_ROLE, blocked: false };

    const normalized = scimRoleValue.toLowerCase().trim();
    const mapped = SCIM_ROLE_MAP[normalized];

    if (mapped) return { role: mapped, blocked: false };

    // Attempted to set an unmapped role (e.g. "admin") — block silently
    return {
        role: SCIM_DEFAULT_ROLE,
        blocked: true,
        requestedRole: scimRoleValue,
    };
}

// ─── Helpers ─────────────────────────────────────────────────────────

/**
 * Map a User + TenantMembership to a SCIM User resource. `resourceId` is the
 * id the identity provider was given for this person, when it is not their
 * user id (they joined by a SCIM invitation).
 */
export function toScimUser(
    user: { id: string; email: string; name: string | null; createdAt: Date; updatedAt: Date },
    membership: { status: string; role?: string } | null,
    baseUrl: string,
    resourceId: string = user.id,
): ScimUser {
    const nameParts = (user.name || '').split(' ');
    return {
        schemas: [SCIM_SCHEMAS.User],
        id: resourceId,
        userName: user.email,
        name: {
            formatted: user.name || undefined,
            givenName: nameParts[0] || undefined,
            familyName: nameParts.slice(1).join(' ') || undefined,
        },
        displayName: user.name || user.email,
        emails: [
            { value: user.email, type: 'work', primary: true },
        ],
        active: membership?.status === 'ACTIVE',
        meta: {
            resourceType: 'User',
            created: user.createdAt.toISOString(),
            lastModified: user.updatedAt.toISOString(),
            location: `${baseUrl}/api/scim/v2/Users/${resourceId}`,
        },
    };
}

/** Who a SCIM resource id names here: a member, or a person invited and not joined. */
async function findScimPerson(tenantId: string, resourceId: string) {
    const byUserId = await prisma.tenantMembership.findFirst({
        where: { tenantId, userId: resourceId },
        include: { user: true },
    });
    if (byUserId) return { kind: 'member' as const, membership: byUserId };

    const invite = await findScimInviteById(tenantId, resourceId);
    if (!invite) return null;
    // The invitation's id goes on naming them once they have joined.
    const joined = await prisma.tenantMembership.findFirst({
        where: { tenantId, user: { emailHash: hashForLookup(invite.email) } },
        include: { user: true },
    });
    if (joined) return { kind: 'member' as const, membership: joined };
    return { kind: 'invited' as const, invite };
}

// ─── List Users ──────────────────────────────────────────────────────

export async function scimListUsers(
    ctx: ScimContext,
    baseUrl: string,
    options: { startIndex?: number; count?: number; filter?: string } = {}
) {
    const { startIndex = 1, count = 100, filter } = options;

    const memberWhere: Prisma.TenantMembershipWhereInput = {
        tenantId: ctx.tenantId,
        status: { in: ['ACTIVE', 'DEACTIVATED', 'INVITED'] },
    };

    // THE FILTER IS PART OF THE QUERY (#5208). It used to be applied to the
    // page AFTER skip/take, so a user past the first page was "not found" and
    // the client created a duplicate; and an unrecognised filter fell through
    // to the whole population. `userName` is the email, matched by its lookup
    // hash because the address itself is encrypted; anything else is refused.
    const parsed = parseScimEqFilter(filter, ['userName'] as const);
    const email = parsed?.value.trim().toLowerCase();
    if (email !== undefined) {
        memberWhere.user = { emailHash: hashForLookup(email) };
    }

    const skip = startIndex - 1;
    const take = Math.min(count, 200);
    const [memberships, memberTotal, invited] = await Promise.all([
        prisma.tenantMembership.findMany({
            where: memberWhere,
            include: {
                user: {
                    select: { id: true, email: true, name: true, createdAt: true, updatedAt: true },
                },
            },
            skip,
            take,
            orderBy: { createdAt: 'asc' },
        }),
        prisma.tenantMembership.count({ where: memberWhere }),
        readScimInvitedPeople(ctx.tenantId, baseUrl, email),
    ]);
    const members = memberships.map((m) =>
        toScimUser(m.user, m, baseUrl, invited.resourceIdByUserId.get(m.user.id)));

    // The people who have not joined follow the members, as one sequence: a
    // page takes them where the members end.
    const from = Math.max(0, skip - memberTotal);
    const waiting = invited.notJoined.slice(from, from + Math.max(0, take - members.length));

    return {
        resources: [...members, ...waiting],
        total: memberTotal + invited.notJoined.length,
        startIndex,
    };
}

// ─── Get User ────────────────────────────────────────────────────────

export async function scimGetUser(ctx: ScimContext, resourceId: string, baseUrl: string): Promise<ScimUser | null> {
    const person = await findScimPerson(ctx.tenantId, resourceId);
    if (!person) return null;
    if (person.kind === 'invited') return toInvitedScimUser(person.invite, baseUrl);
    const { user } = person.membership;
    return toScimUser(user, person.membership, baseUrl, await scimResourceIdOf(ctx.tenantId, user));
}

// ─── Create User ─────────────────────────────────────────────────────

export interface ScimCreateUserInput {
    userName: string;
    name?: { givenName?: string; familyName?: string; formatted?: string };
    displayName?: string;
    active?: boolean;
    externalId?: string;
    roles?: Array<{ value: string }>;
}

/** The name the caller sent, however they spelled it. */
function sentName(input: ScimCreateUserInput): string | undefined {
    return input.displayName
        || input.name?.formatted
        || [input.name?.givenName, input.name?.familyName].filter(Boolean).join(' ')
        || undefined;
}

/**
 * The membership that already ties this account to the workspace's own
 * organization: an ACTIVE one in another of its live workspaces. The
 * roles held by a person from outside it (a client, an External auditor, a
 * project's guest) tie nobody. The one that records the person's own joining comes first, so
 * the new membership can carry that record over.
 */
async function findOrganizationTie(tenantId: string, userId: string): Promise<{ acceptedAt: Date | null } | null> {
    const tenant = await prisma.tenant.findUnique({ where: { id: tenantId }, select: { organizationId: true } });
    if (!tenant?.organizationId) return null;
    return prisma.tenantMembership.findFirst({
        where: {
            userId,
            tenantId: { not: tenantId },
            status: 'ACTIVE',
            role: { notIn: [...CONFINED_ROLES] },
            tenant: { organizationId: tenant.organizationId, deletedAt: null },
        },
        orderBy: { acceptedAt: { sort: 'asc', nulls: 'last' } },
        select: { acceptedAt: true },
    });
}

/**
 * `POST /Users`. What it makes depends on who the address belongs to:
 *
 *   - nobody: an account and an ACTIVE membership, at once;
 *   - a member here, or an earlier one: that membership, reactivated;
 *   - a member of another workspace of the same organization: a membership,
 *     at once;
 *   - anybody else with an account: an invitation. They are a member when
 *     they accept it, and `active: false` until then.
 */
export async function scimCreateUser(
    ctx: ScimContext,
    input: ScimCreateUserInput,
    baseUrl: string
): Promise<{ user: ScimUser; created: boolean }> {
    const email = input.userName.toLowerCase();
    const displayName = sentName(input) ?? email.split('@')[0];

    // Resolve role from SCIM input (safe allow-list)
    const roleInput = input.roles?.[0]?.value;
    const resolved = resolveScimRole(roleInput);
    const { blocked, requestedRole } = resolved;
    const role = await scimRoleForEdition(ctx.tenantId, resolved.role);

    if (blocked) {
        // A hash of the address, never the address (#5318): these lines go to
        // the shared operational logs, where nothing redacts them. The
        // tenant-scoped audit row keeps the values.
        logger.warn('SCIM role mapping blocked', {
            component: 'scim', requestedRole, assignedRole: role, identifierHash: hashEmailForLog(email),
        });
    }

    logger.info('SCIM create user', {
        component: 'scim', identifierHash: hashEmailForLog(email), tenantId: ctx.tenantId, role,
    });

    // Check if user already exists
    const existingUser = await prisma.user.findUnique({
        where: { emailHash: hashForLookup(email) },
        select: { id: true, email: true, name: true, createdAt: true, updatedAt: true },
    });

    if (existingUser) {
        const existingMembership = await prisma.tenantMembership.findUnique({
            where: { tenantId_userId: { tenantId: ctx.tenantId, userId: existingUser.id } },
        });

        if (existingMembership) {
            // ── Idempotent: already exists ──
            const needsReactivation =
                existingMembership.status === 'DEACTIVATED' || existingMembership.status === 'REMOVED';
            // The fourth status write. A protected membership is NOT reactivated
            // by a SCIM push: a tenant admin switched that admin off deliberately,
            // and the IdP's directory is not the authority on whether an ADMIN is
            // on. Skipped rather than 403'd — POST /Users is the idempotent create
            // verb, and the response below reports the membership's REAL status,
            // so the IdP is told what actually happened.
            const mayReactivate = needsReactivation && !isScimStatusProtectedRole(existingMembership.role);
            if (needsReactivation && !mayReactivate) {
                logger.warn('SCIM reactivation refused against a protected membership', {
                    component: 'scim', userId: existingUser.id, tenantId: ctx.tenantId,
                    role: existingMembership.role,
                });
            }

            if (mayReactivate) {
                const cleared = await writeMembershipStatus(ctx, existingMembership, 'ACTIVE', null);

                await emitScimAudit(ctx.tenantId, 'SCIM_USER_REACTIVATED', existingUser.id, {
                    previousStatus: existingMembership.status, role: existingMembership.role,
                    tokenLabel: ctx.tokenLabel, ...standingClearedDetails(cleared),
                });

                logger.info('SCIM reactivated existing user', { component: 'scim', userId: existingUser.id });
            }

            return {
                user: toScimUser(
                    existingUser,
                    { status: mayReactivate ? 'ACTIVE' : existingMembership.status },
                    baseUrl,
                    await scimResourceIdOf(ctx.tenantId, existingUser),
                ),
                created: false,
            };
        }

        // An account with no membership here. Only one the organization
        // already has as a member is added; everybody else is asked.
        const tie = await findOrganizationTie(ctx.tenantId, existingUser.id);
        if (!tie) {
            return inviteScimUser(
                ctx,
                { email, role, active: input.active !== false, name: sentName(input) },
                baseUrl,
            );
        }
        const membership = await prisma.tenantMembership.create({
            data: {
                tenantId: ctx.tenantId,
                userId: existingUser.id,
                role,
                status: input.active === false ? 'DEACTIVATED' : 'ACTIVE',
                acceptedAt: tie.acceptedAt,
            },
        });

        await emitScimAudit(ctx.tenantId, 'SCIM_USER_CREATED', existingUser.id, {
            role, existingUser: true, tokenLabel: ctx.tokenLabel,
        });

        return {
            user: toScimUser(
                existingUser,
                membership,
                baseUrl,
                await scimResourceIdOf(ctx.tenantId, existingUser),
            ),
            created: true,
        };
    }

    // Create new user + membership in transaction
    const result = await prisma.$transaction(async (tx) => {
        const newUser = await tx.user.create({
            data: { email, emailHash: hashForLookup(email), name: displayName },
        });

        // No `acceptedAt`: the workspace made this account, the person has
        // not answered for it yet. It limits nothing while they belong to no
        // other customer (`@/lib/auth/membership-agreement`).
        const membership = await tx.tenantMembership.create({
            data: {
                tenantId: ctx.tenantId,
                userId: newUser.id,
                role,
                status: input.active === false ? 'DEACTIVATED' : 'ACTIVE',
            },
        });

        return { user: newUser, membership };
    });

    await emitScimAudit(ctx.tenantId, 'SCIM_USER_CREATED', result.user.id, {
        role, existingUser: false, tokenLabel: ctx.tokenLabel,
    });

    logger.info('SCIM created new user', { component: 'scim', userId: result.user.id, role });

    return {
        user: toScimUser(
            { ...result.user, createdAt: result.user.createdAt, updatedAt: result.user.updatedAt },
            result.membership,
            baseUrl
        ),
        created: true,
    };
}

// ─── Patch User ──────────────────────────────────────────────────────

/**
 * One PatchOp operation AS RECEIVED. `op` is a string, not the three-verb
 * union: it is IdP input, and Entra sends `"Replace"` (#5370).
 * `normaliseScimPatchOperations` validates and lower-cases it.
 */
export interface ScimPatchOperation {
    op: string;
    path?: string;
    value?: unknown;
}

/** What a PATCH asks for, read once for a member and for an invited person. */
interface ScimUserPatch {
    name?: string;
    status?: 'ACTIVE' | 'DEACTIVATED';
    role?: ScimAssignableRole;
    changes: string[];
}

/**
 * Read the operations. `currentName` is the name a lone given or family name
 * is written into: a member's own, and nothing for an invited person, whose
 * account this workspace does not read.
 */
async function readScimUserPatch(
    tenantId: string,
    resourceId: string,
    operations: readonly NormalisedScimPatchOperation[],
    currentName: string | null,
): Promise<ScimUserPatch> {
    const patch: ScimUserPatch = { changes: [] };
    const { changes } = patch;

    for (const op of operations) {
        if (op.op === 'replace' || op.op === 'add') {
            const path = op.path?.toLowerCase();

            if (path === 'active') {
                patch.status = readScimBoolean(op.value, 'active') ? 'ACTIVE' : 'DEACTIVATED';
                changes.push(`active=${patch.status}`);
            } else if (path === 'displayname' || path === 'name.formatted') {
                patch.name = String(op.value);
                changes.push('displayName');
            } else if (path === 'name.givenname') {
                const currentParts = (currentName || '').split(' ');
                currentParts[0] = String(op.value);
                patch.name = currentParts.join(' ');
                changes.push('givenName');
            } else if (path === 'name.familyname') {
                const currentParts = (currentName || '').split(' ');
                if (currentParts.length > 1) {
                    currentParts[currentParts.length - 1] = String(op.value);
                } else {
                    currentParts.push(String(op.value));
                }
                patch.name = currentParts.join(' ');
                changes.push('familyName');
            } else if (path === 'roles') {
                // Role mapping from SCIM — safe allow-list
                const roles = op.value as Array<{ value: string }>;
                if (Array.isArray(roles) && roles.length > 0) {
                    const { role, blocked, requestedRole } = resolveScimRole(roles[0].value);
                    if (blocked) {
                        logger.warn('SCIM role mapping blocked in PATCH', {
                            component: 'scim', requestedRole, userId: resourceId,
                        });
                        changes.push(`role_blocked=${requestedRole}`);
                    } else {
                        patch.role = await scimRoleForEdition(tenantId, role);
                        changes.push(`role=${patch.role}`);
                    }
                }
            } else if (!path) {
                // Root-level replace. Entra's form: `{ op: "Replace", value: { active: false } }`.
                const val = op.value && typeof op.value === 'object' && !Array.isArray(op.value)
                    ? op.value as Record<string, unknown>
                    : undefined;
                if (val) {
                    if ('active' in val) {
                        patch.status = readScimBoolean(val.active, 'active') ? 'ACTIVE' : 'DEACTIVATED';
                        changes.push(`active=${patch.status}`);
                    }
                    if ('displayName' in val) {
                        patch.name = String(val.displayName);
                        changes.push('displayName');
                    }
                    if ('name' in val && typeof val.name === 'object') {
                        const n = val.name as Record<string, string>;
                        patch.name = [n.givenName, n.familyName].filter(Boolean).join(' ') || n.formatted;
                        changes.push('name');
                    }
                }
            }
        }
    }
    return patch;
}

/**
 * PATCH — `op` is matched case-insensitively, `active` is read as a SCIM
 * boolean (`"True"`/`"False"` included, anything else a 400), and an
 * unrecognised `op` is a 400 — all before anything is written. See
 * `@/lib/scim/patch` for why each of those was a silent wrong answer (#5370).
 */
export async function scimPatchUser(
    ctx: ScimContext,
    resourceId: string,
    rawOperations: readonly ScimPatchOperation[],
    baseUrl: string
): Promise<ScimUser | null> {
    const operations = normaliseScimPatchOperations(rawOperations);
    const person = await findScimPerson(ctx.tenantId, resourceId);
    if (!person) return null;

    if (person.kind === 'invited') {
        const asked = await readScimUserPatch(ctx.tenantId, resourceId, operations, null);
        return changeInvitedScimUser(
            ctx,
            person.invite,
            {
                active: asked.status === undefined ? undefined : asked.status === 'ACTIVE',
                role: asked.role,
                name: asked.name?.trim() || undefined,
                operation: 'PATCH',
            },
            baseUrl,
        );
    }

    const { membership } = person;
    const { userId } = membership;
    const patch = await readScimUserPatch(ctx.tenantId, userId, operations, membership.user.name);
    const { status: statusUpdate, role: roleUpdate, changes } = patch;

    // Unlike the status guard below, the rule on a name is NOT narrowed to a
    // real transition: it is asked of the person, not of the value.
    if (patch.name !== undefined) {
        await writeAccountName(ctx, membership, patch.name, 'patch:profile');
    }

    // Apply membership status update
    let cleared: HeldStanding | undefined;
    if (statusUpdate) {
        // Only a REAL transition is refused. A full IdP sync re-pushes
        // `active: true` for every user every cycle; 403-ing that on an ADMIN
        // whose status is already ACTIVE would break routine provisioning
        // without protecting anything.
        if (statusUpdate !== membership.status) {
            assertScimMayWrite(membership, 'patch:active', userId, ctx.tenantId);
        }
        const deactivatedAt = new Date();
        cleared = await writeMembershipStatus(
            ctx,
            membership,
            statusUpdate,
            statusUpdate === 'DEACTIVATED' ? deactivatedAt : null,
        );
        if (statusUpdate === 'DEACTIVATED') {
            await noticeAiAdminDeprovision(ctx.tenantId, membership, deactivatedAt);
        }
    }

    // Apply safe role update (never against a protected membership)
    if (roleUpdate && !isScimProtectedRole(membership.role)) {
        await prisma.tenantMembership.update({
            where: { id: membership.id },
            data: { role: roleUpdate },
        });
    }

    // Determine audit event type
    const auditAction = statusUpdate === 'DEACTIVATED'
        ? 'SCIM_USER_DEACTIVATED'
        : 'SCIM_USER_UPDATED';

    await emitScimAudit(ctx.tenantId, auditAction, userId, {
        changes,
        previousStatus: membership.status,
        newStatus: statusUpdate || membership.status,
        tokenLabel: ctx.tokenLabel,
        ...standingClearedDetails(cleared),
    });

    // Attribute NAMES only (#5318). The audit row holds names only too for the
    // person's display, given and family name (#5950): those entries carry no
    // value, and the row names the person by `entityId` (their user id).
    logger.info('SCIM patched user', {
        component: 'scim', userId, changedAttributes: changes.map((c) => c.split('=')[0]),
    });

    return scimGetUser(ctx, resourceId, baseUrl);
}

/**
 * Write a membership's status, and clear what was given to the membership when
 * that ends it or brings it back (`usecases/membership-standing.ts`). Answers
 * with what was cleared, for the audit row.
 *
 * A push that repeats ACTIVE for an active member ends and brings back
 * nothing, so it stays the one write it always was: a full directory sync
 * sends one for everybody, every cycle.
 */
async function writeMembershipStatus(
    ctx: ScimContext,
    membership: { id: string; userId: string; status: string },
    status: 'ACTIVE' | 'DEACTIVATED',
    deactivatedAt: Date | null,
): Promise<HeldStanding | undefined> {
    const write = { where: { id: membership.id }, data: { status, deactivatedAt } };
    if (status === 'ACTIVE' && membership.status === 'ACTIVE') {
        await prisma.tenantMembership.update(write);
        return undefined;
    }
    const { tenantId } = ctx;
    const systemCtx = buildSystemContext({ tenantId, job: 'scim' });
    const { cleared, stopped } = await runInTenantContext(systemCtx, async (db) => {
        // First, before any row: the member may own an auditor agent.
        await lockAuditorIndependence(db, systemCtx);
        const wasActive = await isActiveMemberLocked(db, tenantId, membership.userId);
        await db.tenantMembership.update(write);
        const cleared = await clearStandingInTx(db, { tenantId, userId: membership.userId });
        // The keys and links they made end with it, on the push that ends it. A
        // directory repeats itself about people who left long ago, and theirs
        // are stopped by hand (owner decision 2026-12-29, 5).
        const stopped: StoppedAccess[] = wasActive ? await stopLeaverAccessInTx(db, systemCtx, { tenantIds: [tenantId], userIds: [membership.userId] }) : [];
        if (status === 'DEACTIVATED') await reportAuditorsOfEndedMembersInTx(db, systemCtx, cleared);
        return { cleared: cleared[0], stopped };
    });
    await recordStoppedAccessAcross({ userId: null, actorType: 'SCIM' }, 'DIRECTORY_SYNC', stopped);
    await noticeStoppedAccess(tenantId, membership, deactivatedAt ?? new Date(), stopped);
    return cleared;
}

/** No dialog said what stops here, so the Owners and Admins are told after. Best-effort, as the notice above is and for its reason. */
async function noticeStoppedAccess(tenantId: string, membership: { id: string; userId: string }, at: Date, stopped: readonly StoppedAccess[]): Promise<void> {
    if (stopped.length === 0) return;
    try {
        await notifyAdminsOfScimStoppedAccess(prisma, {
            tenantId, userId: membership.userId, membershipId: membership.id, at, stopped: stopped.flatMap((s) => s.stopped),
        });
    } catch (err) {
        logger.warn('SCIM stopped-access notice failed', {
            component: 'scim', tenantId, userId: membership.userId,
            error: err instanceof Error ? err.message : String(err),
        });
    }
}

/**
 * Does this user hold a role SCIM does not manage ANYWHERE, not just in the
 * caller's tenant? The STATUS and ROLE writes ask about the membership here,
 * because both fields live on it. A name is on the account, so its question
 * is about every workspace.
 *
 * Cost, stated so it is a decision and not an accident: a user who is an admin
 * in ANY tenant stops having their display name synced by every tenant's IdP.
 */
async function isUserProtectedInAnyTenant(userId: string): Promise<boolean> {
    const protectedMemberships = await prisma.tenantMembership.count({
        where: {
            userId,
            status: 'ACTIVE',
            role: { notIn: [...SCIM_ASSIGNABLE_ROLES] },
        },
    });
    return protectedMemberships > 0;
}

/**
 * Write the display name a PATCH or PUT sent, where this workspace's identity
 * provider may name the person.
 *
 * `User.name` is what every workspace shows, so the write needs both: the
 * person holds no role SCIM does not manage, anywhere, and an act of this
 * workspace may reach their account (they joined it themselves, or belong to
 * no other customer).
 *
 * SKIPPED, not refused. `docs/admin-rbac-scim.md` documents a PUT against a
 * protected membership as SUCCEEDING with the role "silently skipped", and a
 * 403 here would fail every routine IdP sync cycle for those people. The
 * response carries the name the account really has.
 */
async function writeAccountName(
    ctx: ScimContext,
    membership: { userId: string; role: string },
    name: string,
    operation: string,
): Promise<void> {
    const { userId } = membership;
    const [isProtected, reach] = await Promise.all([
        isUserProtectedInAnyTenant(userId),
        readPersonReach(ctx.tenantId, userId),
    ]);
    if (isProtected || reach !== 'EVERYWHERE') {
        logger.warn('SCIM profile write skipped', {
            component: 'scim', operation, userId, tenantId: ctx.tenantId,
            role: membership.role, reason: isProtected ? 'protected_membership' : 'person_belongs_elsewhere',
        });
        return;
    }
    await prisma.user.update({ where: { id: userId }, data: { name } });
}

// ─── Put User (full replace) ─────────────────────────────────────────

export async function scimPutUser(
    ctx: ScimContext,
    resourceId: string,
    input: ScimCreateUserInput,
    baseUrl: string
): Promise<ScimUser | null> {
    const person = await findScimPerson(ctx.tenantId, resourceId);
    if (!person) return null;

    if (person.kind === 'invited') {
        const asked = input.roles?.[0]?.value ? resolveScimRole(input.roles[0].value) : null;
        return changeInvitedScimUser(
            ctx,
            person.invite,
            {
                active: input.active !== false,
                role: asked && !asked.blocked ? await scimRoleForEdition(ctx.tenantId, asked.role) : undefined,
                name: sentName(input),
                operation: 'PUT',
            },
            baseUrl,
        );
    }

    const { membership } = person;
    const { userId } = membership;

    await writeAccountName(ctx, membership, sentName(input) ?? input.userName.split('@')[0], 'put:profile');

    const newStatus = input.active === false ? 'DEACTIVATED' : 'ACTIVE';
    let cleared: HeldStanding | undefined;
    if (membership.status !== newStatus) {
        assertScimMayWrite(membership, 'put:active', userId, ctx.tenantId);
        const deactivatedAt = new Date();
        cleared = await writeMembershipStatus(
            ctx,
            membership,
            newStatus,
            newStatus === 'DEACTIVATED' ? deactivatedAt : null,
        );
        if (newStatus === 'DEACTIVATED') {
            await noticeAiAdminDeprovision(ctx.tenantId, membership, deactivatedAt);
        }
    }

    // Safe role mapping for PUT
    if (input.roles?.[0]?.value && !isScimProtectedRole(membership.role)) {
        const { role, blocked } = resolveScimRole(input.roles[0].value);
        if (!blocked) {
            await prisma.tenantMembership.update({
                where: { id: membership.id },
                data: { role: await scimRoleForEdition(ctx.tenantId, role) },
            });
        }
    }

    const auditAction = newStatus === 'DEACTIVATED' ? 'SCIM_USER_DEACTIVATED' : 'SCIM_USER_UPDATED';
    await emitScimAudit(ctx.tenantId, auditAction, userId, {
        active: input.active, previousStatus: membership.status,
        tokenLabel: ctx.tokenLabel, ...standingClearedDetails(cleared),
    });

    return scimGetUser(ctx, resourceId, baseUrl);
}

// ─── Delete User (soft-delete via deactivation) ──────────────────────

export async function scimDeleteUser(ctx: ScimContext, resourceId: string): Promise<boolean> {
    const person = await findScimPerson(ctx.tenantId, resourceId);
    if (!person) return false;

    if (person.kind === 'invited') {
        await withdrawScimUser(ctx, person.invite, 'DELETE');
        return true;
    }

    const { membership } = person;
    const { userId } = membership;

    assertScimMayWrite(membership, 'delete', userId, ctx.tenantId);

    const deactivatedAt = new Date();
    const cleared = await writeMembershipStatus(ctx, membership, 'DEACTIVATED', deactivatedAt);
    await noticeAiAdminDeprovision(ctx.tenantId, membership, deactivatedAt);

    await emitScimAudit(ctx.tenantId, 'SCIM_USER_DEACTIVATED', userId, {
        previousStatus: membership.status,
        method: 'DELETE',
        tokenLabel: ctx.tokenLabel,
        ...standingClearedDetails(cleared),
    });

    logger.info('SCIM deactivated user', { component: 'scim', userId, tenantId: ctx.tenantId });
    return true;
}

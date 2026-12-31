/* eslint-disable @typescript-eslint/no-explicit-any -- test doubles that stand
 * in for a Prisma client; the file-level disable is this repo's standard for
 * the shape. */
/**
 * Who writes the PROJECT_GUEST role: ONE writer, the invitation to a project and its
 * redemption (`usecases/tenant-invites.ts`, module map 8.4g), and nothing else.
 *
 * `Role` is a database enum, so the value landed in two deploys, as AI_ADMIN,
 * EXTERNAL_AUDITOR and CLIENT did: a container whose Prisma client predates a
 * value fails every read that meets it. 8.4f brought the value, every reader and the
 * gates; this writer opens a release later. A second one is a reviewed change to
 * `WRITERS`.
 *
 * Two halves, as `client-role-writers.test.ts`:
 *
 *   STRUCTURE: every file whose CODE (comments stripped) names the value is listed
 *   with its reason; only `WRITERS` writes it to a membership or an invitation, in any
 *   spelling, in `src`, and no seed, script or migration does; no writers' list
 *   carries it; every list that REFUSES does.
 *
 *   BEHAVIOUR: every other writer of a membership's role refuses it, its own makes no
 *   membership of an invitation that opens no project, and a membership
 *   that holds it is never moved into another role. Why both: a guest is a person of
 *   another company, whose whole reach is a list of routes and a level per project,
 *   which no role of the workspace has.
 */
import { strictMock } from '../helpers/strict-mock';

jest.mock('@/app-layer/usecases/active-maker', () => jest.requireActual('../helpers/leaver-access-double').anActiveMaker());
jest.mock('@/lib/db-context', () => ({ runInTenantContext: jest.fn() }));
jest.mock('@/app-layer/events/audit', () => ({ logEvent: jest.fn().mockResolvedValue(undefined) }));
jest.mock('@/lib/audit', () =>
    strictMock('@/lib/audit', jest.requireActual('@/lib/audit'), {
        appendAuditEntry: jest.fn().mockResolvedValue({ id: 'a', entryHash: 'h', previousHash: null }),
        appendAuditEntryOrQueue: jest.fn().mockResolvedValue({ recorded: 'chain', auditId: 'a' }),
    }),
);
/** The Islestone module's say in an invitation that is redeemed: what it opens. */
const mockHook = { opens: jest.fn(), hold: jest.fn(), settle: jest.fn() };
jest.mock('@/lib/modules/guest-invites', () => strictMock('@/lib/modules/guest-invites', jest.requireActual('@/lib/modules/guest-invites'), { loadGuestInvites: async () => mockHook }));
const prismaMock = {
    // The redeemer's own account, asked for before any claim.
    user: { findUnique: jest.fn(async () => ({ id: 'u-1' })) },
    tenant: { findUnique: jest.fn() },
    tenantMembership: { findFirst: jest.fn() },
    tenantInvite: { updateMany: jest.fn(), findUnique: jest.fn(), findMany: jest.fn() },
    $transaction: jest.fn(),
};
jest.mock('@/lib/prisma', () => ({ __esModule: true, prisma: prismaMock, default: prismaMock }));

import { readFileSync } from 'fs';

import { repoFiles, repoRelative } from '../helpers/repo-files';
import { codeOf } from '../helpers/source-blocks';
import { makeRequestContext } from '../helpers/make-context';
import {
    ASSIGNABLE_TENANT_ROLES,
    BUILT_IN_SCOPE_ROLES,
    CAMPAIGN_MODIFY_ROLES,
    CONFINED_ROLES,
    MEMBER_ROLE_CHANGE_ROLES,
    OWNER_MANAGED_ROLES,
    TENANT_ROLES,
    mayCarryCustomRole,
} from '@/lib/roles';
import { runInTenantContext } from '@/lib/db-context';
import { PROJECT_GUEST_ROLE_CHANGE_REFUSAL, updateTenantMemberRole } from '@/app-layer/usecases/tenant-admin';
import {
    PROJECT_GUEST_INVITE_ACTIVE_MEMBER,
    PROJECT_GUEST_INVITE_OPENS_NOTHING,
    PROJECT_GUEST_MEMBERSHIP_STAYS_A_GUEST,
    PROJECT_GUEST_WAS_DEACTIVATED,
    createInviteToken,
    redeemInvite,
} from '@/app-layer/usecases/tenant-invites';
import { CONFINED_MEMBERSHIP_IS_NO_OWNER, transferTenantOwnership } from '@/app-layer/usecases/tenant-lifecycle';
import { SubmitDecisionSchema } from '@/app-layer/schemas/access-review.schemas';
import { closeAccessReview, submitDecision } from '@/app-layer/usecases/access-review';
import { createCustomRole } from '@/app-layer/usecases/custom-roles';
import { MODULE_ROLE_CONFINED_ROLE, setMembershipModuleRole } from '@/app-layer/usecases/module-roles';
import { getPermissionsForRole } from '@/lib/permissions';
import { SCIM_ASSIGNABLE_ROLES, SCIM_GROUP_ASSIGNABLE_ROLES, isScimStatusProtectedRole } from '@/lib/scim/roles';
import { resolveScimRole } from '@/app-layer/usecases/scim-users';
import { ENTRA_MAPPABLE_ROLES, EntraGroupMappingCreateSchema } from '@/app-layer/schemas/entra-group-mapping.schemas';
import { NEVER_GROUP_MAPPED_ROLES, resolveRoleFromGroups } from '@/lib/auth/entra-role-mapping';
import { syncEntraMembershipRole, type EntraSyncDb } from '@/lib/auth/entra-group-sync';
import { TRANSFER_RECIPIENT_MEMBERSHIP_ROLES } from '@/lib/agentic/ownership-transfer';
import { UpsertSsoConfigInput } from '@/app-layer/schemas/sso-config.schemas';
import { MEMBER_DECISION_REFUSAL } from '@/lib/access-review/member-decision-rules';
import { AUDIT_EDITION_TENANT_ROLES } from '@/lib/edition/roles';
import { MODULE_ROLE_LAYERS } from '@/lib/modules/role-layers';
import { PM_ASSIGNABLE_MODULE_ROLES, PM_GROUP_MODULE_ROLES, defaultPmRole, resolvePmRole } from '@/lib/modules/pm/contract/roles';

const mockRunInTx = runInTenantContext as jest.MockedFunction<any>;

// ─── STRUCTURE ─────────────────────────────────────────────────────

/** Files whose code names PROJECT_GUEST, and why. None of them writes it to a role. */
const NAMING_FILES: Readonly<Record<string, string>> = {
    'src/lib/roles.ts': 'TENANT_ROLES (readers), BUILT_IN_SCOPE_ROLES, CONFINED_ROLES, and its unassignable wording',
    'src/lib/permissions.ts': 'getPermissionsForRole: noPermissions(); a listed request gets its keys from the server',
    'src/lib/tenant-context.ts': 'ROLE_ORDER: rung 0',
    'src/lib/auth.ts': 'ROLE_HIERARCHY: rung 0',
    'src/lib/agentic/agent-authority.ts': 'ROLE_RANK: rung 0, a label only',
    'src/lib/modules/layered-admin-section.ts': 'LAYERED_ADMIN_SECTION_REFUSED_ROLES: no module admin section',
    'src/lib/modules/pm/contract/roles.ts': 'defaultPmRole and resolvePmRole: GUEST in the module, always and only',
    'src/lib/auth/entra-role-mapping.ts': 'ROLE_SENIORITY, and NEVER_GROUP_MAPPED_ROLES',
    'src/lib/auth/workspace-mfa.ts': 'effectiveMfaPolicy: a guest always owes an MFA code; reads only',
    'src/lib/auth/guard.ts': 'isProjectGuestAt: the edge gate (middleware step 5a-guest) reads the role from the claim',
    'src/lib/auth/sign-in-destinations.ts': 'workspaceHome: the front door is the projects list',
    'src/lib/server/external-auditor-frame.server.ts': 'the (app) frame admits it to a listed page and sends it home from every other',
    'src/lib/server/tenant-context.server.ts': 'the frame’s own permissions, those of the page on the list',
    'src/lib/server/module-grants.server.ts': 'a guest keeps no module seat (question 39)',
    'src/app-layer/context.ts': 'getTenantCtx holds it to the list, getLegacyCtx refuses it',
    'src/app-layer/usecases/tenant-admin.ts': 'the members page refuses a change OUT of it; the module ends the membership of a guest with no project left; the picker of people leaves a guest out',
    'src/app-layer/usecases/task.ts': 'a guest is nobody’s assignee or reviewer: assertActiveMembers refuses it; reads only',
    'src/app-layer/usecases/module-guests.ts': 'how many guests there are and who still has an invitation; reads only',
    'src/app-layer/repositories/pm/PmMemberRepository.ts': 'who of the workspace is a guest, for its sight and its emails; reads only',
    'src/app-layer/repositories/pm/GuestRepository.ts': 'the invitations of guests that wait; reads only',
    'src/app-layer/repositories/pm/ProjectAccessRepository.ts': 'whether the workspace has a guest at all; reads only',
    'src/app-layer/usecases/access-review.ts': 'a campaign never MODIFIES it (submission and close)',
    'src/app-layer/usecases/audit-evidence-requests.ts': 'an evidence request’s emails leave a guest out; reads only',
    'src/app-layer/notifications/evidence-request.ts': 'mayHearOfEvidenceRequest: a guest hears of none; reads only',
    'src/app-layer/notifications/digest-dispatcher.ts': 'resolveRecipients: the workspace’s digests are never sent to a guest; reads only',
    'src/app-layer/jobs/evidence-request-due-notification.ts': 'the due email leaves a guest out; reads only',
    'src/lib/auth/ended-guest.ts': 'where a guest’s access ended, for the page that says so; reads only',
    'src/app/no-tenant/page.tsx': 'its words to somebody who is only a guest',
    'src/app/t/[tenantSlug]/(app)/admin/members/page.tsx': 'a badge tone; no role editor on the row',
    'src/app/t/[tenantSlug]/(app)/admin/rbac/page.tsx': 'the permission matrix, whose table names every role; its own column',
};

/** Files that WRITE it to an invitation or a membership. */
const WRITERS: Readonly<Record<string, string>> = {
    'src/app-layer/usecases/tenant-invites.ts': 'writeProjectGuestInviteInTx (the invitation to a project) and its redemption; every other invitation refuses to move a guest',
};

/** And those that write a level: the place in a project, and the one an invitation offers. The module's `usecases/pm/project-guests.ts` and `guest-invitation.ts` call them. */
const LEVEL_WRITERS: Readonly<Record<string, string>> = {
    'src/app-layer/repositories/pm/GuestRepository.ts': 'offer: a project of an invitation that waits',
    'src/app-layer/repositories/pm/ProjectAccessRepository.ts': 'putGuestIn: a guest whose membership stands',
};

const namesGuest = (code: string) => /(['"`])PROJECT_GUEST\1|\.PROJECT_GUEST\b|(?<![\w.$])PROJECT_GUEST\s*:/.test(code);

/** A write of the value to a role column, in any spelling this repo uses. */
const WRITES_GUEST: readonly RegExp[] = [
    /\brole\s*:\s*(?:Role\.PROJECT_GUEST|\$Enums\.Role\.PROJECT_GUEST|(['"`])PROJECT_GUEST\1|PROJECT_GUEST\b)/,
    /\b(?:modifiedToRole|jitDefaultRole|baseRole)\s*:\s*(?:Role\.PROJECT_GUEST|(['"`])PROJECT_GUEST\1)/,
    /"role"\s*=\s*'PROJECT_GUEST'/i,
    /'PROJECT_GUEST'\s*::\s*"Role"/,
];

/** The module's half: a stored GUEST, and a level in a project. */
const WRITES_THE_MODULES_HALF: readonly RegExp[] = [
    /\brole\s*:\s*(['"`])GUEST\1/,
    /\bguestLevel\s*:\s*(?:(['"`])(?:READ|COMMENT|CONTRIBUTE)\1|input\b)/,
    /\b(?:projectMember|projectGuestInvite)\s*\.\s*(?:create|update|upsert)\w*\s*\([^;]*\bguestLevel\b/,
    /"guestLevel"\s*=/,
];

const srcFiles = repoFiles({ under: 'src', extensions: ['.ts', '.tsx'] }).map((abs) => ({
    rel: repoRelative(abs),
    code: codeOf(readFileSync(abs, 'utf8')),
}));

/** SQL comments are `--` to end of line; JavaScript's are stripped by `codeOf`. */
const sqlCode = (text: string) => text.replace(/--[^\n]*/g, '');

/** As the Client's: an UPDATE that SETs it or an INSERT naming it, within one statement. */
const SQL_WRITES_GUEST: readonly RegExp[] = [/\bUPDATE\b[^;]*\bSET\b[^;]*"role"\s*=\s*'PROJECT_GUEST'/i, /\bINSERT\s+INTO\b[^;]*'PROJECT_GUEST'/i];
const writesGuest = (f: { rel: string; code: string }) => (f.rel.endsWith('.sql') ? SQL_WRITES_GUEST : WRITES_GUEST).some((re) => re.test(f.code));

const outsideFiles = [
    ...repoFiles({ under: 'prisma', extensions: ['.ts', '.mjs', '.js', '.sql'] }),
    ...repoFiles({ under: 'scripts', extensions: ['.ts', '.mjs', '.js', '.cjs', '.sql'] }),
].map((abs) => {
    const text = readFileSync(abs, 'utf8');
    return { rel: repoRelative(abs), code: abs.endsWith('.sql') ? sqlCode(text) : codeOf(text) };
});

describe('STRUCTURE: one writer of PROJECT_GUEST', () => {
    it('the population is real', () => {
        expect(srcFiles.length).toBeGreaterThan(1000);
        expect(outsideFiles.filter((f) => f.rel.endsWith('/migration.sql')).length).toBeGreaterThan(100);
        expect(outsideFiles.filter((f) => f.rel.startsWith('scripts/')).length).toBeGreaterThan(50);
    });

    it('every file whose code names it is listed, and every listed file still does', () => {
        const naming = srcFiles.filter((f) => namesGuest(f.code)).map((f) => f.rel);
        expect(naming.sort()).toEqual([...Object.keys(NAMING_FILES), ...Object.keys(WRITERS)].sort());
    });

    it('no other file of the application writes it to a membership or an invitation, in any spelling', () => {
        expect(srcFiles.filter((f) => WRITES_GUEST.some((re) => re.test(f.code))).map((f) => f.rel)).toEqual(Object.keys(WRITERS));
    });

    it('no seed, script or migration writes it either', () => {
        expect(outsideFiles.filter(writesGuest).map((f) => f.rel)).toEqual([]);
    });

    it('nor does anything store a module’s GUEST, and a level in a project has the two writers', () => {
        const writes = [...srcFiles, ...outsideFiles.filter((f) => !f.rel.endsWith('.sql'))].filter((f) => WRITES_THE_MODULES_HALF.some((re) => re.test(f.code)));
        expect(writes.map((f) => f.rel)).toEqual(Object.keys(LEVEL_WRITERS));
        for (const sample of ["{ role: 'GUEST' }", "{ guestLevel: 'READ' }", '{ guestLevel: input.level }', `SET "guestLevel" = 'READ'`, 'db.projectMember.create({ data: { userId, guestLevel } })', 'db.projectGuestInvite.update({ data: { guestLevel: next } })']) {
            expect({ sample, caught: WRITES_THE_MODULES_HALF.some((re) => re.test(sample)) }).toEqual({ sample, caught: true });
        }
    });

    it('the write detectors are not blind, and a reader is not a write', () => {
        for (const sample of [
            "data: { role: 'PROJECT_GUEST' }",
            'data: { role: Role.PROJECT_GUEST }',
            'data: { role: PROJECT_GUEST }',
            "modifiedToRole: 'PROJECT_GUEST'",
            `UPDATE "TenantMembership" SET "role" = 'PROJECT_GUEST'`,
            `VALUES ('PROJECT_GUEST'::"Role")`,
        ]) {
            expect({ sample, caught: WRITES_GUEST.some((re) => re.test(sample)) }).toEqual({ sample, caught: true });
        }
        expect(WRITES_GUEST.some((re) => re.test("if (m.role === 'PROJECT_GUEST')"))).toBe(false);
        const sql = (code: string) => writesGuest({ rel: 'x/migration.sql', code });
        expect(sql(`UPDATE "TenantMembership" SET "role" = 'PROJECT_GUEST' WHERE id = 'm'`)).toBe(true);
        expect(sql(`INSERT INTO "TenantMembership" ("role") VALUES ('PROJECT_GUEST')`)).toBe(true);
        expect(sql(`ALTER TYPE "Role" ADD VALUE 'PROJECT_GUEST'`)).toBe(false);
        expect(sql(`BEFORE INSERT OR UPDATE OF "role" ON t; IF v_role = 'PROJECT_GUEST' THEN`)).toBe(false);
    });

    it('no writers’ list carries it; every refusing list does', () => {
        expect(TENANT_ROLES).toContain('PROJECT_GUEST');
        for (const [name, writersList] of Object.entries({
            ASSIGNABLE_TENANT_ROLES,
            MEMBER_ROLE_CHANGE_ROLES,
            CAMPAIGN_MODIFY_ROLES,
            SCIM_ASSIGNABLE_ROLES,
            SCIM_GROUP_ASSIGNABLE_ROLES,
            ENTRA_MAPPABLE_ROLES,
            TRANSFER_RECIPIENT_MEMBERSHIP_ROLES,
            OWNER_MANAGED_ROLES,
            AUDIT_EDITION_TENANT_ROLES,
        })) {
            expect({ name, carries: ([...writersList] as readonly string[]).includes('PROJECT_GUEST') }).toEqual({ name, carries: false });
        }
        expect(BUILT_IN_SCOPE_ROLES as readonly string[]).toContain('PROJECT_GUEST');
        expect(CONFINED_ROLES as readonly string[]).toContain('PROJECT_GUEST');
        expect(NEVER_GROUP_MAPPED_ROLES).toContain('PROJECT_GUEST');
        expect(isScimStatusProtectedRole('PROJECT_GUEST')).toBe(true);
    });

    it('nor can the module’s GUEST be given to a member, by a person or by a group', () => {
        expect([...PM_ASSIGNABLE_MODULE_ROLES, ...PM_GROUP_MODULE_ROLES]).not.toContain('GUEST');
        for (const layer of Object.values(MODULE_ROLE_LAYERS)) {
            expect({ module: layer?.module, gives: layer?.assignableRoles.includes('GUEST') }).toEqual({ module: layer?.module, gives: false });
        }
        // It is the one the role brings with it, and no other role reaches it, whatever a row says.
        expect(defaultPmRole('PROJECT_GUEST')).toBe('GUEST');
        for (const role of TENANT_ROLES) {
            expect({ role, asGuest: resolvePmRole('GUEST', role) === 'GUEST' }).toEqual({ role, asGuest: role === 'PROJECT_GUEST' });
        }
        for (const stored of [null, 'OWNER', 'MEMBER', 'GUEST', 'a role of tomorrow']) expect(resolvePmRole(stored, 'PROJECT_GUEST')).toBe('GUEST');
    });
});

// ─── BEHAVIOUR ─────────────────────────────────────────────────────

const owner = () => makeRequestContext('OWNER', { tenantId: 'tenant-1', userId: 'owner-1' });
const NOT_HERE = /PROJECT_GUEST role cannot be assigned here/;

/** One membership row, and every write a caller makes of it. */
function membershipDb(role: string, extra: Record<string, unknown> = {}) {
    const written = jest.fn();
    const row = { id: 'm-1', userId: 'u-1', tenantId: 'tenant-1', role, status: 'ACTIVE', customRoleId: null, user: { id: 'u-1', email: 'u@x' }, ...extra };
    const db = {
        $executeRawUnsafe: jest.fn().mockResolvedValue(0),
        user: { findUnique: jest.fn().mockResolvedValue({ id: 'u-1' }) },
        tenantMembership: {
            findFirst: jest.fn().mockResolvedValue(row),
            findUnique: jest.fn().mockResolvedValue(row),
            update: written,
            updateMany: written,
            upsert: written,
            create: written,
        },
        tenantInvite: { findUnique: jest.fn().mockResolvedValue(null), findFirst: jest.fn().mockResolvedValue(null), upsert: written, create: written },
        tenantModuleRole: { findUnique: jest.fn().mockResolvedValue(null), create: written, updateMany: written },
    };
    return { db, written };
}
const inTx = (db: unknown) => mockRunInTx.mockImplementation(async (_ctx: unknown, fn: (tx: unknown) => unknown) => fn(db));

beforeEach(() => {
    jest.clearAllMocks();
    mockRunInTx.mockImplementation(async () => {
        throw new Error('the database was reached');
    });
});

describe('BEHAVIOUR: every other writer refuses it', () => {
    it('the members page refuses it as a target, for an OWNER, before the database', async () => {
        await expect(updateTenantMemberRole(owner(), { membershipId: 'm-1', role: 'PROJECT_GUEST' })).rejects.toThrow(NOT_HERE);
        expect(mockRunInTx).not.toHaveBeenCalled();
    });

    it('an invitation refuses it before the database', async () => {
        await expect(createInviteToken(owner(), { email: 'x@example.com', role: 'PROJECT_GUEST' as never })).rejects.toThrow(NOT_HERE);
        expect(mockRunInTx).not.toHaveBeenCalled();
    });

    it('its own invitation makes no membership when it opens no project', async () => {
        prismaMock.tenantInvite.updateMany.mockResolvedValue({ count: 1 });
        prismaMock.tenantInvite.findUnique.mockResolvedValue({
            id: 'inv-1',
            tenantId: 'tenant-1',
            email: 'x@example.com',
            role: 'PROJECT_GUEST',
            invitedById: 'owner-1',
            clientLevel: null,
            createdAt: new Date(),
        });
        prismaMock.tenant.findUnique.mockResolvedValue({ id: 'tenant-1', organizationId: null, organization: null });
        // The write of the membership comes first, because the project's row needs it: the refusal undoes both.
        const { db, written } = membershipDb('PROJECT_GUEST');
        db.tenantMembership.findUnique.mockResolvedValue(null);
        Object.assign(db, { tenant: prismaMock.tenant });
        written.mockResolvedValue({ id: 'm-1', role: 'PROJECT_GUEST' });
        const committed = jest.fn();
        prismaMock.$transaction.mockImplementation(async (fn: (tx: unknown) => unknown) => {
            const done = await fn(db);
            committed();
            return done;
        });
        mockHook.settle.mockResolvedValue({ projectIds: [], afterCommit: jest.fn() });
        const refused = await redeemInvite({ token: 't', userId: 'u-1', userEmail: 'x@example.com' }).then(() => 'joined', (e: any) => e.details?.reason ?? e.message);
        expect([refused, committed.mock.calls.length]).toEqual([PROJECT_GUEST_INVITE_OPENS_NOTHING, 0]);
        expect(mockHook.hold.mock.invocationCallOrder[0]!).toBeLessThan(db.tenantMembership.findUnique.mock.invocationCallOrder[0]!);
    });

    it.each([
        ['somebody of the workspace', { role: 'READER', status: 'ACTIVE' }, PROJECT_GUEST_INVITE_ACTIVE_MEMBER],
        ['somebody whose other role has ended', { role: 'EDITOR', status: 'DEACTIVATED' }, PROJECT_GUEST_INVITE_ACTIVE_MEMBER],
        ['a guest whom an administrator turned off', { role: 'PROJECT_GUEST', status: 'DEACTIVATED' }, PROJECT_GUEST_WAS_DEACTIVATED],
    ])('nor does it move %s', async (_who, current, reason) => {
        prismaMock.tenantInvite.updateMany.mockResolvedValue({ count: 1 });
        prismaMock.tenantInvite.findUnique.mockResolvedValue({ id: 'inv-1', tenantId: 'tenant-1', email: 'x@example.com', role: 'PROJECT_GUEST', invitedById: 'owner-1', clientLevel: null, createdAt: new Date() });
        prismaMock.tenant.findUnique.mockResolvedValue({ id: 'tenant-1', organizationId: null, organization: null });
        const { db, written } = membershipDb(current.role, current);
        prismaMock.$transaction.mockImplementation(async (fn: (tx: unknown) => unknown) => fn(db));
        expect(await redeemInvite({ token: 't', userId: 'u-1', userEmail: 'x@example.com' }).then(() => 'joined', (e: any) => e.details?.reason ?? e.message)).toBe(reason);
        expect(written).not.toHaveBeenCalled();
        expect(mockHook.settle).not.toHaveBeenCalled();
    });

    it('an access review’s MODIFY cannot target it', () => {
        expect(SubmitDecisionSchema.safeParse({ decision: 'MODIFY', modifiedToRole: 'PROJECT_GUEST' }).success).toBe(false);
    });

    it('a custom role cannot be built on it, and it never carries one', async () => {
        await expect(
            createCustomRole(owner(), { name: 'Outside', baseRole: 'PROJECT_GUEST' as never, permissionsJson: getPermissionsForRole('READER') }),
        ).rejects.toThrow(/Invalid base role: PROJECT_GUEST/);
        expect(mayCarryCustomRole('PROJECT_GUEST')).toBe(false);
    });

    it('SCIM: a directory asking for it gets the default role, flagged blocked', () => {
        expect(resolveScimRole('PROJECT_GUEST')).toEqual({ role: 'READER', blocked: true, requestedRole: 'PROJECT_GUEST' });
    });

    it('Entra: the schema refuses a mapping to it, and a stored one never wins', () => {
        const aadGroupId = '00000000-0000-4000-8000-000000000001';
        expect(EntraGroupMappingCreateSchema.safeParse({ aadGroupId, role: 'PROJECT_GUEST' }).success).toBe(false);
        const r = resolveRoleFromGroups(
            ['g-x', 'g-r'],
            [
                { aadGroupId: 'g-x', role: 'PROJECT_GUEST', priority: 1000 },
                { aadGroupId: 'g-r', role: 'READER', priority: 0 },
            ] as never,
        );
        expect(JSON.stringify(r)).not.toContain('"PROJECT_GUEST"');
    });

    it('SSO: the role a first sign-in gives cannot be it', () => {
        const refusedFields = (jitDefaultRole: string) =>
            UpsertSsoConfigInput.safeParse({ name: 'IdP', type: 'OIDC', config: {}, allowJitProvisioning: true, jitDefaultRole }).error?.issues.map((i) => i.path[0]) ?? [];
        expect(refusedFields('READER')).not.toContain('jitDefaultRole');
        expect(refusedFields('PROJECT_GUEST')).toContain('jitDefaultRole');
    });
});

describe('BEHAVIOUR: a membership that holds it is moved into no other role', () => {
    const refusedFor = (p: Promise<unknown>) => p.then(() => 'written', (e: any) => e.details?.reason ?? e.message);

    it('by the members page', async () => {
        const { db, written } = membershipDb('PROJECT_GUEST');
        inTx(db);
        await expect(updateTenantMemberRole(owner(), { membershipId: 'm-1', role: 'EDITOR' })).rejects.toMatchObject({
            status: 409,
            details: { reason: PROJECT_GUEST_ROLE_CHANGE_REFUSAL },
        });
        expect(written).not.toHaveBeenCalled();
    });

    it('by an invitation of the workspace, to a guest whose membership has ended', async () => {
        const { db, written } = membershipDb('PROJECT_GUEST', { status: 'DEACTIVATED' });
        inTx(db);
        expect(await refusedFor(createInviteToken(owner(), { email: 'u@x.example', role: 'EDITOR' }))).toBe(PROJECT_GUEST_MEMBERSHIP_STAYS_A_GUEST);
        expect(written).not.toHaveBeenCalled();
    });

    it('by redeeming one sent before they were a guest', async () => {
        const { db, written } = membershipDb('PROJECT_GUEST', { status: 'DEACTIVATED', acceptedAt: null });
        prismaMock.tenantInvite.updateMany.mockResolvedValue({ count: 1 });
        prismaMock.tenantInvite.findUnique.mockResolvedValue({
            id: 'inv-1',
            tenantId: 'tenant-1',
            email: 'u@x.example',
            role: 'EDITOR',
            invitedById: 'owner-1',
            clientLevel: null,
            createdAt: new Date(),
        });
        prismaMock.tenant.findUnique.mockResolvedValue({ id: 'tenant-1', organizationId: null, organization: null });
        prismaMock.$transaction.mockImplementation(async (fn: (tx: unknown) => unknown) => fn(db));
        expect(await refusedFor(redeemInvite({ token: 't', userId: 'u-1', userEmail: 'u@x.example' }))).toBe(PROJECT_GUEST_MEMBERSHIP_STAYS_A_GUEST);
        expect(written).not.toHaveBeenCalled();
    });

    it('by a directory group that names them, whatever it maps to', async () => {
        const { db, written } = membershipDb('PROJECT_GUEST');
        const entra = {
            tenantIdentityProvider: { findFirst: jest.fn().mockResolvedValue(null) },
            tenantEntraGroupMapping: { findMany: jest.fn().mockResolvedValue([{ aadGroupId: 'g-1', role: 'ADMIN', priority: 5 }]) },
            tenantMembership: db.tenantMembership,
        } as unknown as EntraSyncDb;
        const r = await syncEntraMembershipRole({ userId: 'u-1', tenantId: 'tenant-1', aadGroups: ['g-1'], assignableRoles: SCIM_GROUP_ASSIGNABLE_ROLES }, { db: entra });
        expect(r).toEqual({ effectiveRole: 'PROJECT_GUEST', changed: false, gateDenied: false });
        expect(written).not.toHaveBeenCalled();
    });

    it('by handing them the workspace', async () => {
        prismaMock.user.findUnique.mockResolvedValue({ id: 'u-1' });
        prismaMock.tenantMembership.findFirst.mockResolvedValue({ id: 'm-1', role: 'PROJECT_GUEST', customRoleId: null });
        const input = { tenantId: 'tenant-1', currentOwnerUserId: 'owner-1', newOwnerEmail: 'u@x.example' };
        expect(await refusedFor(transferTenantOwnership(input))).toBe(CONFINED_MEMBERSHIP_IS_NO_OWNER);
        expect(prismaMock.$transaction).not.toHaveBeenCalled();
    });

    it('nor are they given another role of the module', async () => {
        const { db, written } = membershipDb('PROJECT_GUEST');
        inTx(db);
        expect(await refusedFor(setMembershipModuleRole(owner(), 'm-1', { module: 'PM', role: 'MEMBER', version: null }))).toBe(MODULE_ROLE_CONFINED_ROLE);
        expect(written).not.toHaveBeenCalled();
    });

    it('by a campaign: a MODIFY is refused at submission, on the snapshot role', async () => {
        const updateMany = jest.fn();
        inTx({
            $executeRawUnsafe: jest.fn().mockResolvedValue(0),
            accessReviewDecision: {
                findFirst: jest.fn().mockResolvedValue({
                    id: 'd-1',
                    subjectUserId: 'u-2',
                    snapshotRole: 'PROJECT_GUEST',
                    decision: null,
                    accessReview: { id: 'ar-1', tenantId: 'tenant-1', status: 'OPEN', reviewerUserId: 'owner-1', deletedAt: null },
                }),
                updateMany,
            },
        });
        await expect(submitDecision(owner(), 'd-1', { decision: 'MODIFY', modifiedToRole: 'READER' })).rejects.toMatchObject({
            status: 409,
            details: { reason: MEMBER_DECISION_REFUSAL.PROJECT_GUEST_STAYS_A_GUEST },
        });
        expect(updateMany).not.toHaveBeenCalled();
    });

    it('and at its close, on the LIVE role, before any row executes', async () => {
        const update = jest.fn();
        inTx({
            $executeRawUnsafe: jest.fn().mockResolvedValue(0),
            accessReview: {
                findFirst: jest.fn().mockResolvedValue({
                    id: 'ar-1',
                    tenantId: 'tenant-1',
                    scope: 'ALL_USERS',
                    status: 'IN_REVIEW',
                    deletedAt: null,
                    reviewer: { email: 'r@x' },
                    createdBy: { email: 'c@x' },
                }),
            },
            accessReviewDecision: {
                findMany: jest.fn().mockResolvedValue([
                    {
                        id: 'd-1',
                        membershipId: 'm-1',
                        subjectUserId: 'u-1',
                        snapshotRole: 'READER',
                        snapshotMembershipStatus: 'ACTIVE',
                        decision: 'MODIFY',
                        modifiedToRole: 'EDITOR',
                        modifiedToCustomRoleId: null,
                        decidedByUserId: 'owner-1',
                        executedAt: null,
                        membership: { id: 'm-1', userId: 'u-1', role: 'PROJECT_GUEST', status: 'ACTIVE', customRoleId: null },
                        subjectUser: { id: 'u-1', email: 'u@x', name: null },
                    },
                ]),
            },
            tenantMembership: { findMany: jest.fn(), update },
        });
        await expect(closeAccessReview(owner(), 'ar-1')).rejects.toThrow(MEMBER_DECISION_REFUSAL.PROJECT_GUEST_STAYS_A_GUEST);
        expect(update).not.toHaveBeenCalled();
    });
});

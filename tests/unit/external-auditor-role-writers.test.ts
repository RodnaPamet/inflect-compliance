/* eslint-disable @typescript-eslint/no-explicit-any -- test doubles that stand
 * in for a Prisma client; the file-level disable is this repo's standard for
 * the shape. */
/**
 * Who writes the EXTERNAL_AUDITOR role (#6041 deploy 1, #6044 deploy 2).
 *
 * `Role` is a database enum, so the value landed in two deploys, as AI_ADMIN
 * did: a container whose Prisma client predates a value fails every read that
 * meets it. Deploy 1 shipped the value, every reader and the gates, and no
 * writer. Deploy 2 (Step 15) adds the ONE writer: an invitation written in the
 * External auditors pane with its grant (`writeExternalAuditorInviteInTx` in
 * `tenant-invites.ts`, whose only caller is `inviteExternalAuditor` in
 * `external-auditors.ts`), redeemed into a membership with that grant.
 *
 * Two halves:
 *
 *   STRUCTURE — every file whose CODE (comments stripped) names the value is
 *   listed with its reason; no file writes it to a membership in any spelling;
 *   no writers' list carries it; it is in every list that REFUSES (built-in
 *   scope, never group-mapped).
 *
 *   BEHAVIOUR — every membership-role writer refuses it, and a membership that
 *   holds it is never moved into a product role (members page, campaign, Entra
 *   group mapping).
 */
import { strictMock } from '../helpers/strict-mock';

jest.mock('@/lib/db-context', () => ({ runInTenantContext: jest.fn() }));
jest.mock('@/app-layer/events/audit', () => ({ logEvent: jest.fn().mockResolvedValue(undefined) }));
jest.mock('@/lib/audit', () =>
    strictMock('@/lib/audit', jest.requireActual('@/lib/audit'), {
        appendAuditEntry: jest.fn().mockResolvedValue({ id: 'a', entryHash: 'h', previousHash: null }),
        appendAuditEntryOrQueue: jest.fn().mockResolvedValue({ recorded: 'chain', auditId: 'a' }),
    }),
);
jest.mock('@/lib/edition/tenant-edition', () => ({
    ...jest.requireActual('@/lib/edition/tenant-edition'),
    tenantEditionAdmitsRole: async () => true,
}));
const prismaMock = {
    // The redeemer's own account, asked for before any claim.
    user: { findUnique: jest.fn(async () => ({ id: 'u-1' })) },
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
    MEMBER_ROLE_CHANGE_ROLES,
    OWNER_MANAGED_ROLES,
    TENANT_ROLES,
    mayCarryCustomRole,
} from '@/lib/roles';
import { runInTenantContext } from '@/lib/db-context';
import { updateTenantMemberRole } from '@/app-layer/usecases/tenant-admin';
import { createInviteToken, redeemInvite } from '@/app-layer/usecases/tenant-invites';
import { SubmitDecisionSchema } from '@/app-layer/schemas/access-review.schemas';
import { closeAccessReview, submitDecision } from '@/app-layer/usecases/access-review';
import { createCustomRole } from '@/app-layer/usecases/custom-roles';
import { getPermissionsForRole } from '@/lib/permissions';
import { SCIM_ASSIGNABLE_ROLES, SCIM_GROUP_ASSIGNABLE_ROLES, isScimStatusProtectedRole } from '@/lib/scim/roles';
import { resolveScimRole } from '@/app-layer/usecases/scim-users';
import { ENTRA_MAPPABLE_ROLES, EntraGroupMappingCreateSchema } from '@/app-layer/schemas/entra-group-mapping.schemas';
import { syncEntraMembershipRole } from '@/lib/auth/entra-group-sync';
import { NEVER_GROUP_MAPPED_ROLES, resolveRoleFromGroups } from '@/lib/auth/entra-role-mapping';
import { TRANSFER_RECIPIENT_MEMBERSHIP_ROLES } from '@/lib/agentic/ownership-transfer';
import { UpsertSsoConfigInput } from '@/app-layer/schemas/sso-config.schemas';
import { MEMBER_DECISION_REFUSAL } from '@/lib/access-review/member-decision-rules';

const mockRunInTx = runInTenantContext as jest.MockedFunction<any>;

// ─── STRUCTURE ─────────────────────────────────────────────────────

/** Files whose code names EXTERNAL_AUDITOR, and why. None of them writes it. */
const NAMING_FILES: Readonly<Record<string, string>> = {
    'src/app-layer/notifications/digest-dispatcher.ts': 'an External auditor receives no digest; reads only',
    'src/app-layer/notifications/evidence-request.ts': 'mayHearOfEvidenceRequest: an External auditor hears of no request; reads only',
    'src/app-layer/jobs/evidence-request-due-notification.ts': 'no due reminder reaches it; reads only',
    'src/app-layer/usecases/audit-evidence-requests.ts': 'emailOpenedRequests writes to no External auditor; reads only',
    'src/app-layer/usecases/evidence-request-bells.ts': 'refuses an External auditor a request bell (4Uk); reads only',
    'src/lib/roles.ts': 'TENANT_ROLES (readers), BUILT_IN_SCOPE_ROLES, CONFINED_ROLES (what senders, grants and actor pickers leave out), and its unassignable wording',
    'src/lib/permissions.ts': 'getPermissionsForRole: noPermissions()',
    'src/lib/modules/layered-admin-section.ts': 'LAYERED_ADMIN_SECTION_REFUSED_ROLES: an External auditor is refused a layered module\'s admin section (decision 822); writes no membership',
    'src/lib/modules/pm/contract/roles.ts': 'defaultPmRole and resolvePmRole: an External auditor holds no PM module role (owner decision 802); writes no membership',
    'src/lib/tenant-context.ts': 'ROLE_ORDER: rung 0',
    'src/lib/auth.ts': 'ROLE_HIERARCHY: rung 0',
    'src/lib/agentic/agent-authority.ts': 'ROLE_RANK: rung 0, a label only',
    'src/lib/auth/entra-role-mapping.ts': 'ROLE_SENIORITY, and NEVER_GROUP_MAPPED_ROLES',
    'src/lib/auth/guard.ts': 'externalAuditorRefusalSlug: the edge gate (middleware step 5a) reads the role from the claim',
    'src/app-layer/context.ts': 'getTenantCtx and getLegacyCtx refuse it',
    'src/lib/server/external-auditor-frame.server.ts': 'the (app) frame refuses it',
    'src/lib/auth/sign-in-destinations.ts': 'workspaceHome: its front door is its namespace',
    'src/lib/edition/roles.ts': 'AUDIT_EDITION_TENANT_ROLES: an audit firm’s workspace still holds it (Infleqt Audit 1c); reads only',
    'src/app-layer/usecases/tenant-admin.ts': 'updateTenantMemberRole refuses a change OUT of it',
    'src/app-layer/usecases/erp/cash-boxes.ts': 'a cash box custodian is never one: assertCustodian refuses it (P21); reads only',
    'src/app-layer/usecases/tenant-invites.ts': 'THE writer: an External auditor invitation, redeemed only with its grant',
    'src/app/api/t/[tenantSlug]/admin/_lib/create-invite-handler.ts': 'the invite email’s role label',
    'src/lib/email/invite-email.ts': 'the invite email’s worded roles',
    'src/app-layer/usecases/access-review.ts': 'a campaign never MODIFIES it (submission and close)',
    'src/app-layer/usecases/policy.ts': 'whom a new policy version asks to acknowledge it: an External auditor is left out; reads only',
    'src/app-layer/usecases/agent-365-messages.ts': 'a Teams or Outlook message from it starts no run (ROLES_THAT_RUN_NO_AGENT); reads only',
    'src/app-layer/usecases/erp/close/runs.ts': 'an External auditor is never given a close’s tasks (P18.2); reads only',
    'src/app/t/[tenantSlug]/(app)/admin/rbac/page.tsx': 'an all-false column in the permission matrix',
    'src/app/t/[tenantSlug]/(app)/admin/members/page.tsx': 'a badge tone; no role editor on its row',
    // Not the role: a task's finding-source value (a plain string, "an
    // external auditor found it"), which happens to share the spelling.
    'src/app/t/[tenantSlug]/(app)/tasks/[taskId]/page.tsx': 'finding source label, not a role',
    'src/app/t/[tenantSlug]/(app)/tasks/_form/NewTaskFields.tsx': 'finding source option, not a role',
    'src/app-layer/usecases/scim-users.ts': 'findOrganizationTie: an External auditor membership elsewhere in the organization ties nobody to this workspace; reads only',
    'src/lib/server/module-grants.server.ts': 'seatHolderMembership: an External auditor’s membership keeps no module seat (P12.1c); reads only',
};

/** Files that WRITE EXTERNAL_AUDITOR to an invitation or a membership. */
const WRITERS: Readonly<Record<string, string>> = {
    'src/app-layer/usecases/tenant-invites.ts':
        'writeExternalAuditorInviteInTx writes the invitation (its grant is written beside it by external-auditors.ts); ' +
        'redemption writes the membership only while that grant stands, and moves the grant onto it',
};

const namesExternalAuditor = (code: string) =>
    /(['"`])EXTERNAL_AUDITOR\1|\.EXTERNAL_AUDITOR\b|(?<![\w.$])EXTERNAL_AUDITOR\s*:/.test(code);

/** A membership-role write of the value, in any spelling this repo uses. */
const WRITES_EXTERNAL_AUDITOR: readonly RegExp[] = [
    /\brole\s*:\s*(?:Role\.EXTERNAL_AUDITOR|\$Enums\.Role\.EXTERNAL_AUDITOR|(['"`])EXTERNAL_AUDITOR\1|EXTERNAL_AUDITOR\b)/,
    /\bmodifiedToRole\s*:\s*(?:Role\.EXTERNAL_AUDITOR|(['"`])EXTERNAL_AUDITOR\1)/,
    /"role"\s*=\s*'EXTERNAL_AUDITOR'/i,
    /'EXTERNAL_AUDITOR'\s*::\s*"Role"/,
];

const srcFiles = repoFiles({ under: 'src', extensions: ['.ts', '.tsx'] }).map((abs) => ({
    rel: repoRelative(abs),
    code: codeOf(readFileSync(abs, 'utf8')),
}));

describe('STRUCTURE — one writer of EXTERNAL_AUDITOR', () => {
    it('the population is real', () => {
        expect(srcFiles.length).toBeGreaterThan(1000);
    });

    it('every file whose code names EXTERNAL_AUDITOR is listed — and every listed file still does', () => {
        const naming = srcFiles.filter((f) => namesExternalAuditor(f.code)).map((f) => f.rel).sort();
        expect(naming).toEqual(Object.keys(NAMING_FILES).sort());
    });

    it('no file writes it to a membership, in any spelling', () => {
        const writes = srcFiles
            .filter((f) => !(f.rel in WRITERS))
            .filter((f) => WRITES_EXTERNAL_AUDITOR.some((re) => re.test(f.code)))
            .map((f) => f.rel);
        expect(writes).toEqual([]);
        expect(Object.keys(WRITERS)).toEqual(['src/app-layer/usecases/tenant-invites.ts']);
    });

    it('every listed writer still writes it', () => {
        for (const rel of Object.keys(WRITERS)) {
            const file = srcFiles.find((f) => f.rel === rel);
            expect({ rel, writes: Boolean(file && WRITES_EXTERNAL_AUDITOR.some((re) => re.test(file.code))) }).toEqual({
                rel,
                writes: true,
            });
        }
    });

    it('the invitation writer has exactly one caller: the pane’s inviteExternalAuditor', () => {
        const callers = srcFiles
            .filter((f) => f.rel !== 'src/app-layer/usecases/tenant-invites.ts')
            .filter((f) => /\bwriteExternalAuditorInviteInTx\b/.test(f.code))
            .map((f) => f.rel);
        expect(callers).toEqual(['src/app-layer/usecases/external-auditors.ts']);
    });

    it('the write detector is not blind (each spelling is caught)', () => {
        for (const sample of [
            "data: { role: 'EXTERNAL_AUDITOR' }",
            'data: { role: Role.EXTERNAL_AUDITOR }',
            'data: { role: EXTERNAL_AUDITOR }',
            "modifiedToRole: 'EXTERNAL_AUDITOR'",
            `UPDATE "TenantMembership" SET "role" = 'EXTERNAL_AUDITOR'`,
            `VALUES ('EXTERNAL_AUDITOR'::"Role")`,
        ]) {
            expect({ sample, caught: WRITES_EXTERNAL_AUDITOR.some((re) => re.test(sample)) }).toEqual({ sample, caught: true });
        }
        // A reader's comparison is not a write.
        expect(WRITES_EXTERNAL_AUDITOR.some((re) => re.test("if (m.role === 'EXTERNAL_AUDITOR')"))).toBe(false);
    });

    it('no writers’ list carries it; every refusing list does', () => {
        expect(TENANT_ROLES).toContain('EXTERNAL_AUDITOR');
        for (const writersList of [
            ASSIGNABLE_TENANT_ROLES,
            MEMBER_ROLE_CHANGE_ROLES,
            CAMPAIGN_MODIFY_ROLES,
            SCIM_ASSIGNABLE_ROLES,
            SCIM_GROUP_ASSIGNABLE_ROLES,
            ENTRA_MAPPABLE_ROLES,
            TRANSFER_RECIPIENT_MEMBERSHIP_ROLES,
            OWNER_MANAGED_ROLES,
        ]) {
            expect(writersList as readonly string[]).not.toContain('EXTERNAL_AUDITOR');
        }
        expect(BUILT_IN_SCOPE_ROLES as readonly string[]).toContain('EXTERNAL_AUDITOR');
        expect(NEVER_GROUP_MAPPED_ROLES).toContain('EXTERNAL_AUDITOR');
    });
});

// ─── BEHAVIOUR ─────────────────────────────────────────────────────

const owner = () => makeRequestContext('OWNER', { tenantId: 'tenant-1', userId: 'owner-1' });
const NOT_HERE = /EXTERNAL_AUDITOR role cannot be assigned here/;

beforeEach(() => {
    jest.clearAllMocks();
    mockRunInTx.mockImplementation(async () => {
        throw new Error('the database was reached');
    });
});

describe('BEHAVIOUR — every writer refuses it', () => {
    it('the members-page role change refuses it as a target, for an OWNER, before the database', async () => {
        await expect(updateTenantMemberRole(owner(), { membershipId: 'm-1', role: 'EXTERNAL_AUDITOR' })).rejects.toThrow(NOT_HERE);
        expect(mockRunInTx).not.toHaveBeenCalled();
    });

    it('createInviteToken refuses it before touching the database', async () => {
        await expect(
            createInviteToken(owner(), { email: 'x@example.com', role: 'EXTERNAL_AUDITOR' as never }),
        ).rejects.toThrow(NOT_HERE);
        expect(mockRunInTx).not.toHaveBeenCalled();
    });

    it('redeemInvite materialises no membership from an EXTERNAL_AUDITOR invite row with no grant', async () => {
        prismaMock.tenantInvite.updateMany.mockResolvedValue({ count: 1 });
        prismaMock.tenantInvite.findUnique.mockResolvedValue({
            id: 'inv-1',
            tenantId: 'tenant-1',
            email: 'x@example.com',
            role: 'EXTERNAL_AUDITOR',
            invitedById: 'owner-1',
            createdAt: new Date(),
        });
        const tx = {
            tenantMembership: { findUnique: jest.fn().mockResolvedValue(null), upsert: jest.fn() },
            externalAuditorGrant: { findFirst: jest.fn().mockResolvedValue(null), update: jest.fn(), deleteMany: jest.fn() },
            tenant: { findUnique: jest.fn() },
        };
        prismaMock.$transaction.mockImplementation(async (fn: (t: typeof tx) => unknown) => fn(tx));
        await expect(redeemInvite({ token: 't', userId: 'u-1', userEmail: 'x@example.com' })).rejects.toThrow(
            /no longer grants access/,
        );
        expect(tx.externalAuditorGrant.findFirst).toHaveBeenCalledWith(
            expect.objectContaining({ where: { tenantId: 'tenant-1', inviteId: 'inv-1' } }),
        );
        expect(tx.tenantMembership.upsert).not.toHaveBeenCalled();
    });

    it('an access review MODIFY cannot target it', () => {
        expect(SubmitDecisionSchema.safeParse({ decision: 'MODIFY', modifiedToRole: 'EXTERNAL_AUDITOR' }).success).toBe(false);
    });

    it('a custom role cannot be built on it', async () => {
        await expect(
            createCustomRole(owner(), {
                name: 'Outside',
                baseRole: 'EXTERNAL_AUDITOR' as never,
                permissionsJson: getPermissionsForRole('READER'),
            }),
        ).rejects.toThrow(/Invalid base role: EXTERNAL_AUDITOR/);
    });

    it('it never carries a custom role', () => {
        expect(mayCarryCustomRole('EXTERNAL_AUDITOR')).toBe(false);
    });

    it('SCIM: an IdP asking for it gets the default role, flagged blocked; a deprovision never touches it', () => {
        expect(resolveScimRole('EXTERNAL_AUDITOR')).toEqual({ role: 'READER', blocked: true, requestedRole: 'EXTERNAL_AUDITOR' });
        expect(isScimStatusProtectedRole('EXTERNAL_AUDITOR')).toBe(true);
    });

    it('Entra: the schema refuses a mapping to it, and a stored one never wins', () => {
        const aadGroupId = '00000000-0000-4000-8000-000000000001';
        expect(EntraGroupMappingCreateSchema.safeParse({ aadGroupId, role: 'EXTERNAL_AUDITOR' }).success).toBe(false);
        const r = resolveRoleFromGroups(
            ['g-x', 'g-r'],
            [
                { aadGroupId: 'g-x', role: 'EXTERNAL_AUDITOR', priority: 1000 },
                { aadGroupId: 'g-r', role: 'READER', priority: 0 },
            ] as never,
        );
        expect(JSON.stringify(r)).not.toContain('"EXTERNAL_AUDITOR"');
    });

    it('Entra: a mapping never moves a membership that holds it into a product role', async () => {
        const update = jest.fn();
        const result = await syncEntraMembershipRole(
            { userId: 'u1', tenantId: 't1', aadGroups: ['g-r'] },
            {
                db: {
                    tenantIdentityProvider: { findFirst: async () => null },
                    tenantEntraGroupMapping: { findMany: async () => [{ aadGroupId: 'g-r', role: 'READER', priority: 0 }] },
                    tenantMembership: { findFirst: async () => ({ id: 'm1', role: 'EXTERNAL_AUDITOR' }), update },
                },
            },
        );
        expect(result).toEqual({ effectiveRole: 'EXTERNAL_AUDITOR', changed: false, gateDenied: false });
        expect(update).not.toHaveBeenCalled();
    });

    it('SSO JIT: the default role cannot be it', () => {
        const base = { name: 'IdP', type: 'OIDC', config: {}, allowJitProvisioning: true };
        expect(UpsertSsoConfigInput.safeParse({ ...base, jitDefaultRole: 'EXTERNAL_AUDITOR' }).success).toBe(false);
    });

    it('an agent is never transferred to it', () => {
        expect(TRANSFER_RECIPIENT_MEMBERSHIP_ROLES as readonly string[]).not.toContain('EXTERNAL_AUDITOR');
    });
});

describe('BEHAVIOUR — a membership holding it is never moved into a product role', () => {
    it('the members-page role change refuses a change OUT of it, with a named reason, writing nothing', async () => {
        const update = jest.fn();
        const db = {
            $executeRawUnsafe: jest.fn().mockResolvedValue(0),
            tenantMembership: {
                findFirst: jest.fn().mockResolvedValue({
                    id: 'm-1',
                    userId: 'u-1',
                    role: 'EXTERNAL_AUDITOR',
                    customRoleId: null,
                    user: { id: 'u-1', email: 'u@x' },
                }),
                update,
            },
        };
        mockRunInTx.mockImplementation(async (_ctx: unknown, fn: (tx: unknown) => unknown) => fn(db));
        await expect(updateTenantMemberRole(owner(), { membershipId: 'm-1', role: 'READER' })).rejects.toMatchObject({
            status: 409,
            details: { reason: 'EXTERNAL_AUDITOR_MEMBERSHIP_HAS_ITS_OWN_PANE' },
        });
        expect(update).not.toHaveBeenCalled();
    });

    it('a campaign MODIFY of one is refused at submission, on the snapshot role', async () => {
        const updateMany = jest.fn();
        const db = {
            $executeRawUnsafe: jest.fn().mockResolvedValue(0),
            accessReviewDecision: {
                findFirst: jest.fn().mockResolvedValue({
                    id: 'd-1',
                    subjectUserId: 'u-2',
                    snapshotRole: 'EXTERNAL_AUDITOR',
                    decision: null,
                    accessReview: { id: 'ar-1', tenantId: 'tenant-1', status: 'OPEN', reviewerUserId: 'owner-1', deletedAt: null },
                }),
                updateMany,
            },
        };
        mockRunInTx.mockImplementation(async (_ctx: unknown, fn: (tx: unknown) => unknown) => fn(db));
        await expect(
            submitDecision(owner(), 'd-1', { decision: 'MODIFY', modifiedToRole: 'READER' }),
        ).rejects.toMatchObject({ status: 409, details: { reason: MEMBER_DECISION_REFUSAL.EXTERNAL_AUDITOR_HAS_ITS_OWN_PANE } });
        expect(updateMany).not.toHaveBeenCalled();
    });

    it('a stored MODIFY of a LIVE one refuses the whole close before any row executes', async () => {
        const db = {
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
                        membership: { id: 'm-1', userId: 'u-1', role: 'EXTERNAL_AUDITOR', status: 'ACTIVE', customRoleId: null },
                        subjectUser: { id: 'u-1', email: 'u@x', name: null },
                    },
                ]),
            },
            tenantMembership: { findMany: jest.fn(), update: jest.fn() },
        };
        mockRunInTx.mockImplementation(async (_ctx: unknown, fn: (tx: unknown) => unknown) => fn(db));
        await expect(closeAccessReview(owner(), 'ar-1')).rejects.toThrow(MEMBER_DECISION_REFUSAL.EXTERNAL_AUDITOR_HAS_ITS_OWN_PANE);
        expect(db.tenantMembership.update).not.toHaveBeenCalled();
    });
});

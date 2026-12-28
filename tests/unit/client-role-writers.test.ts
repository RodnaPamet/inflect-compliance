/* eslint-disable @typescript-eslint/no-explicit-any -- test doubles that stand
 * in for a Prisma client; the file-level disable is this repo's standard for
 * the shape. */
/**
 * Who writes the CLIENT role (Infleqt Audit 2a #6231, 2c #6233).
 *
 * `Role` is a database enum, so the value landed in two deploys, as AI_ADMIN
 * and EXTERNAL_AUDITOR did: a container whose Prisma client predates a value
 * fails every read that meets it. Deploy 1 (2a) shipped the value, every
 * reader and the gates, and no writer. Deploy 2 (2c) added the ONE writer:
 * the audit firm's client invitation (`writeClientInviteInTx`), which
 * redemption turns into the membership. A second writer is a reviewed change
 * to `WRITERS`.
 *
 * Two halves:
 *
 *   STRUCTURE — every file whose CODE (comments stripped) names the value is
 *   listed with its reason; only `WRITERS` writes it to a membership or an
 *   invitation, in any spelling; no writers' list carries it; it is in every
 *   list that REFUSES (built-in scope, never group-mapped).
 *
 *   BEHAVIOUR — every membership-role writer refuses it, and a membership that
 *   holds it is never moved into a firm role (members page, campaign, Entra group
 *   mapping).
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
import { CLIENT_ROLE_CHANGE_REFUSAL, updateTenantMemberRole } from '@/app-layer/usecases/tenant-admin';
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

/** Files whose code names CLIENT, and why. None of them writes it. */
const NAMING_FILES: Readonly<Record<string, string>> = {
    'src/lib/roles.ts': 'TENANT_ROLES (readers), BUILT_IN_SCOPE_ROLES, CONFINED_ROLES (what senders, grants and actor pickers leave out), and its unassignable wording',
    'src/lib/permissions.ts': 'getPermissionsForRole: noPermissions()',
    'src/lib/modules/layered-admin-section.ts': 'LAYERED_ADMIN_SECTION_REFUSED_ROLES: a Client is refused a layered module\'s admin section (decision 822); writes no membership',
    'src/lib/modules/pm/contract/roles.ts': 'defaultPmRole and resolvePmRole: a Client holds no PM module role (owner decision 802); writes no membership',
    'src/lib/tenant-context.ts': 'ROLE_ORDER: rung 0',
    'src/lib/auth.ts': 'ROLE_HIERARCHY: rung 0',
    'src/lib/agentic/agent-authority.ts': 'ROLE_RANK: rung 0, a label only',
    'src/lib/agentic/gen-ai-spans.ts': 'SpanKind.CLIENT, a kind of trace span (6.6d): no role at all',
    'src/lib/auth/entra-role-mapping.ts': 'ROLE_SENIORITY, and NEVER_GROUP_MAPPED_ROLES',
    'src/lib/auth/guard.ts': 'clientRefusalSlug: the edge gate (middleware step 5a-client) reads the role from the claim',
    'src/app-layer/context-system.ts': 'resolveClientContext: a job that finishes what a Client sent acts only for a membership that still holds it',
    'src/app-layer/context.ts': 'getTenantCtx and getLegacyCtx refuse it; getClientCtx admits only it',
    'src/lib/server/external-auditor-frame.server.ts': 'the (app) frame refuses it, home to its namespace',
    'src/lib/auth/sign-in-destinations.ts': 'workspaceHome: its front door is its namespace',
    'src/lib/edition/roles.ts': 'AUDIT_EDITION_TENANT_ROLES: an audit firm’s workspace holds it; reads only',
    'src/app-layer/usecases/tenant-admin.ts': 'updateTenantMemberRole refuses a change OUT of it',
    'src/app-layer/usecases/evidence-requestee-eligibility.ts': 'mayAnswerEvidenceRequest: a Client may be asked a request, and in an audit firm workspace only a Client (2b, 3d); reads only',
    'src/app-layer/usecases/erp/cash-boxes.ts': 'a cash box custodian is never one: assertCustodian refuses it (P21); reads only',
    'src/app-layer/usecases/access-review.ts': 'a campaign never MODIFIES it (submission and close)',
    'src/app-layer/notifications/evidence-request.ts': 'mayHearOfEvidenceRequest: a Client hears of a request it was asked, and of no other; reads only',
    'src/app-layer/usecases/evidence-request-bells.ts': 'refuses a Client its own request bell (4Uk); reads only',
    'src/app-layer/notifications/digest-dispatcher.ts': 'resolveRecipients: the firm’s digests are never sent to a Client (4UH); reads only',
    'src/app-layer/notifications/client-links.ts': 'readClientUserIds: which bell recipients are Clients, to link them to the client page (3e); reads only',
    'src/app-layer/usecases/policy.ts': 'whom a new policy version asks to acknowledge it: a Client is left out; reads only',
    'src/app-layer/usecases/comments.ts': 'a comment bell reaches the Clients a request is asked of (3e); reads only',
    'src/app-layer/usecases/audit-evidence-requests.ts': 'emailOpenedRequests sends a Client to its own request list, emailReturnedRequest emails the Clients asked (3e); reads only',
    'src/app-layer/usecases/client-weekly-summary.ts': 'a Client\u2019s own Monday summary switch reads its own CLIENT membership (3e part 2); reads only',
    'src/app-layer/jobs/client-request-digest.ts': 'the Monday summary goes to ACTIVE Clients only (3e part 2); reads only',
    'src/app-layer/jobs/evidence-request-due-notification.ts': 'the due email goes to the Clients asked (3e part 2); reads only',
    'src/app-layer/usecases/agent-365-messages.ts': 'a Teams or Outlook message from it starts no run (ROLES_THAT_RUN_NO_AGENT); reads only',
    'src/app-layer/usecases/erp/close/runs.ts': 'a Client is never given a close’s tasks (P18.2); reads only',
    'src/app/t/[tenantSlug]/(app)/admin/rbac/page.tsx': 'an all-false column in the permission matrix (audit edition only)',
    'src/app/t/[tenantSlug]/(app)/admin/members/page.tsx': 'a badge tone; no role editor on its row',
    'src/app-layer/usecases/client-people.ts': 'the Client people section: lists Clients and changes a level, never the role (2c)',
    'src/app-layer/usecases/client-evidence-requests.ts': 'a manager adds colleagues: reads the active Clients, writes requestees, never the role (3c)',
    'src/app/api/t/[tenantSlug]/admin/_lib/create-invite-handler.ts': 'the email’s English role label',
    'src/lib/email/invite-email.ts': 'the role the invitation email words',
    'src/lib/auth/workspace-mfa.ts': 'effectiveMfaPolicy: a Client always owes an MFA code (2d); reads only',
    'src/app-layer/usecases/scim-users.ts': 'findOrganizationTie: a Client membership elsewhere in the organization ties nobody to this workspace; reads only',
    'src/lib/server/module-grants.server.ts': 'seatHolderMembership: a Client’s membership keeps no module seat (P12.1c); reads only',
};

/**
 * Files that WRITE CLIENT to an invitation or a membership: the one writer
 * (2c). `tenant-invites.ts` holds `writeClientInviteInTx` (the invitation,
 * with its level) and the redemption that turns it into the membership.
 */
const WRITERS: Readonly<Record<string, string>> = {
    'src/app-layer/usecases/tenant-invites.ts':
        'writeClientInviteInTx (the firm’s client invitation) and its redemption; every other invitation refuses a Client’s membership',
};

const namesClient = (code: string) => /(['"`])CLIENT\1|\.CLIENT\b|(?<![\w.$])CLIENT\s*:/.test(code);

/** A membership-role write of the value, in any spelling this repo uses. */
const WRITES_CLIENT: readonly RegExp[] = [
    /\brole\s*:\s*(?:Role\.CLIENT|\$Enums\.Role\.CLIENT|(['"`])CLIENT\1|CLIENT\b)/,
    /\bmodifiedToRole\s*:\s*(?:Role\.CLIENT|(['"`])CLIENT\1)/,
    /"role"\s*=\s*'CLIENT'/i,
    /'CLIENT'\s*::\s*"Role"/,
];

const srcFiles = repoFiles({ under: 'src', extensions: ['.ts', '.tsx'] }).map((abs) => ({
    rel: repoRelative(abs),
    code: codeOf(readFileSync(abs, 'utf8')),
}));

/**
 * Outside `src/` (Infleqt Audit 2H, #6235): the seeds, the scripts and the
 * migrations. A migration or a script that wrote the value would be a writer
 * in production as surely as a usecase, so they are counted too. The one
 * listed is the dev and CI seed's Client, which the nightly security scan
 * signs in as; it is a fixture, never built into the image, never run in
 * production (asserted below).
 */
const OUTSIDE_SRC_WRITERS: Readonly<Record<string, string>> = {
    'prisma/seed.ts': 'the dev and CI seed’s Client in its audit firm, for the nightly security scan (2H); never run in production',
};

/** SQL comments are `--` to end of line; JavaScript's are stripped by `codeOf`. */
const sqlCode = (text: string) => text.replace(/--[^\n]*/g, '');

/**
 * A write of the value in a migration: an UPDATE that SETs it or an INSERT
 * naming it, within one statement. A CHECK comparing the role
 * (`("role" = 'CLIENT') = …`, 2b and 2c) is a reader, not a write.
 */
const SQL_WRITES_CLIENT: readonly RegExp[] = [
    /\bUPDATE\b[^;]*\bSET\b[^;]*"role"\s*=\s*'CLIENT'/i,
    /\bINSERT\b[^;]*'CLIENT'/i,
];
const writesClient = (f: { rel: string; code: string }) =>
    (f.rel.endsWith('.sql') ? SQL_WRITES_CLIENT : WRITES_CLIENT).some((re) => re.test(f.code));

const outsideFiles = [
    ...repoFiles({ under: 'prisma', extensions: ['.ts', '.mjs', '.js', '.sql'] }),
    ...repoFiles({ under: 'scripts', extensions: ['.ts', '.mjs', '.js', '.cjs', '.sql'] }),
].map((abs) => {
    const text = readFileSync(abs, 'utf8');
    return { rel: repoRelative(abs), code: abs.endsWith('.sql') ? sqlCode(text) : codeOf(text) };
});

describe('STRUCTURE — one writer of CLIENT', () => {
    it('the population is real', () => {
        expect(srcFiles.length).toBeGreaterThan(1000);
        expect(outsideFiles.filter((f) => f.rel.endsWith('/migration.sql')).length).toBeGreaterThan(100);
        expect(outsideFiles.filter((f) => f.rel.startsWith('scripts/')).length).toBeGreaterThan(50);
    });

    it('outside src, only the listed fixture writes it, in any spelling — and it still does', () => {
        const writes = outsideFiles.filter(writesClient).map((f) => f.rel);
        expect(writes).toEqual(Object.keys(OUTSIDE_SRC_WRITERS));
    });

    it('the migration write detector is not blind, and reads a CHECK as a reader', () => {
        const sql = (code: string) => writesClient({ rel: 'x/migration.sql', code });
        expect(sql(`UPDATE "TenantMembership" SET "role" = 'CLIENT' WHERE id = 'm'`)).toBe(true);
        expect(sql(`INSERT INTO "TenantMembership" ("role") VALUES ('CLIENT')`)).toBe(true);
        expect(sql(`ALTER TABLE "TenantMembership" ADD CONSTRAINT c CHECK (("role" = 'CLIENT') = ("clientLevel" IS NOT NULL))`)).toBe(false);
        expect(sql(`ALTER TYPE "Role" ADD VALUE 'CLIENT'`)).toBe(false);
        // Statements end at the semicolon: a CHECK after an unrelated UPDATE is still a reader.
        expect(sql(`UPDATE t SET x = 1; ALTER TABLE t ADD CHECK (("role" = 'CLIENT'))`)).toBe(false);
    });

    it('the seed that writes it is not built into the image, nor run by a deploy', () => {
        const shipped = [
            ...repoFiles({ under: 'scripts', extensions: ['.mjs'] }).filter((f) => /\/build-[\w-]+\.mjs$/.test(f)),
            ...repoFiles({ under: 'deploy' }),
            repoFiles().find((f) => repoRelative(f) === 'Dockerfile')!,
        ].map((abs) => ({ rel: repoRelative(abs), text: readFileSync(abs, 'utf8') }));
        expect(shipped.length).toBeGreaterThan(3);
        for (const fixture of Object.keys(OUTSIDE_SRC_WRITERS)) {
            const named = shipped.filter((f) => f.text.includes(fixture) || /\bdb:seed\b(?!-)/.test(f.text)).map((f) => f.rel);
            expect({ fixture, named }).toEqual({ fixture, named: [] });
        }
    });

    it('every file whose code names CLIENT is listed — and every listed file still does', () => {
        const naming = srcFiles.filter((f) => namesClient(f.code)).map((f) => f.rel).sort();
        expect(naming).toEqual([...Object.keys(NAMING_FILES), ...Object.keys(WRITERS)].sort());
    });

    it('only the listed writer writes it to a membership or an invitation, in any spelling — and it still does', () => {
        const writes = srcFiles.filter((f) => WRITES_CLIENT.some((re) => re.test(f.code))).map((f) => f.rel);
        expect(writes).toEqual(Object.keys(WRITERS));
    });

    it('the one writer is the client invitation, and only the client-people usecase calls it', () => {
        const callers = srcFiles
            .filter((f) => /\bwriteClientInviteInTx\b/.test(f.code))
            .map((f) => f.rel)
            .sort();
        expect(callers).toEqual(['src/app-layer/usecases/client-people.ts', 'src/app-layer/usecases/tenant-invites.ts']);
    });

    it('the write detector is not blind (each spelling is caught)', () => {
        for (const sample of [
            "data: { role: 'CLIENT' }",
            'data: { role: Role.CLIENT }',
            'data: { role: CLIENT }',
            "modifiedToRole: 'CLIENT'",
            `UPDATE "TenantMembership" SET "role" = 'CLIENT'`,
            `VALUES ('CLIENT'::"Role")`,
        ]) {
            expect({ sample, caught: WRITES_CLIENT.some((re) => re.test(sample)) }).toEqual({ sample, caught: true });
        }
        // A reader's comparison is not a write.
        expect(WRITES_CLIENT.some((re) => re.test("if (m.role === 'CLIENT')"))).toBe(false);
    });

    it('no writers’ list carries it; every refusing list does', () => {
        expect(TENANT_ROLES).toContain('CLIENT');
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
            expect(writersList as readonly string[]).not.toContain('CLIENT');
        }
        expect(BUILT_IN_SCOPE_ROLES as readonly string[]).toContain('CLIENT');
        expect(NEVER_GROUP_MAPPED_ROLES).toContain('CLIENT');
    });
});

// ─── BEHAVIOUR ─────────────────────────────────────────────────────

const owner = () => makeRequestContext('OWNER', { tenantId: 'tenant-1', userId: 'owner-1' });
const NOT_HERE = /CLIENT role cannot be assigned here/;

beforeEach(() => {
    jest.clearAllMocks();
    mockRunInTx.mockImplementation(async () => {
        throw new Error('the database was reached');
    });
});

describe('BEHAVIOUR — every writer refuses it', () => {
    it('the members-page role change refuses it as a target, for an OWNER, before the database', async () => {
        await expect(updateTenantMemberRole(owner(), { membershipId: 'm-1', role: 'CLIENT' })).rejects.toThrow(NOT_HERE);
        expect(mockRunInTx).not.toHaveBeenCalled();
    });

    it('createInviteToken refuses it before touching the database', async () => {
        await expect(createInviteToken(owner(), { email: 'x@example.com', role: 'CLIENT' as never })).rejects.toThrow(NOT_HERE);
        expect(mockRunInTx).not.toHaveBeenCalled();
    });

    it('redeemInvite materialises no membership from a CLIENT invite row that carries no level', async () => {
        prismaMock.tenantInvite.updateMany.mockResolvedValue({ count: 1 });
        prismaMock.tenantInvite.findUnique.mockResolvedValue({
            id: 'inv-1',
            tenantId: 'tenant-1',
            email: 'x@example.com',
            role: 'CLIENT',
            invitedById: 'owner-1',
            clientLevel: null,
            createdAt: new Date(),
        });
        await expect(redeemInvite({ token: 't', userId: 'u-1', userEmail: 'x@example.com' })).rejects.toThrow(
            /carries no level/,
        );
        expect(prismaMock.$transaction).not.toHaveBeenCalled();
    });

    it('an access review MODIFY cannot target it', () => {
        expect(SubmitDecisionSchema.safeParse({ decision: 'MODIFY', modifiedToRole: 'CLIENT' }).success).toBe(false);
    });

    it('a custom role cannot be built on it', async () => {
        await expect(
            createCustomRole(owner(), {
                name: 'Outside',
                baseRole: 'CLIENT' as never,
                permissionsJson: getPermissionsForRole('READER'),
            }),
        ).rejects.toThrow(/Invalid base role: CLIENT/);
    });

    it('it never carries a custom role', () => {
        expect(mayCarryCustomRole('CLIENT')).toBe(false);
    });

    it('SCIM: an IdP asking for it gets the default role, flagged blocked; a deprovision never touches it', () => {
        expect(resolveScimRole('CLIENT')).toEqual({ role: 'READER', blocked: true, requestedRole: 'CLIENT' });
        expect(isScimStatusProtectedRole('CLIENT')).toBe(true);
    });

    it('Entra: the schema refuses a mapping to it, and a stored one never wins', () => {
        const aadGroupId = '00000000-0000-4000-8000-000000000001';
        expect(EntraGroupMappingCreateSchema.safeParse({ aadGroupId, role: 'CLIENT' }).success).toBe(false);
        const r = resolveRoleFromGroups(
            ['g-x', 'g-r'],
            [
                { aadGroupId: 'g-x', role: 'CLIENT', priority: 1000 },
                { aadGroupId: 'g-r', role: 'READER', priority: 0 },
            ] as never,
        );
        expect(JSON.stringify(r)).not.toContain('"CLIENT"');
    });

    it('Entra: a mapping never moves a membership that holds it into a product role', async () => {
        const update = jest.fn();
        const result = await syncEntraMembershipRole(
            { userId: 'u1', tenantId: 't1', aadGroups: ['g-r'] },
            {
                db: {
                    tenantIdentityProvider: { findFirst: async () => null },
                    tenantEntraGroupMapping: { findMany: async () => [{ aadGroupId: 'g-r', role: 'READER', priority: 0 }] },
                    tenantMembership: { findFirst: async () => ({ id: 'm1', role: 'CLIENT' }), update },
                },
            },
        );
        expect(result).toEqual({ effectiveRole: 'CLIENT', changed: false, gateDenied: false });
        expect(update).not.toHaveBeenCalled();
    });

    it('SSO JIT: the default role cannot be it', () => {
        const base = { name: 'IdP', type: 'OIDC', config: {}, allowJitProvisioning: true };
        expect(UpsertSsoConfigInput.safeParse({ ...base, jitDefaultRole: 'CLIENT' }).success).toBe(false);
    });

    it('an agent is never transferred to it', () => {
        expect(TRANSFER_RECIPIENT_MEMBERSHIP_ROLES as readonly string[]).not.toContain('CLIENT');
    });
});

describe('BEHAVIOUR — a membership holding it is never moved into a firm role', () => {
    it('the members-page role change refuses a change OUT of it, with a named reason, writing nothing', async () => {
        const update = jest.fn();
        const db = {
            $executeRawUnsafe: jest.fn().mockResolvedValue(0),
            tenantMembership: {
                findFirst: jest.fn().mockResolvedValue({
                    id: 'm-1',
                    userId: 'u-1',
                    role: 'CLIENT',
                    customRoleId: null,
                    user: { id: 'u-1', email: 'u@x' },
                }),
                update,
            },
        };
        mockRunInTx.mockImplementation(async (_ctx: unknown, fn: (tx: unknown) => unknown) => fn(db));
        await expect(updateTenantMemberRole(owner(), { membershipId: 'm-1', role: 'AUDITOR' })).rejects.toMatchObject({
            status: 409,
            details: { reason: CLIENT_ROLE_CHANGE_REFUSAL },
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
                    snapshotRole: 'CLIENT',
                    decision: null,
                    accessReview: { id: 'ar-1', tenantId: 'tenant-1', status: 'OPEN', reviewerUserId: 'owner-1', deletedAt: null },
                }),
                updateMany,
            },
        };
        mockRunInTx.mockImplementation(async (_ctx: unknown, fn: (tx: unknown) => unknown) => fn(db));
        await expect(submitDecision(owner(), 'd-1', { decision: 'MODIFY', modifiedToRole: 'READER' })).rejects.toMatchObject({
            status: 409,
            details: { reason: MEMBER_DECISION_REFUSAL.CLIENT_STAYS_CLIENT },
        });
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
                        membership: { id: 'm-1', userId: 'u-1', role: 'CLIENT', status: 'ACTIVE', customRoleId: null },
                        subjectUser: { id: 'u-1', email: 'u@x', name: null },
                    },
                ]),
            },
            tenantMembership: { findMany: jest.fn(), update: jest.fn() },
        };
        mockRunInTx.mockImplementation(async (_ctx: unknown, fn: (tx: unknown) => unknown) => fn(db));
        await expect(closeAccessReview(owner(), 'ar-1')).rejects.toThrow(MEMBER_DECISION_REFUSAL.CLIENT_STAYS_CLIENT);
        expect(db.tenantMembership.update).not.toHaveBeenCalled();
    });
});

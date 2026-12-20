/**
 * THE EVIDENCE BRAKE, HELD ON (agent code execution, Step 5, deploy 1 of 2).
 *
 * `EVIDENCE_PROPOSALS_IMPLEMENTED` is false in deploy 1, and setting it back to
 * false is the rollback deploy 2 promises. This suite holds it on for the
 * modules it loads and proves, against a real database:
 *
 *   1. asking for a run's file to become evidence is refused by reason and
 *      stores nothing;
 *   2. a row a newer container wrote is refused at approval BEFORE the
 *      signature and the claim, so it stays PENDING, and no Evidence is made;
 *   3. the review diff shows it KIND_NOT_APPROVABLE (not unreadable), so
 *      Approve is withheld;
 *   4. it can still be rejected.
 *
 * The seeded row is a VALID payload naming a real file, so the brake is the
 * only thing that can refuse it.
 */
process.env.STORAGE_PROVIDER = 'local';
process.env.FILE_STORAGE_ROOT = process.env.FILE_STORAGE_ROOT || '/tmp/test-evidence-uploads';

jest.mock('@/lib/agentic/proposal-kind-rollout', () => {
    const actual = jest.requireActual('@/lib/agentic/proposal-kind-rollout');
    return {
        ...actual,
        EVIDENCE_PROPOSALS_IMPLEMENTED: false,
        withheldProposalDiff: (kind: string) => actual.withheldProposalDiff(kind, undefined, undefined, false),
    };
});

import { createHash, randomUUID } from 'crypto';
import { PrismaClient, type Role } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';

import { DB_URL, DB_AVAILABLE } from './db-helper';
import { hashForLookup } from '@/lib/security/encryption';
import { createTenantWithDek } from '@/lib/security/tenant-key-manager';
import { runInTenantContext } from '@/lib/db/rls-middleware';
import { TENANT_TX_OPTIONS } from '@/lib/db/concurrency-limits';
import { EVIDENCE_PROPOSALS_IMPLEMENTED } from '@/lib/agentic/proposal-kind-rollout';
import { isDiffReviewable } from '@/lib/agentic/proposal-diff-status';
import { proposeRunCodeEvidence } from '@/app-layer/usecases/agent-run-code';
import { EVIDENCE_PROPOSALS_NOT_AVAILABLE } from '@/app-layer/usecases/evidence-proposal';
import { approveAgentProposal, rejectAgentProposal } from '@/app-layer/usecases/agent-proposals';
import { buildProposalDiffs } from '@/app-layer/usecases/agent-proposal-diff';
import { makeRequestContext } from '../helpers/make-context';
import { deleteAuditRowsForTenants } from '../helpers/audit-cleanup';

const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: DB_URL }), transactionOptions: TENANT_TX_OPTIONS });
const describeFn = DB_AVAILABLE ? describe : describe.skip;
jest.setTimeout(120_000);

const SUITE = `creb-${randomUUID().slice(0, 8)}`;
const T = `t-${SUITE}`;
const OWNER = `u-owner-${SUITE}`;
const ADMIN = `u-admin-${SUITE}`;
const owner = () => makeRequestContext('OWNER' as Role, { tenantId: T, tenantSlug: T, userId: OWNER });
const admin = () => makeRequestContext('ADMIN' as Role, { tenantId: T, tenantSlug: T, userId: ADMIN });

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('chart')]);
const SHA = createHash('sha256').update(PNG).digest('hex');
let RUN = '';
let FILE = '';

async function refusalReason(p: Promise<unknown>): Promise<unknown> {
    try {
        await p;
    } catch (e) {
        return (e as { details?: { reason?: unknown } }).details?.reason ?? null;
    }
    throw new Error('expected a refusal, and the call succeeded');
}

async function cleanup(): Promise<void> {
    await prisma.agentProposalApproval.deleteMany({ where: { tenantId: T } }).catch(() => {});
    await prisma.agentProposal.deleteMany({ where: { tenantId: T } }).catch(() => {});
    await prisma.evidence.deleteMany({ where: { tenantId: T } }).catch(() => {});
    await prisma.agentRunCodeArtefact.deleteMany({ where: { tenantId: T } }).catch(() => {});
    await prisma.workflowRun.deleteMany({ where: { tenantId: T } }).catch(() => {});
    await deleteAuditRowsForTenants(prisma, [T]).catch(() => {});
    await prisma.$transaction(async (tx) => {
        await tx.$executeRawUnsafe(`SET LOCAL session_replication_role = 'replica'`);
        await tx.$executeRawUnsafe(`DELETE FROM "TenantMembership" WHERE "tenantId" = $1`, T);
    });
    await prisma.tenant.deleteMany({ where: { id: T } });
    await prisma.user.deleteMany({ where: { id: { in: [OWNER, ADMIN] } } });
}

async function seedRow(): Promise<string> {
    const row = await runInTenantContext(owner(), (db) =>
        db.agentProposal.create({
            data: {
                tenantId: T,
                kind: 'EVIDENCE',
                operation: 'CREATE',
                status: 'PENDING',
                composedByUserId: OWNER,
                payloadJson: JSON.stringify({
                    runId: RUN,
                    artefactId: FILE,
                    fileName: 'chart.png',
                    byteSize: PNG.length,
                    sha256: SHA,
                    title: 'Q3 chart',
                    description: null,
                    controlIds: [],
                }),
            },
            select: { id: true },
        }),
    );
    return row.id;
}

describeFn('the EVIDENCE brake, held on (real DB)', () => {
    beforeAll(async () => {
        await prisma.$connect();
        await cleanup();
        await createTenantWithDek({ id: T, name: T, slug: T });
        for (const [id, role] of [[OWNER, 'OWNER'], [ADMIN, 'ADMIN']] as const) {
            const email = `${id}@example.test`;
            await prisma.user.create({ data: { id, email, emailHash: hashForLookup(email) } });
            await prisma.tenantMembership.create({ data: { tenantId: T, userId: id, role, status: 'ACTIVE' } });
        }
        RUN = (await prisma.workflowRun.create({ data: { tenantId: T, workflowKey: 'agent-profile:p@v1', status: 'COMPLETED' } })).id;
        FILE = await runInTenantContext(owner(), async (db) =>
            (
                await db.agentRunCodeArtefact.create({
                    data: { tenantId: T, runId: RUN, stepSeq: 1, codeFileName: 'chart.png', codeFileContent: PNG.toString('base64'), byteSize: PNG.length, sha256: SHA },
                    select: { id: true },
                })
            ).id,
        );
    });

    afterAll(async () => {
        await cleanup();
        await prisma.$disconnect();
    });

    it('reads as false to every module this suite loads', () => {
        expect(EVIDENCE_PROPOSALS_IMPLEMENTED).toBe(false);
    });

    it('asking is refused by reason, and stores nothing', async () => {
        expect(await refusalReason(proposeRunCodeEvidence(owner(), RUN, FILE, {}))).toBe(EVIDENCE_PROPOSALS_NOT_AVAILABLE);
        expect(await prisma.agentProposal.count({ where: { tenantId: T } })).toBe(0);
    });

    it('a row a newer container wrote is shown KIND_NOT_APPROVABLE, not unreadable', async () => {
        const id = await seedRow();
        // Through the app's client: the payload is encrypted at rest.
        const row = await runInTenantContext(admin(), (db) => db.agentProposal.findUniqueOrThrow({ where: { id } }));
        const diff = (await buildProposalDiffs(admin(), [{ ...row, operation: row.operation ?? 'CREATE' }])).get(id);
        expect(diff?.status).toBe('KIND_NOT_APPROVABLE');
        expect(isDiffReviewable(diff!)).toBe(false);
    });

    it('is refused at approval before the signature and the claim, and makes no evidence', async () => {
        const id = await seedRow();
        expect(await refusalReason(approveAgentProposal(admin(), id))).toBe(EVIDENCE_PROPOSALS_NOT_AVAILABLE);
        const row = await prisma.agentProposal.findUniqueOrThrow({ where: { id } });
        expect(row.status).toBe('PENDING');
        expect(await prisma.agentProposalApproval.count({ where: { proposalId: id } })).toBe(0);
        expect(await prisma.evidence.count({ where: { tenantId: T } })).toBe(0);
    });

    it('can still be rejected', async () => {
        const id = await seedRow();
        await rejectAgentProposal(admin(), id);
        expect((await prisma.agentProposal.findUniqueOrThrow({ where: { id } })).status).toBe('REJECTED');
    });
});

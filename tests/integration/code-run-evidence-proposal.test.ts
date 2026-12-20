/**
 * "ATTACH AS EVIDENCE" (agent code execution, Step 5,
 * `docs/agent-code-execution-design.md`, "Step 5 — The run page"), through the
 * real usecases and the real database.
 *
 * A person asks for one of a run's code files to become Evidence. That QUEUES
 * an EVIDENCE proposal and writes no Evidence; a person who may upload
 * evidence and open the run approves it, and approval uploads the file as
 * THEM, carrying the artefact's SHA-256. Owner decisions of 2026-12-20: a kind
 * of its own, and the person who asked approves only under the compose rule.
 *
 * The kind ships in two deploys. This suite holds the brake RELEASED (what
 * deploy 2 ships); `code-run-evidence-proposal-brake.test.ts` holds it on.
 */
// uploadEvidenceFile needs the local storage provider in tests (mirrors
// risk-asset-evidence-usecase.test.ts). Set before the storage singleton.
process.env.STORAGE_PROVIDER = 'local';
process.env.FILE_STORAGE_ROOT = process.env.FILE_STORAGE_ROOT || '/tmp/test-evidence-uploads';

// THE BRAKE RELEASED, as deploy 2 ships it. The brake HELD is the sibling
// suite `code-run-evidence-proposal-brake.test.ts`.
jest.mock('@/lib/agentic/proposal-kind-rollout', () => {
    const actual = jest.requireActual('@/lib/agentic/proposal-kind-rollout');
    return {
        ...actual,
        EVIDENCE_PROPOSALS_IMPLEMENTED: true,
        withheldProposalDiff: (kind: string) => actual.withheldProposalDiff(kind, undefined, undefined, true),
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
import { getPermissionsForRole } from '@/lib/permissions';
import { listRunCodeFiles, proposeRunCodeEvidence, readRunCodeFile } from '@/app-layer/usecases/agent-run-code';
import { approveAgentProposal, rejectAgentProposal } from '@/app-layer/usecases/agent-proposals';
import { buildProposalDiffs } from '@/app-layer/usecases/agent-proposal-diff';
import type { RequestContext } from '@/app-layer/types';
import { makeRequestContext } from '../helpers/make-context';
import { deleteAuditRowsForTenants } from '../helpers/audit-cleanup';

const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: DB_URL }), transactionOptions: TENANT_TX_OPTIONS });
const describeFn = DB_AVAILABLE ? describe : describe.skip;
jest.setTimeout(180_000);

const SUITE = `crep-${randomUUID().slice(0, 8)}`;
const TA = `ta-${SUITE}`;
const TB = `tb-${SUITE}`;
const USERS = {
    ownerA: `ua-owner-${SUITE}`,
    adminA: `ua-admin-${SUITE}`,
    editorA: `ua-editor-${SUITE}`,
    ownerB: `ub-owner-${SUITE}`,
};

const ctx = (tenantId: string, role: Role, userId: string, over: Partial<RequestContext> = {}): RequestContext =>
    makeRequestContext(role, { tenantId, tenantSlug: tenantId, userId, ...over });
const ownerA = (over: Partial<RequestContext> = {}) => ctx(TA, 'OWNER', USERS.ownerA, over);
const adminA = (over: Partial<RequestContext> = {}) => ctx(TA, 'ADMIN', USERS.adminA, over);
const editorA = () => ctx(TA, 'EDITOR', USERS.editorA);
const ownerB = () => ctx(TB, 'OWNER', USERS.ownerB);

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('chart-bytes')]);
const SVG = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>');
const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');

let RUN_A = '';
let RUN_B = '';
let CHART = '';
let SVG_FILE = '';
let FOREIGN = '';
let CONTROL = '';

async function refusalOf(p: Promise<unknown>): Promise<string> {
    try {
        await p;
    } catch (err) {
        const details = ((err as { details?: Record<string, unknown> }).details ?? {}) as Record<string, unknown>;
        if (typeof details.reason === 'string') return details.reason;
        const status = (err as { status?: number }).status;
        return `HTTP_${status ?? '?'}:${(err as Error).message}`;
    }
    return 'NO_REFUSAL';
}

async function addArtefact(tenantId: string, runId: string, name: string, bytes: Buffer): Promise<string> {
    const c = makeRequestContext('OWNER', { tenantId, tenantSlug: tenantId, userId: USERS.ownerA });
    return runInTenantContext(c, async (db) => {
        const row = await db.agentRunCodeArtefact.create({
            data: {
                tenantId,
                runId,
                stepSeq: 1,
                codeFileName: name,
                codeFileContent: bytes.toString('base64'),
                byteSize: bytes.length,
                sha256: sha(bytes),
            },
            select: { id: true },
        });
        return row.id;
    });
}

const evidenceCount = (tenantId: string) => prisma.evidence.count({ where: { tenantId } });

async function cleanup(): Promise<void> {
    const tenants = [TA, TB];
    await prisma.agentProposalApproval.deleteMany({ where: { tenantId: { in: tenants } } }).catch(() => {});
    await prisma.agentProposal.deleteMany({ where: { tenantId: { in: tenants } } }).catch(() => {});
    await prisma.evidenceControlLink.deleteMany({ where: { tenantId: { in: tenants } } }).catch(() => {});
    await prisma.evidence.deleteMany({ where: { tenantId: { in: tenants } } }).catch(() => {});
    await prisma.fileRecord.deleteMany({ where: { tenantId: { in: tenants } } }).catch(() => {});
    await prisma.agentRunCodeArtefact.deleteMany({ where: { tenantId: { in: tenants } } }).catch(() => {});
    await prisma.workflowRun.deleteMany({ where: { tenantId: { in: tenants } } }).catch(() => {});
    await prisma.control.deleteMany({ where: { tenantId: { in: tenants } } }).catch(() => {});
    await prisma.tenantSecuritySettings.deleteMany({ where: { tenantId: { in: tenants } } }).catch(() => {});
    await deleteAuditRowsForTenants(prisma, tenants).catch(() => {});
    await prisma.$transaction(async (tx) => {
        await tx.$executeRawUnsafe(`SET LOCAL session_replication_role = 'replica'`);
        await tx.$executeRawUnsafe(`DELETE FROM "TenantMembership" WHERE "tenantId" = ANY($1::text[])`, tenants);
    });
    await prisma.tenant.deleteMany({ where: { id: { in: tenants } } });
    await prisma.user.deleteMany({ where: { id: { in: Object.values(USERS) } } });
}

describeFn('"Attach as evidence" queues a proposal; approval uploads the file as the approver (real DB)', () => {
    beforeAll(async () => {
        await prisma.$connect();
        await cleanup();
        for (const t of [TA, TB]) await createTenantWithDek({ id: t, name: t, slug: t });
        const member = async (tenantId: string, id: string, role: Role) => {
            const email = `${id}@example.test`;
            await prisma.user.create({ data: { id, email, emailHash: hashForLookup(email) } });
            await prisma.tenantMembership.create({ data: { tenantId, userId: id, role, status: 'ACTIVE' } });
        };
        await member(TA, USERS.ownerA, 'OWNER');
        await member(TA, USERS.adminA, 'ADMIN');
        await member(TA, USERS.editorA, 'EDITOR');
        await member(TB, USERS.ownerB, 'OWNER');
        RUN_A = (await prisma.workflowRun.create({ data: { tenantId: TA, workflowKey: 'agent-profile:p@v1', status: 'COMPLETED' } })).id;
        RUN_B = (await prisma.workflowRun.create({ data: { tenantId: TB, workflowKey: 'agent-profile:p@v1', status: 'COMPLETED' } })).id;
        CHART = await addArtefact(TA, RUN_A, 'chart.png', PNG);
        SVG_FILE = await addArtefact(TA, RUN_A, 'chart.svg', SVG);
        FOREIGN = await addArtefact(TB, RUN_B, 'theirs.png', PNG);
        CONTROL = (await prisma.control.create({ data: { tenantId: TA, name: 'Access review', code: `AC-${SUITE}` } })).id;
    });

    afterAll(async () => {
        await cleanup();
        await prisma.$disconnect();
    });

    it('the run page lists the files without bytes, and the route reads the bytes', async () => {
        const files = await listRunCodeFiles(ownerA(), RUN_A);
        expect(files.map((f) => [f.name, f.display]).sort()).toEqual([
            ['chart.png', 'IMAGE'],
            ['chart.svg', 'DOWNLOAD'],
        ]);
        expect(files[0]).not.toHaveProperty('content');
        const png = await readRunCodeFile(ownerA(), RUN_A, CHART);
        expect(png.inlineType).toBe('image/png');
        expect(png.sha256).toBe(sha(PNG));
        const svg = await readRunCodeFile(ownerA(), RUN_A, SVG_FILE);
        expect(svg.inlineType).toBeNull();
    });

    it("another workspace's file, or a file named under another run, reads as absent", async () => {
        expect(await refusalOf(readRunCodeFile(ownerA(), RUN_A, FOREIGN))).toMatch(/^HTTP_404/);
        expect(await refusalOf(readRunCodeFile(ownerB(), RUN_A, CHART))).toMatch(/^HTTP_404/);
        expect(await refusalOf(listRunCodeFiles(ownerB(), RUN_A))).toMatch(/^HTTP_404/);
    });

    it('a reader without the agent activity view is refused', async () => {
        const perms = getPermissionsForRole('EDITOR');
        expect(await refusalOf(readRunCodeFile(editorA(), RUN_A, CHART))).toMatch(/^HTTP_403/);
        expect(perms.admin.view).toBe(false);
    });

    it('asking writes a PENDING EVIDENCE proposal and NO evidence', async () => {
        const before = await evidenceCount(TA);
        const p = await proposeRunCodeEvidence(ownerA(), RUN_A, CHART, { title: 'Q3 risk chart', controlIds: [CONTROL] });
        expect(p).toMatchObject({ kind: 'EVIDENCE', status: 'PENDING', operation: 'CREATE' });
        expect(await evidenceCount(TA)).toBe(before);
        const row = await prisma.agentProposal.findUniqueOrThrow({ where: { id: p.id } });
        expect(row.composedByUserId).toBe(USERS.ownerA);
        expect(row.agentId).toBeNull();

        // The review diff shows the file and the control, by code and name.
        // Read through the app's client: the payload is encrypted at rest.
        const decrypted = await runInTenantContext(adminA(), (db) => db.agentProposal.findUniqueOrThrow({ where: { id: p.id } }));
        const diff = (await buildProposalDiffs(adminA(), [{ ...decrypted, operation: decrypted.operation ?? 'CREATE' }])).get(p.id);
        expect(diff?.status).toBe('CREATE');
        expect(diff?.evidenceFile).toEqual({ runId: RUN_A, artefactId: CHART, fileName: 'chart.png', display: 'IMAGE' });
        expect(diff?.fields.find((f) => f.field === 'controlIds')?.after).toContain('Access review');
    });

    it('the person who asked may not approve it while the compose rule is on (the default)', async () => {
        const p = await proposeRunCodeEvidence(ownerA(), RUN_A, CHART, {});
        expect(await refusalOf(approveAgentProposal(ownerA(), p.id))).toBe('COMPOSER_MAY_NOT_APPROVE');
        // Withdrawing it stays allowed: a rejection by the composer is a withdrawal.
        await rejectAgentProposal(ownerA(), p.id);
        expect((await prisma.agentProposal.findUniqueOrThrow({ where: { id: p.id } })).status).toBe('REJECTED');
    });

    it('an EDITOR uploads evidence but cannot open the run, so may not approve it', async () => {
        const p = await proposeRunCodeEvidence(ownerA(), RUN_A, CHART, {});
        expect(await refusalOf(approveAgentProposal(editorA(), p.id))).toBe('EVIDENCE_APPROVER_NEEDS_RUN_READ');
        expect((await prisma.agentProposal.findUniqueOrThrow({ where: { id: p.id } })).status).toBe('PENDING');
    });

    it('a second person approves it, and the evidence is the artefact, uploaded as them', async () => {
        const before = await evidenceCount(TA);
        const p = await proposeRunCodeEvidence(ownerA(), RUN_A, CHART, { title: 'Q3 risk chart', controlIds: [CONTROL] });
        const out = await approveAgentProposal(adminA(), p.id);
        expect(out).toMatchObject({ status: 'ACCEPTED' });
        const row = await prisma.agentProposal.findUniqueOrThrow({ where: { id: p.id } });
        expect(row.createdEntityId).toBeTruthy();
        const evidence = await prisma.evidence.findUniqueOrThrow({
            where: { id: row.createdEntityId as string },
            include: { evidenceControlLinks: true },
        });
        expect(evidence.type).toBe('FILE');
        expect(evidence.evidenceControlLinks.map((l) => l.controlId)).toEqual([CONTROL]);
        const file = await prisma.fileRecord.findUniqueOrThrow({ where: { id: evidence.fileRecordId as string } });
        expect(file.sha256).toBe(sha(PNG));
        expect(file.uploadedByUserId ?? USERS.adminA).toBe(USERS.adminA);
        expect(await evidenceCount(TA)).toBe(before + 1);
    });

    it('edits are refused, and the row stays PENDING', async () => {
        const p = await proposeRunCodeEvidence(ownerA(), RUN_A, CHART, {});
        expect(await refusalOf(approveAgentProposal(adminA(), p.id, { edits: { title: 'other' } }))).toBe(
            'EVIDENCE_PROPOSAL_NOT_EDITABLE',
        );
        expect((await prisma.agentProposal.findUniqueOrThrow({ where: { id: p.id } })).status).toBe('PENDING');
    });

    it('a file that changed after it was asked for is refused, and the row stays PENDING', async () => {
        const changed = await addArtefact(TA, RUN_A, 'later.png', PNG);
        const p = await proposeRunCodeEvidence(ownerA(), RUN_A, changed, {});
        await prisma.agentRunCodeArtefact.delete({ where: { id: changed } });
        expect(await refusalOf(approveAgentProposal(adminA(), p.id))).toBe('EVIDENCE_PROPOSAL_FILE_CHANGED');
        expect((await prisma.agentProposal.findUniqueOrThrow({ where: { id: p.id } })).status).toBe('PENDING');
    });

    it('a file the workspace would not store as evidence is refused when asked for', async () => {
        expect(await refusalOf(proposeRunCodeEvidence(ownerA(), RUN_A, SVG_FILE, {}))).toBe('EVIDENCE_PROPOSAL_FILE_NOT_STORABLE');
    });

    it("another workspace's file, or a control that does not exist, is refused when asked for", async () => {
        expect(await refusalOf(proposeRunCodeEvidence(ownerA(), RUN_A, FOREIGN, {}))).toMatch(/^HTTP_404/);
        expect(await refusalOf(proposeRunCodeEvidence(ownerA(), RUN_A, CHART, { controlIds: ['no-such-control'] }))).toBe(
            'EVIDENCE_PROPOSAL_CONTROL_NOT_FOUND',
        );
    });

    it('an API key, an agent and a job are refused: a person asks', async () => {
        expect(await refusalOf(proposeRunCodeEvidence(ownerA({ apiKeyId: 'key-1' }), RUN_A, CHART, {}))).toBe(
            'EVIDENCE_PROPOSAL_COMPOSED_BY_A_PERSON',
        );
        expect(await refusalOf(proposeRunCodeEvidence(ownerA({ agentId: 'agent-1' }), RUN_A, CHART, {}))).toBe(
            'EVIDENCE_PROPOSAL_COMPOSED_BY_A_PERSON',
        );
        expect(await refusalOf(proposeRunCodeEvidence(ownerA({ actorType: 'JOB' }), RUN_A, CHART, {}))).toBe(
            'EVIDENCE_PROPOSAL_COMPOSED_BY_A_PERSON',
        );
    });
});

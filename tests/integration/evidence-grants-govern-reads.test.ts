/**
 * What a role may see, take and change of the evidence register follows its
 * `evidence.view`, `evidence.download` and `evidence.edit` grants, on every door:
 *
 *   • without `view`, the register, its versions, its figures and every list of
 *     evidence on another record are refused; a record that merely names
 *     evidence is still served, without the evidence;
 *   • without `download`, the register reads as before and no bytes leave, nor
 *     is a file published to visitors of the trust center;
 *   • without `edit`, nothing is deleted, restored, purged or swept;
 *   • the built-in roles, which hold both, read as they did.
 */
process.env.STORAGE_PROVIDER = 'local';
process.env.FILE_STORAGE_ROOT = process.env.FILE_STORAGE_ROOT || '/tmp/test-evidence-grants-govern-reads';

import { PrismaClient, Role, MembershipStatus } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { randomUUID } from 'crypto';

import { DB_URL, DB_AVAILABLE } from './db-helper';
import { deleteAuditRowsForTenants } from '../helpers/audit-cleanup';
import { makeRequestContext } from '../helpers/make-context';
import { hashForLookup } from '@/lib/security/encryption';
import { TENANT_TX_OPTIONS } from '@/lib/db/concurrency-limits';
import { getPermissionsForRole } from '@/lib/permissions';
import type { RequestContext } from '@/app-layer/types';
import {
    bulkApproveEvidence,
    bulkDeleteEvidence,
    deleteEvidence,
    downloadEvidenceFile,
    getEvidence,
    getEvidenceFileRecord,
    getEvidenceFileVersions,
    getEvidenceMetrics,
    getEvidenceRetentionMetrics,
    linkEvidenceToControl,
    listEvidence,
    listEvidencePaginated,
    listEvidenceWithDeleted,
    purgeEvidence,
    restoreEvidence,
    reviewEvidence,
    unlinkEvidenceFromControl,
    uploadEvidenceFile,
} from '@/app-layer/usecases/evidence';
import {
    getRetentionMetrics,
    listExpiredEvidence,
    listExpiringEvidence,
    runRetentionSweepUsecase,
} from '@/app-layer/usecases/evidence-retention';
import { getControlEvidenceTab, listEvidenceLinks } from '@/app-layer/usecases/control/evidence';
import { getControl } from '@/app-layer/usecases/control/queries';
import { getTestRun, listRunEvidence } from '@/app-layer/usecases/control/test-plans';
import { getRiskEvidenceTab } from '@/app-layer/usecases/risk';
import { getAssetEvidenceTab } from '@/app-layer/usecases/asset';
import { getTaskEvidenceTab } from '@/app-layer/usecases/task';
import {
    getAssetInheritedEvidence,
    getRiskInheritedEvidence,
} from '@/app-layer/usecases/inherited-control-data';
import { getFinding } from '@/app-layer/usecases/finding';
import { getIncident } from '@/app-layer/usecases/incident';
import { getPolicy, updatePolicyMetadata } from '@/app-layer/usecases/policy';
import { listPolicyEvidenceItems } from '@/app-layer/usecases/policy-evidence';
import { addTrustCenterDocument } from '@/app-layer/usecases/trust-center-documents';

const prisma = new PrismaClient({
    adapter: new PrismaPg({ connectionString: DB_URL }),
    transactionOptions: TENANT_TX_OPTIONS,
});
const describeFn = DB_AVAILABLE ? describe : describe.skip;
jest.setTimeout(60_000);

const TAG = `eggr-${randomUUID().slice(0, 8)}`;
const TENANT = `t-${TAG}`;
const TITLE = `Quarterly access export ${TAG}`;
let userId = '';
const id = {
    control: '', risk: '', asset: '', task: '', finding: '', incident: '', policy: '', run: '', evidence: '', file: '',
};

/** A member whose role grants evidence as `grants` says and everything else as `role` does. */
function member(
    role: 'ADMIN' | 'EDITOR' | 'READER' | 'AUDITOR',
    grants: Partial<RequestContext['appPermissions']['evidence']> = {},
): RequestContext {
    const base = getPermissionsForRole(role);
    return makeRequestContext(role, {
        tenantId: TENANT,
        tenantSlug: TAG,
        userId,
        appPermissions: { ...base, evidence: { ...base.evidence, ...grants } },
    });
}

/** Every read whose whole answer is evidence. */
const EVIDENCE_READS: Record<string, (ctx: RequestContext) => Promise<unknown>> = {
    'the register': (ctx) => listEvidence(ctx),
    'the register, a page at a time': (ctx) => listEvidencePaginated(ctx, { limit: 10 }),
    'one record': (ctx) => getEvidence(ctx, id.evidence),
    'the register with deleted records': (ctx) => listEvidenceWithDeleted(ctx),
    'its storage figures': (ctx) => getEvidenceMetrics(ctx),
    'its status figures': (ctx) => getEvidenceRetentionMetrics(ctx),
    'its retention figures': (ctx) => getRetentionMetrics(ctx),
    'expiring records': (ctx) => listExpiringEvidence(ctx),
    'expired records': (ctx) => listExpiredEvidence(ctx),
    'the versions of a file': (ctx) => getEvidenceFileVersions(ctx, id.evidence),
    'the stored file record': (ctx) => getEvidenceFileRecord(ctx, id.file),
    'the evidence of a control': (ctx) => getControlEvidenceTab(ctx, id.control),
    'the links of a control': (ctx) => listEvidenceLinks(ctx, id.control),
    'the evidence of a risk': (ctx) => getRiskEvidenceTab(ctx, id.risk),
    'the evidence of an asset': (ctx) => getAssetEvidenceTab(ctx, id.asset),
    'the evidence of a task': (ctx) => getTaskEvidenceTab(ctx, id.task),
    'the evidence a risk inherits': (ctx) => getRiskInheritedEvidence(ctx, id.risk),
    'the evidence an asset inherits': (ctx) => getAssetInheritedEvidence(ctx, id.asset),
};

/** Every record that names evidence among other things it holds. */
const RECORDS_NAMING_EVIDENCE: Record<string, (ctx: RequestContext) => Promise<unknown>> = {
    'a control': (ctx) => getControl(ctx, id.control),
    'a finding': (ctx) => getFinding(ctx, id.finding),
    'an incident': (ctx) => getIncident(ctx, id.incident),
    'a policy': (ctx) => getPolicy(ctx, id.policy),
    'a policy checklist': (ctx) => listPolicyEvidenceItems(ctx, id.policy),
    'a test run': (ctx) => getTestRun(ctx, id.run),
    'a test run evidence list': (ctx) => listRunEvidence(ctx, id.run),
};

const NONE = `none-${TAG}`;
/** Every act of an administrator that removes a record, or brings one back. */
const REGISTER_REMOVALS: Record<string, (ctx: RequestContext) => Promise<unknown>> = {
    'delete': (ctx) => deleteEvidence(ctx, NONE),
    'bulk delete': (ctx) => bulkDeleteEvidence(ctx, [NONE]),
    'restore': (ctx) => restoreEvidence(ctx, NONE),
    'purge': (ctx) => purgeEvidence(ctx, NONE),
    'the retention sweep': (ctx) => runRetentionSweepUsecase(ctx, { dryRun: true }),
};
/** Every act on a record that changes what it is linked to or decided. */
const RECORD_DECISIONS: Record<string, (ctx: RequestContext) => Promise<unknown>> = {
    'link to a control': (ctx) => linkEvidenceToControl(ctx, NONE, id.control),
    'unlink from a control': (ctx) => unlinkEvidenceFromControl(ctx, NONE, id.control),
    'approve': (ctx) => reviewEvidence(ctx, NONE, { action: 'APPROVED' }),
    'bulk approve': (ctx) => bulkApproveEvidence(ctx, [NONE]),
};

beforeAll(async () => {
    if (!DB_AVAILABLE) return;
    await prisma.tenant.create({ data: { id: TENANT, name: TAG, slug: TAG } });
    const email = `${TAG}@example.test`;
    userId = (await prisma.user.create({ data: { email, emailHash: hashForLookup(email) } })).id;
    await prisma.tenantMembership.create({
        data: { tenantId: TENANT, userId, role: Role.OWNER, status: MembershipStatus.ACTIVE },
    });

    id.control = (await prisma.control.create({ data: { tenantId: TENANT, name: 'Access rights' } })).id;
    id.risk = (await prisma.risk.create({ data: { tenantId: TENANT, title: 'Stale access' } })).id;
    id.asset = (await prisma.asset.create({ data: { tenantId: TENANT, name: 'Directory', type: 'SYSTEM' } })).id;
    id.task = (await prisma.task.create({ data: { tenantId: TENANT, title: 'Collect export', createdByUserId: userId } })).id;
    const seeded = await uploadEvidenceFile(
        member('ADMIN'),
        new File([`export ${randomUUID()}`], 'export.txt', { type: 'text/plain' }),
        { title: TITLE, controlId: id.control },
    );
    id.evidence = seeded.id;
    id.file = seeded.fileRecord.id;
    await prisma.fileRecord.update({ where: { id: id.file }, data: { scanStatus: 'CLEAN' } });
    await prisma.evidence.update({
        where: { id: id.evidence },
        data: { taskId: id.task, retentionUntil: new Date(Date.now() + 86_400_000) },
    });

    const link = { tenantId: TENANT, evidenceId: id.evidence };
    await prisma.evidenceRiskLink.create({ data: { ...link, riskId: id.risk } });
    await prisma.evidenceAssetLink.create({ data: { ...link, assetId: id.asset } });
    await prisma.controlEvidenceLink.create({
        data: { tenantId: TENANT, controlId: id.control, kind: 'LINK', url: 'https://x.example/doc', note: TITLE, createdByUserId: userId },
    });
    id.finding = (await prisma.finding.create({
        data: { tenantId: TENANT, title: 'Gap', description: 'seeded', severity: 'LOW', type: 'OBSERVATION' },
    })).id;
    await prisma.findingEvidence.create({ data: { ...link, findingId: id.finding } });
    id.incident = (await prisma.incident.create({
        data: {
            tenantId: TENANT, reference: `INC-${TAG}`, title: 'Phishing', description: 'seeded', severity: 'HIGH',
            incidentType: 'phishing', detectedAt: new Date(), createdByUserId: userId,
        },
    })).id;
    await prisma.incidentEvidence.create({ data: { ...link, incidentId: id.incident, forensicCategory: 'SYSTEM_LOGS' } });
    id.policy = (await prisma.policy.create({ data: { tenantId: TENANT, title: 'Access policy', slug: `access-${TAG}` } })).id;
    await prisma.policyEvidenceItem.create({ data: { ...link, policyId: id.policy, label: 'Access export: 7 years' } });
    const plan = await prisma.controlTestPlan.create({
        data: { tenantId: TENANT, controlId: id.control, name: 'Access review', method: 'MANUAL', frequency: 'QUARTERLY', createdByUserId: userId },
    });
    id.run = (await prisma.controlTestRun.create({
        data: { tenantId: TENANT, controlId: id.control, testPlanId: plan.id, createdByUserId: userId },
    })).id;
    await prisma.controlTestEvidenceLink.create({ data: { ...link, testRunId: id.run, kind: 'EVIDENCE', createdByUserId: userId } });
});

afterAll(async () => {
    if (DB_AVAILABLE) {
        const where = { tenantId: TENANT };
        await prisma.controlTestEvidenceLink.deleteMany({ where });
        await prisma.controlTestRun.deleteMany({ where });
        await prisma.controlTestPlan.deleteMany({ where });
        await prisma.policyEvidenceItem.deleteMany({ where });
        await prisma.policy.deleteMany({ where });
        await prisma.incidentEvidence.deleteMany({ where });
        await prisma.incident.deleteMany({ where });
        await prisma.findingEvidence.deleteMany({ where });
        await prisma.finding.deleteMany({ where });
        await prisma.controlEvidenceLink.deleteMany({ where });
        await prisma.evidenceControlLink.deleteMany({ where });
        await prisma.evidenceRiskLink.deleteMany({ where });
        await prisma.evidenceAssetLink.deleteMany({ where });
        await prisma.evidence.deleteMany({ where });
        await prisma.fileRecord.deleteMany({ where });
        await prisma.task.deleteMany({ where });
        await prisma.asset.deleteMany({ where });
        await prisma.risk.deleteMany({ where });
        await prisma.control.deleteMany({ where });
        await deleteAuditRowsForTenants(prisma, TENANT);
        await prisma.$transaction(async (tx) => {
            await tx.$executeRawUnsafe(`SET LOCAL session_replication_role = 'replica'`);
            await tx.$executeRawUnsafe(`DELETE FROM "TenantMembership" WHERE "tenantId" = $1`, TENANT);
        });
        await prisma.user.deleteMany({ where: { id: userId } });
        await prisma.tenant.deleteMany({ where: { id: TENANT } });
    }
    await prisma.$disconnect();
});

/** The outcome as one word, so a failure never prints a payload. */
async function outcome(read: Promise<unknown>): Promise<'served' | number> {
    try {
        await read;
        return 'served';
    } catch (err) {
        return (err as { status?: number }).status ?? -1;
    }
}

describeFn('a role that may not view evidence', () => {
    // The admin base passes every coarse tier, so only the grant can refuse.
    const blind = () => member('ADMIN', { view: false });

    it.each(Object.keys(EVIDENCE_READS))('is refused %s', async (name) => {
        expect(await outcome(EVIDENCE_READS[name](member('ADMIN')))).toBe('served');
        expect(await outcome(EVIDENCE_READS[name](blind()))).toBe(403);
    });

    it.each(Object.keys(RECORD_DECISIONS))('is refused to %s', async (name) => {
        expect(await outcome(RECORD_DECISIONS[name](member('ADMIN')))).not.toBe(403);
        expect(await outcome(RECORD_DECISIONS[name](blind()))).toBe(403);
    });

    it.each(['download', 'preview'] as const)('is refused the bytes of a file: %s', async (purpose) => {
        expect(await outcome(downloadEvidenceFile(blind(), id.file, { purpose }))).toBe(403);
    });

    it.each(Object.keys(RECORDS_NAMING_EVIDENCE))('is served %s without its evidence', async (name) => {
        const seen = JSON.stringify(await RECORDS_NAMING_EVIDENCE[name](member('ADMIN')));
        expect(seen.includes(TITLE)).toBe(true);
        const withheld = JSON.stringify(await RECORDS_NAMING_EVIDENCE[name](blind()));
        expect(withheld.includes(TITLE)).toBe(false);
    });

    it('is answered a change to a policy without the evidence its checklist names', async () => {
        const change = (ctx: RequestContext) => updatePolicyMetadata(ctx, id.policy, { description: 'Reviewed yearly' });
        expect(JSON.stringify(await change(member('ADMIN'))).includes(TITLE)).toBe(true);
        expect(JSON.stringify(await change(blind())).includes(TITLE)).toBe(false);
    });
});

describeFn('a role that may view evidence and not change it', () => {
    it.each(Object.keys(REGISTER_REMOVALS))('is refused %s', async (name) => {
        expect(await outcome(REGISTER_REMOVALS[name](member('ADMIN')))).not.toBe(403);
        expect(await outcome(REGISTER_REMOVALS[name](member('ADMIN', { edit: false })))).toBe(403);
    });
});

describeFn('a file published through the trust center', () => {
    const publish = (ctx: RequestContext) =>
        addTrustCenterDocument(ctx, { label: 'Access export', fileRecordId: id.file, gated: true });
    const withoutRegister = (): RequestContext => {
        const ctx = member('ADMIN');
        return { ...ctx, appPermissions: { ...ctx.appPermissions, admin: { ...ctx.appPermissions.admin, agent_registry: false } } };
    };

    beforeAll(async () => {
        await prisma.trustCenter.create({ data: { tenantId: TENANT, slug: TAG, displayName: TAG } });
    });
    afterAll(async () => {
        await prisma.trustCenter.deleteMany({ where: { tenantId: TENANT } });
        await prisma.accessReview.deleteMany({ where: { tenantId: TENANT } });
    });

    it('is one its publisher may download', async () => {
        expect(await outcome(publish(member('ADMIN')))).toBe('served');
        expect(await outcome(publish(member('ADMIN', { download: false })))).toBe(403);
        expect(await outcome(publish(member('ADMIN', { view: false })))).toBe(403);
    });

    it('is no agent recertification evidence its publisher may not read', async () => {
        const reviewer = `${TAG}-reviewer@example.test`;
        const { id: reviewerUserId } = await prisma.user.create({ data: { email: reviewer, emailHash: hashForLookup(reviewer) } });
        expect(await outcome(publish(withoutRegister()))).toBe('served');
        await prisma.accessReview.create({
            data: {
                tenantId: TENANT, name: 'Agent recertification', scope: 'AGENT', preparerAgentId: 'ag-prep',
                reviewerUserId, createdByUserId: reviewerUserId, evidenceFileRecordId: id.file,
            },
        });
        expect(await outcome(publish(withoutRegister()))).toBe(403);
        expect(await outcome(publish(member('ADMIN')))).toBe('served');
        await prisma.accessReview.deleteMany({ where: { tenantId: TENANT } });
        await prisma.user.delete({ where: { id: reviewerUserId } });
    });
});

describeFn('a role that may view evidence and not download it', () => {
    const viewer = () => member('ADMIN', { download: false });

    it('reads the register', async () => {
        expect(await outcome(listEvidence(viewer()))).toBe('served');
        expect(await outcome(getEvidence(viewer(), id.evidence))).toBe('served');
        expect(await outcome(getEvidenceFileVersions(viewer(), id.evidence))).toBe('served');
    });

    it.each(['download', 'preview'] as const)('takes no bytes: %s', async (purpose) => {
        expect(await outcome(downloadEvidenceFile(viewer(), id.file, { purpose }))).toBe(403);
    });
});

describeFn('the built-in roles', () => {
    const ADMIN_ONLY = ['the register with deleted records', 'its storage figures'];

    it.each(['EDITOR', 'READER', 'AUDITOR'] as const)('%s reads evidence everywhere its tier did', async (role) => {
        for (const [name, read] of Object.entries(EVIDENCE_READS)) {
            expect([name, await outcome(read(member(role)))]).toEqual([name, ADMIN_ONLY.includes(name) ? 403 : 'served']);
        }
        for (const read of Object.values(RECORDS_NAMING_EVIDENCE)) {
            expect(JSON.stringify(await read(member(role))).includes(TITLE)).toBe(true);
        }
        expect(await outcome(downloadEvidenceFile(member(role), id.file))).toBe('served');
    });
});

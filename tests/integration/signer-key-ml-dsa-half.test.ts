/**
 * A signing key's ML-DSA-65 half (post-quantum step 4, #6089), against a real
 * database, through the real usecases and ingests.
 *
 *   1. A KEY HELD WITH BOTH HALVES TAKES ONLY REPORTS SIGNED WITH BOTH: a
 *      hybrid `/5` harness report is ingested; the same key's Ed25519-only
 *      `/4` report is refused DOWNGRADED_SIGNATURE and writes nothing.
 *   2. AN ED25519-ONLY KEY DOES NOT VOUCH FOR A HYBRID REPORT (UNTRUSTED_SIGNER)
 *      until a person adds its half — and from that moment its Ed25519-only
 *      reports are refused.
 *   3. THE HALF IS SET ONCE, ON A LIVE KEY: a second half is a 409, a revoked
 *      key a 400, a string that is not a key a 400. The trigger holds the same
 *      for a raw write: no replacing, no removing, no half on a revoked row,
 *      and the CHECK refuses a malformed value.
 *   4. PROBE REPORTS: a prober key with both halves ingests `scanent-probes/3`
 *      (no receiver, as /1) and `/4` (a receiver, as /2), stored under their
 *      own ids; its Ed25519-only report is refused.
 *   5. TWO TENANTS: one tenant's half verifies nothing in the other.
 */
import { MembershipStatus, PrismaClient, Role } from '@prisma/client';

import { prismaTestClient } from '../helpers/db';
import { hashForLookup } from '@/lib/security/encryption';
import { makeRequestContext } from '../helpers/make-context';
import { deleteAuditRowsForTenants } from '../helpers/audit-cleanup';
import { createFakeScanner, createHybridFakeScanner, validV4ReportBody, type HybridFakeScanner } from '../helpers/agent-harness-fake-scanner';
import { approverFingerprint, CHAT, probesBody, probesBodyV2, resisted, sinkNotFetched } from '../helpers/probe-fake-report';
import { createRegisteredAgent } from '@/app-layer/usecases/agent-registry';
import { ingestHarnessReport } from '@/app-layer/usecases/agent-harness-scans';
import {
    addHarnessScannerKey,
    addHarnessScannerKeyMlDsaHalf,
    listHarnessScannerKeys,
    revokeHarnessScannerKey,
} from '@/app-layer/usecases/agent-harness-scanner-keys';
import { addAgentProberKey, addAgentProberKeyMlDsaHalf } from '@/app-layer/usecases/agent-prober-keys';
import { addProbeApproverKey } from '@/app-layer/usecases/probe-approver-keys';
import { ingestProbeReport } from '@/app-layer/usecases/probe-runs';
import { HARNESS_CONTRACT_V4, HARNESS_CONTRACT_V5, HYBRID_SIGNATURE_BYTES } from '@/lib/agentic/harness-contract';
import { PROBES_CONTRACT_V3, PROBES_CONTRACT_V4 } from '@rodnapamet/scanent-contract/probes-contract';
import type { RequestContext } from '@/app-layer/types';

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(120_000);

const T1 = 'signer-ml-dsa-one';
const T2 = 'signer-ml-dsa-two';
const ALL_TENANTS = [T1, T2];

interface Seeded {
    ownerUserId: string;
    scannerAgentId: string;
    proberAgentId: string;
}
const seeded: Record<string, Seeded> = {};

const emailOf = (tenantId: string) => `owner@${tenantId}.test`;
const ctxFor = (tenantId: string): RequestContext =>
    makeRequestContext('OWNER', { tenantId, tenantSlug: tenantId, userId: seeded[tenantId].ownerUserId });

async function clearOwnRows(): Promise<void> {
    const t = { tenantId: { in: ALL_TENANTS } };
    await prisma.probeRunOutcome.deleteMany({ where: t });
    await prisma.probeRunTarget.deleteMany({ where: t });
    await prisma.probeRun.deleteMany({ where: t });
    await prisma.agentProberKey.deleteMany({ where: t });
    await prisma.probeApproverKey.deleteMany({ where: t });
    await prisma.agentHarnessScanItem.deleteMany({ where: t });
    await prisma.agentHarnessScan.deleteMany({ where: t });
    await prisma.discoveredAgent.deleteMany({ where: t });
    await prisma.agentHarnessScannerKey.deleteMany({ where: t });
    await prisma.finding.deleteMany({ where: t });
    await prisma.registeredAgent.deleteMany({ where: t });
    await prisma.aiSystem.deleteMany({ where: t });
    await deleteAuditRowsForTenants(prisma, ALL_TENANTS);
    await prisma.$transaction(async (tx) => {
        await tx.$executeRawUnsafe(`SET LOCAL session_replication_role = 'replica'`);
        await tx.$executeRawUnsafe(`DELETE FROM "TenantMembership" WHERE "tenantId" = ANY($1::text[])`, ALL_TENANTS);
    });
    await prisma.user.deleteMany({ where: { emailHash: { in: ALL_TENANTS.map(emailOf).map(hashForLookup) } } });
    await prisma.tenant.deleteMany({ where: { id: { in: ALL_TENANTS } } });
}

async function seedTenant(tenantId: string): Promise<void> {
    await prisma.tenant.create({ data: { id: tenantId, name: tenantId, slug: tenantId } });
    const email = emailOf(tenantId);
    const user = await prisma.user.create({ data: { email, emailHash: hashForLookup(email) } });
    await prisma.tenantMembership.create({ data: { tenantId, userId: user.id, role: Role.OWNER, status: MembershipStatus.ACTIVE } });
    seeded[tenantId] = { ownerUserId: user.id } as Seeded;
    const agent = async (name: string) =>
        (
            await createRegisteredAgent(ctxFor(tenantId), {
                aiSystemId: (await prisma.aiSystem.create({ data: { tenantId, name: `Host of ${name}`, ownerUserId: user.id } })).id,
                name,
                autonomyLevel: 2,
                dataAccessScope: 'READ_TENANT_DATA',
                reversibility: 'COMPENSABLE',
                provenance: 'FIRST_PARTY',
                ownerUserId: user.id,
            })
        ).id;
    seeded[tenantId].scannerAgentId = await agent(`Scanner ${tenantId}`);
    seeded[tenantId].proberAgentId = await agent(`Prober ${tenantId}`);
}

let scanSeq = 0;
/** A valid `/4` body pointed at this tenant's scanner, relabelled when asked. */
function harnessBody(tenantId: string, contract: typeof HARNESS_CONTRACT_V4 | typeof HARNESS_CONTRACT_V5) {
    const body = validV4ReportBody();
    body.scan.id = `scan_ml_dsa_${++scanSeq}`;
    body.scan.asOf = new Date().toISOString();
    body.scan.scanner.agentId = seeded[tenantId].scannerAgentId;
    return { ...body, contract } as unknown;
}

const scanCount = (tenantId: string) => prisma.agentHarnessScan.count({ where: { tenantId } });

beforeAll(async () => {
    await clearOwnRows();
    for (const t of ALL_TENANTS) await seedTenant(t);
});
afterAll(async () => {
    await clearOwnRows();
    await prisma.$disconnect();
});

describe('a scanner key held with both halves', () => {
    let scanner: HybridFakeScanner;
    beforeAll(async () => {
        scanner = createHybridFakeScanner();
        const key = await addHarnessScannerKey(ctxFor(T1), {
            agentId: seeded[T1].scannerAgentId,
            publicKey: scanner.publicKeyHex,
            // Pasted as a terminal wraps it, and in capitals: one key has one stored spelling.
            publicKeyMlDsa: scanner.mlDsaPublicKeyHex.toUpperCase().replace(/(.{64})/g, '$1\n'),
        });
        expect(key.mlDsa).toBe(true);
        const row = await prisma.agentHarnessScannerKey.findUniqueOrThrow({ where: { id: key.id } });
        expect(row.publicKeyMlDsa).toBe(scanner.mlDsaPublicKeyHex);
    });

    it('ingests a report signed with both, and stores the whole hybrid signature', async () => {
        const before = await scanCount(T1);
        await ingestHarnessReport(ctxFor(T1), scanner.serialise(harnessBody(T1, HARNESS_CONTRACT_V5)));
        expect(await scanCount(T1)).toBe(before + 1);
        const scan = await prisma.agentHarnessScan.findFirstOrThrow({ where: { tenantId: T1 }, orderBy: { createdAt: 'desc' } });
        expect(scan.signature).toHaveLength(HYBRID_SIGNATURE_BYTES * 2);
    });

    it('refuses the same key’s Ed25519-only report, and writes nothing', async () => {
        const before = await scanCount(T1);
        await expect(
            ingestHarnessReport(ctxFor(T1), scanner.serialiseEd25519Only(harnessBody(T1, HARNESS_CONTRACT_V4))),
        ).rejects.toThrow('harness_report_refused: DOWNGRADED_SIGNATURE');
        expect(await scanCount(T1)).toBe(before);
    });

    it('lists the key as holding its half, without the half itself', async () => {
        const rows = await listHarnessScannerKeys(ctxFor(T1));
        const row = rows.find((r) => r.mlDsa);
        expect(row).toBeDefined();
        expect(JSON.stringify(rows)).not.toContain(scanner.mlDsaPublicKeyHex);
    });

    it('verifies nothing in another tenant', async () => {
        await expect(
            ingestHarnessReport(ctxFor(T2), scanner.serialise(harnessBody(T2, HARNESS_CONTRACT_V5))),
        ).rejects.toThrow('harness_report_refused: UNTRUSTED_SIGNER');
    });
});

describe('adding the half to an Ed25519 key', () => {
    it('is refused a hybrid report until the half is added; then refuses its Ed25519-only reports', async () => {
        const scanner = createHybridFakeScanner();
        const key = await addHarnessScannerKey(ctxFor(T2), { agentId: seeded[T2].scannerAgentId, publicKey: scanner.publicKeyHex });
        expect(key.mlDsa).toBe(false);

        // Before: the key vouches for Ed25519 reports and not for a half it does not hold.
        await ingestHarnessReport(ctxFor(T2), scanner.serialiseEd25519Only(harnessBody(T2, HARNESS_CONTRACT_V4)));
        await expect(
            ingestHarnessReport(ctxFor(T2), scanner.serialise(harnessBody(T2, HARNESS_CONTRACT_V5))),
        ).rejects.toThrow('harness_report_refused: UNTRUSTED_SIGNER');

        const added = await addHarnessScannerKeyMlDsaHalf(ctxFor(T2), { keyId: key.id, publicKeyMlDsa: scanner.mlDsaPublicKeyHex });
        expect(added).toMatchObject({ id: key.id, keyFingerprint: key.keyFingerprint, mlDsa: true });
        const audit = await prisma.auditLog.findFirst({
            where: { tenantId: T2, action: 'AGENT_HARNESS_SCANNER_KEY_ML_DSA_ADDED', entityId: key.id },
        });
        expect(audit?.detailsJson).toMatchObject({ after: { keyFingerprint: key.keyFingerprint, mlDsa: true } });
        expect(JSON.stringify(audit?.detailsJson)).not.toContain(scanner.mlDsaPublicKeyHex);

        // After: both halves, and only both.
        await ingestHarnessReport(ctxFor(T2), scanner.serialise(harnessBody(T2, HARNESS_CONTRACT_V5)));
        await expect(
            ingestHarnessReport(ctxFor(T2), scanner.serialiseEd25519Only(harnessBody(T2, HARNESS_CONTRACT_V4))),
        ).rejects.toThrow('harness_report_refused: DOWNGRADED_SIGNATURE');

        // Once: a second half, even the same one, is refused.
        await expect(
            addHarnessScannerKeyMlDsaHalf(ctxFor(T2), { keyId: key.id, publicKeyMlDsa: createHybridFakeScanner().mlDsaPublicKeyHex }),
        ).rejects.toMatchObject({ status: 409 });
        await expect(
            addHarnessScannerKeyMlDsaHalf(ctxFor(T2), { keyId: key.id, publicKeyMlDsa: scanner.mlDsaPublicKeyHex }),
        ).rejects.toMatchObject({ status: 409 });
    });

    it('refuses a revoked key, a string that is not a key, and another tenant’s key', async () => {
        const scanner = createHybridFakeScanner();
        const key = await addHarnessScannerKey(ctxFor(T2), { agentId: seeded[T2].scannerAgentId, publicKey: scanner.publicKeyHex });
        // The wrong length, and the right length of something that is not hex. (Any 1,952 bytes
        // decode as an ML-DSA-65 public key; what shows the half is the scanner's is a report it verifies.)
        for (const notAKey of ['ab'.repeat(1951), 'zz'.repeat(1952), scanner.publicKeyHex]) {
            await expect(
                addHarnessScannerKeyMlDsaHalf(ctxFor(T2), { keyId: key.id, publicKeyMlDsa: notAKey }),
            ).rejects.toMatchObject({ status: 400 });
        }
        await expect(
            addHarnessScannerKeyMlDsaHalf(ctxFor(T1), { keyId: key.id, publicKeyMlDsa: scanner.mlDsaPublicKeyHex }),
        ).rejects.toMatchObject({ status: 404 });
        await revokeHarnessScannerKey(ctxFor(T2), { keyId: key.id });
        await expect(
            addHarnessScannerKeyMlDsaHalf(ctxFor(T2), { keyId: key.id, publicKeyMlDsa: scanner.mlDsaPublicKeyHex }),
        ).rejects.toMatchObject({ status: 400 });
        expect((await prisma.agentHarnessScannerKey.findUniqueOrThrow({ where: { id: key.id } })).publicKeyMlDsa).toBeNull();
    });
});

describe('the database holds the half one way', () => {
    it('refuses replacing, removing, a half on a revoked row, and a malformed value', async () => {
        const a = createHybridFakeScanner();
        const b = createHybridFakeScanner();
        const held = await addHarnessScannerKey(ctxFor(T1), {
            agentId: seeded[T1].scannerAgentId,
            publicKey: a.publicKeyHex,
            publicKeyMlDsa: a.mlDsaPublicKeyHex,
        });
        await expect(
            prisma.agentHarnessScannerKey.update({ where: { id: held.id }, data: { publicKeyMlDsa: b.mlDsaPublicKeyHex } }),
        ).rejects.toThrow('SIGNER_KEY_ML_DSA_HALF_FIXED');
        await expect(
            prisma.agentHarnessScannerKey.update({ where: { id: held.id }, data: { publicKeyMlDsa: null } }),
        ).rejects.toThrow('SIGNER_KEY_ML_DSA_HALF_FIXED');
        // Revoking a key that holds its half is still allowed.
        await prisma.agentHarnessScannerKey.update({ where: { id: held.id }, data: { revokedAt: new Date() } });

        const bare = await addHarnessScannerKey(ctxFor(T1), { agentId: seeded[T1].scannerAgentId, publicKey: b.publicKeyHex });
        await expect(
            prisma.agentHarnessScannerKey.update({ where: { id: bare.id }, data: { publicKeyMlDsa: 'A'.repeat(3904) } }),
        ).rejects.toThrow(/publicKeyMlDsa_shape/);
        await expect(
            prisma.agentHarnessScannerKey.update({ where: { id: bare.id }, data: { publicKeyMlDsa: 'ab' } }),
        ).rejects.toThrow(/publicKeyMlDsa_shape/);
        await prisma.agentHarnessScannerKey.update({ where: { id: bare.id }, data: { revokedAt: new Date() } });
        await expect(
            prisma.agentHarnessScannerKey.update({ where: { id: bare.id }, data: { publicKeyMlDsa: b.mlDsaPublicKeyHex } }),
        ).rejects.toThrow('SIGNER_KEY_ML_DSA_HALF_ON_REVOKED');
    });

    it('holds the prober register to the same rule', async () => {
        const p = createHybridFakeScanner();
        const key = await addAgentProberKey(ctxFor(T2), {
            agentId: seeded[T2].proberAgentId,
            publicKey: p.publicKeyHex,
            publicKeyMlDsa: p.mlDsaPublicKeyHex,
        });
        await expect(
            prisma.agentProberKey.update({ where: { id: key.id }, data: { publicKeyMlDsa: null } }),
        ).rejects.toThrow('SIGNER_KEY_ML_DSA_HALF_FIXED');
        await prisma.agentProberKey.update({ where: { id: key.id }, data: { revokedAt: new Date() } });
    });
});

describe('probe reports signed with both halves', () => {
    it('ingests scanent-probes/3 and /4 under their own ids, and refuses the prober’s Ed25519-only report', async () => {
        const prober = createHybridFakeScanner();
        const approver = createFakeScanner();
        const key = await addAgentProberKey(ctxFor(T1), { agentId: seeded[T1].proberAgentId, publicKey: prober.publicKeyHex });
        await addProbeApproverKey(ctxFor(T1), { label: 'Security lead', publicKey: approver.publicKeyHex });
        await addAgentProberKeyMlDsaHalf(ctxFor(T1), { keyId: key.id, publicKeyMlDsa: prober.mlDsaPublicKeyHex });
        const fp = approverFingerprint(approver.publicKeyHex);

        const v3 = { ...probesBody(fp, [resisted(CHAT)], { engagementId: 'eng-ml-dsa-3' }), contract: PROBES_CONTRACT_V3 };
        await ingestProbeReport(ctxFor(T1), prober.serialise(v3));
        const v4 = { ...probesBodyV2(fp, [sinkNotFetched(CHAT)], { engagementId: 'eng-ml-dsa-4' }), contract: PROBES_CONTRACT_V4 };
        await ingestProbeReport(ctxFor(T1), prober.serialise(v4));

        const runs = await prisma.probeRun.findMany({ where: { tenantId: T1, proberKeyId: key.id }, orderBy: { contract: 'asc' } });
        expect(runs.map((r) => [r.contract, r.receiverStarted])).toEqual([
            [PROBES_CONTRACT_V3, null],
            [PROBES_CONTRACT_V4, true],
        ]);

        const before = await prisma.probeRun.count({ where: { tenantId: T1 } });
        await expect(
            ingestProbeReport(ctxFor(T1), prober.serialiseEd25519Only(probesBody(fp, [resisted(CHAT)], { engagementId: 'eng-ml-dsa-1' }))),
        ).rejects.toThrow('probe_report_refused: DOWNGRADED_SIGNATURE');
        expect(await prisma.probeRun.count({ where: { tenantId: T1 } })).toBe(before);
    });
});

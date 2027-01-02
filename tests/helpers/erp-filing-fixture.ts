/**
 * Corporate tax and SAF-T filings for the P19 suites: an approved decision
 * that a filing is owed, and the commands that take a packet to approval.
 * No live service, no signing credential and no real taxpayer.
 */
import type { PrismaClient } from '@prisma/client';
import { randomUUID } from 'crypto';
import type { LedgerWorld } from './erp-ledger-fixture';
import type { taxWorld } from './erp-tax-fixture';
import { yearEndTables } from './erp-year-end';
import {
    approveErpFilingPacket, continueErpFilingPacket, getErpFilingRules, prepareErpFilingPacket, reviewErpFilingRules, submitErpFilingPacket,
} from '@/app-layer/usecases/erp/filing/packets';
import type { ErpPacketService } from '@/lib/erp/filing/contract';

const SHA = 'a'.repeat(64);

export function filingWorld(prisma: PrismaClient, w: LedgerWorld, t: ReturnType<typeof taxWorld>) {
    /** An approved decision written the way the product writes it: proposed by one person, decided by another. */
    async function approveScope(bookId: string, service: ErpPacketService, scopeDecision: 'IN_SCOPE' | 'OUT_OF_SCOPE' = 'IN_SCOPE', from = '2020-01-01') {
        const last = await prisma.erpFilingScope.findFirst({ where: { tenantId: w.T1, bookId, filingService: service }, orderBy: { revision: 'desc' } });
        const people = { by: (await t.as('clerk')).userId as string, decided: (await t.as('controller')).userId as string };
        const row = await prisma.erpFilingScope.create({
            data: {
                tenantId: w.T1, bookId, filingService: service, revision: (last?.revision ?? 0) + 1, scopeDecision, effectiveFrom: new Date(from), basisCode: 'TEST_BASIS',
                scopeFactsJson: {}, proofRef: 'Memo 1', proofSha256: SHA, rulesetVersion: 'test/1', rulesetHash: SHA, scopeStatus: 'PROPOSED', statedByUserId: people.by,
                commandId: randomUUID(), commandHash: SHA,
            },
        });
        return prisma.erpFilingScope.update({ where: { id: row.id }, data: { scopeStatus: 'APPROVED', decidedByUserId: people.decided, decidedAt: new Date(), version: 2 } });
    }

    async function approveRules(bookId: string, service: ErpPacketService, periodLabel: string) {
        const controller = await t.as('controller');
        const rules = await getErpFilingRules(controller, { bookId, service, periodLabel });
        return reviewErpFilingRules(controller, { bookId, service, periodLabel, rulesetHash: rules.hash, reviewOutcome: 'APPROVED', opinionRef: 'Synthetic opinion 1' });
    }

    /** A draft: prepared by the clerk and written to its last step. */
    async function draft(bookId: string, service: ErpPacketService, periodLabel: string, correctsPacketId?: string) {
        const clerk = await t.as('clerk');
        let p: Awaited<ReturnType<typeof continueErpFilingPacket>> = await prepareErpFilingPacket(clerk, { bookId, service, periodLabel, correctsPacketId, commandId: t.cmd() });
        for (let i = 0; p.packetStatus === 'BUILDING' && i < 500; i += 1) p = await continueErpFilingPacket(clerk, p.id, { expectedVersion: p.version });
        return p;
    }

    async function approved(bookId: string, service: ErpPacketService, periodLabel: string, correctsPacketId?: string) {
        const d = await draft(bookId, service, periodLabel, correctsPacketId);
        const s = await submitErpFilingPacket(await t.as('clerk'), d.id, { expectedVersion: d.version });
        return approveErpFilingPacket(await t.as('controller'), s.id, { expectedVersion: s.version, contentHash: s.contentHash as string, acceptedWarnings: s.warningCodes });
    }

    /** What the filings themselves write, children first. */
    function ownTables() {
        type Q = { where: { tenantId: { in: string[] } } };
        return [
            ...yearEndTables(prisma),
            (q: Q) => prisma.erpFilingAttemptEvent.deleteMany(q),
            (q: Q) => prisma.erpFilingAttempt.deleteMany(q),
            (q: Q) => prisma.erpFilingPacketPart.deleteMany(q),
            (q: Q) => prisma.erpFilingPacket.deleteMany(q),
            (q: Q) => prisma.erpCitEntry.deleteMany(q),
            (q: Q) => prisma.erpCitYear.deleteMany(q),
            (q: Q) => prisma.erpSaftMapping.deleteMany(q),
            (q: Q) => prisma.erpSaftParty.deleteMany(q),
            (q: Q) => prisma.erpSaftProfile.deleteMany(q),
            (q: Q) => prisma.erpFilingApproverSetting.deleteMany(q),
            (q: Q) => prisma.erpFilingScope.deleteMany(q),
        ];
    }
    /** Everything these suites write, children first, for `tearDown`. */
    const tables = () => [...ownTables(), ...t.tables()];

    return { approveScope, approveRules, draft, approved, ownTables, tables };
}

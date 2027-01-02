/**
 * A stand-in for what a filing is built from, for suites about who may act and
 * when: the figures are one small file, so a packet reaches approval without a
 * closed year behind it. The files themselves have their own suites. Nothing
 * here reaches a portal, and the authority, the numbers and the companies are
 * made up.
 */
import type { PrismaClient } from '@prisma/client';
import type { LedgerWorld } from './erp-ledger-fixture';
import type { taxWorld } from './erp-tax-fixture';
import type { filingWorld } from './erp-filing-fixture';
import { activateNapAuthority, requestNapAuthority } from '@/app-layer/usecases/erp/filings';
import type { FilingPacketService } from '@/app-layer/usecases/erp/filing/packet-service';
import type { ErpPacketService } from '@/lib/erp/filing/contract';
import type { ErpFilingServiceCode } from '@/lib/erp/nap-authority';

/** What the stand-ins answer. A suite changes it and puts it back. `steps` is how many pieces a packet is written in. */
export const stand = { dispatch: true, source: 'b'.repeat(64), steps: 1 };

export const packetServiceOf = (service: ErpPacketService): FilingPacketService => ({
    service,
    rulesOf: () => ({ version: 'stand-in/1', hash: 'c'.repeat(64) }),
    readSourceHash: async () => stand.source,
    buildStep: async (_db, _ctx, _book, { periodLabel }, state) => {
        const partNo = ((state as { written?: number } | null)?.written ?? 0) + 1;
        const parts = [{ partKind: service === 'SAF_T' ? 'SAFT_XML' as const : 'CIT_SCHEDULE' as const, partNo, bytes: Buffer.from(`${periodLabel}/${partNo}`), recordCount: 1 }];
        if (partNo < stand.steps) return { done: false, state: { written: partNo }, parts };
        return { done: true, parts, content: { periodLabel }, findings: [], contributorUserIds: [] };
    },
    correctionBasis: () => 'STATUTORY_CORRECTION',
    handoffRefusal: () => null,
    fileOf: (book, periodLabel) => ({ fileName: `${book.taxpayerId}_${periodLabel}.xml`, contentType: 'application/xml' }),
});

/** The real brake, except that a suite may hand off. */
export const brake = (actual: object) => Object.defineProperty({ ...actual }, 'ERP_FILING_DISPATCH_ACTIVE', { enumerable: true, get: () => stand.dispatch });

export const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);

export function filingDesk(prisma: PrismaClient, w: LedgerWorld, t: ReturnType<typeof taxWorld>, f: ReturnType<typeof filingWorld>, prefix: string) {
    let n = 0;
    /** A live authority: asked for by the owner, activated by the controller. */
    async function authorityFor(taxpayerId: string, services: ErpFilingServiceCode[]) {
        const { authority, activationCode } = await requestNapAuthority(await t.as('owner'), {
            taxpayerId, representativeRef: 'REP-1', services, credentialKind: 'KEP', secretRef: 'vault://synthetic/nap', delegationEvidenceRef: 'DEL-1', validFrom: day(-1), validTo: day(30),
        } as Parameters<typeof requestNapAuthority>[1]);
        return (await activateNapAuthority(await t.as('controller'), authority.id, { activationCode, expectedVersion: 1 })).id;
    }
    const newBook = () => t.openTaxBook(`${prefix}${++n}`, `2000${String(prefix.charCodeAt(1)).padStart(2, '0')}${String(100 + n)}`, ['2026-01'], { reviewed: false });

    /** A book whose filing is owed and whose rules an accountant approved. */
    async function open(service: ErpPacketService = 'SAF_T', periodLabel = service === 'SAF_T' ? '2026-01' : '2025') {
        const book = await newBook();
        await f.approveScope(book.bookId, service);
        await f.approveRules(book.bookId, service, periodLabel);
        return { ...book, service, periodLabel };
    }
    /** The same, with an approved packet and somebody authorised to file it. */
    async function ready(service: ErpPacketService = 'SAF_T') {
        const book = await open(service);
        const packet = await f.approved(book.bookId, service, book.periodLabel);
        return { ...book, packetId: packet.id, packet, authorityId: await authorityFor(book.taxpayerId, [service]) };
    }
    const filingOf = (bookId: string) => prisma.erpFilingObligation.findFirstOrThrow({ where: { tenantId: w.T1, bookId } });
    return { authorityFor, newBook, open, ready, filingOf };
}

/**
 * THE SHADOW RUN of the invoice evidence chain (roadmap F6.2): a synthetic
 * workspace of seeded random finance entries and accepted quotes, the chain
 * read over it, and its answer compared, row by row, with the oracle that
 * works each record out from its own page
 * (`tests/helpers/crm-evidence-chain-oracle.ts`).
 *
 * Every record is made through the product's own usecases; only its age is then
 * moved, drawn as often from the edges of the 7 and 14 day limits (exactly on
 * them, a millisecond either side) as from the days between. Fictional data.
 *
 * It prints what a release decision needs: the states drawn, the gaps found,
 * the statements sent, the time taken, what a lowered limit cuts, and every
 * mismatch. The panel of roadmap F2 has the same run over sixty seeded tenants
 * (`evidence-gap-random-tenants.test.ts`).
 *
 * SIZE: 40 records by default, so it fits the test shards.
 * `CRM_SHADOW_RECORDS=240 npx jest tests/integration/crm-evidence-chain-shadow.test.ts`
 * is the run recorded in docs/reasoning/ROADMAP.md; `CRM_SHADOW_SEED` draws another.
 */
jest.mock('@/lib/crm/accounting/resolve', () => jest.requireActual('../helpers/crm-finance-workspace').fixtureAccounting());

import type { PrismaClient } from '@prisma/client';

import { prismaTestClient } from '../helpers/db';
import { expectedEntryGaps, expectedOfferGaps } from '../helpers/crm-evidence-chain-oracle';
import { ageEvidenceRecord, EVIDENCE_RECORD_KINDS, makeEvidenceRecord, type EvidenceRecordKind } from '../helpers/crm-evidence-chain-records';
import { openCrmFinanceWorkspace, type CrmFinanceWorkspace } from '../helpers/crm-finance-workspace';
import { countStatements } from '../helpers/count-statements';
import { getCrmInvoiceEvidenceChain, type CrmEvidenceChainView } from '@/app-layer/usecases/crm/invoice-evidence-chain';

const prisma: PrismaClient = prismaTestClient();
const RECORDS = Number(process.env.CRM_SHADOW_RECORDS ?? 40);
const SEED = Number(process.env.CRM_SHADOW_SEED ?? 2612);
jest.setTimeout(120_000 + RECORDS * 5_000);

const DAY = 86_400_000;
/** The instant the workspace is judged at: tomorrow, so nothing made now is in its future. */
const NOW = new Date(Date.now() + DAY);

/** mulberry32: small, seeded and the same everywhere. */
function generator(seed: number) {
    let a = seed >>> 0;
    const next = () => {
        a = (a + 0x6d2b79f5) >>> 0;
        let t = a;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    const int = (min: number, max: number) => min + Math.floor(next() * (max - min + 1));
    return { int, chance: (p: number) => next() < p, pick: <T>(items: readonly T[]): T => items[int(0, items.length - 1)] };
}

let w: CrmFinanceWorkspace;
beforeAll(async () => {
    w = await openCrmFinanceWorkspace(prisma, 'shadow');
});
afterAll(async () => {
    await w.cleanup();
    await prisma.$disconnect();
});

type Assessed = Extract<CrmEvidenceChainView, { status: 'COMPLETE' | 'PARTIAL' }>;
function assessed(v: CrmEvidenceChainView): Assessed {
    if (v.status !== 'COMPLETE' && v.status !== 'PARTIAL') throw new Error(`the chain answered ${v.status}`);
    return v;
}
const entryKey = (g: { intentId: string | null; code: string; since: string }) => `${g.code}|${g.intentId}|${g.since}`;

async function measured(read: () => Promise<CrmEvidenceChainView>) {
    const statements = countStatements();
    const started = performance.now();
    try {
        return { view: assessed(await read()), statements: statements.count(), ms: Math.round(performance.now() - started) };
    } finally {
        statements.stop();
    }
}

it('answers as the oracle does over a seeded workspace, with the same statements at half its size', async () => {
    const random = generator(SEED);
    const drawn: Partial<Record<EvidenceRecordKind, number>> = {};
    const finance = await w.financeCtx();
    let half: Awaited<ReturnType<typeof measured>> | null = null;
    for (let i = 0; i < RECORDS; i++) {
        // Each kind once, then at random: no kind is left out of a small run.
        const kind = i < EVIDENCE_RECORD_KINDS.length ? EVIDENCE_RECORD_KINDS[i] : random.pick(EVIDENCE_RECORD_KINDS);
        drawn[kind] = (drawn[kind] ?? 0) + 1;
        const record = await makeEvidenceRecord(prisma, w, kind);
        const days = random.chance(0.5) ? random.pick([7, 14]) : random.int(0, 60);
        await ageEvidenceRecord(prisma, record, new Date(NOW.getTime() - days * DAY + random.int(-1, 1)));
        if (i + 1 === Math.max(EVIDENCE_RECORD_KINDS.length, Math.floor(RECORDS / 2))) half = await measured(() => getCrmInvoiceEvidenceChain(finance, { now: NOW }));
    }

    const whole = await measured(() => getCrmInvoiceEvidenceChain(finance, { now: NOW }));
    const entries = await expectedEntryGaps(prisma, finance, NOW);
    const offers = await expectedOfferGaps(prisma, finance, NOW);
    /** Everything the chain says that the oracle does not, and the other way round. */
    const mismatches = (view: Assessed, left: (code: string) => boolean = () => false) => {
        const got = view.gaps.filter((g) => !left(g.code)).map((g) => (g.code === 'ACCEPTED_NOT_OFFERED' ? `offer|${g.quoteId}|${g.next}` : entryKey(g)));
        const want = [
            ...entries.gaps.filter((g) => !left(g.code)).map(entryKey),
            ...(left('ACCEPTED_NOT_OFFERED') ? [] : Object.entries(offers.out).map(([id, next]) => `offer|${id}|${next}`)),
        ];
        return [...got.filter((k) => !want.includes(k)).map((k) => `only the chain: ${k}`), ...want.filter((k) => !got.includes(k)).map((k) => `only the oracle: ${k}`)];
    };
    const wrong = mismatches(whole.view);

    // The two reads whose limit still lists the rest, each cut to one: what is left is right, and the cut is named.
    const cut = await measured(() => getCrmInvoiceEvidenceChain(finance, { now: NOW, caps: { reconcile: 1, offers: 1 } }));
    const wrongWhenCut = mismatches(cut.view, (code) => code === 'REVISION_NOT_RECONCILED' || code === 'ACCEPTED_NOT_OFFERED');

    const byCode = whole.view.gaps.reduce<Record<string, number>>((t, g) => ({ ...t, [g.code]: (t[g.code] ?? 0) + 1 }), {});
     
    console.log([
        `[crm-evidence-shadow] seed ${SEED}, ${RECORDS} records: ${JSON.stringify(drawn)}`,
        `[crm-evidence-shadow] ${whole.view.status}: ${whole.view.assessed} entries and ${whole.view.openOffers} open quotes judged, ${whole.view.gaps.length} gaps ${JSON.stringify(byCode)}`,
        `[crm-evidence-shadow] ${whole.statements} statements (${half!.statements} at half the size), ${whole.ms} ms`,
        `[crm-evidence-shadow] both limits lowered to one: ${cut.view.status}, ${cut.view.gaps.length} gaps still listed`,
        `[crm-evidence-shadow] mismatches: ${wrong.length} whole, ${wrongWhenCut.length} cut`,
    ].join('\n'));

    expect(wrong).toEqual([]);
    expect(wrongWhenCut).toEqual([]);
    expect(whole.view).toMatchObject({ status: 'COMPLETE', assessed: entries.assessed, openOffers: offers.open });
    expect(cut.view).toMatchObject({ status: 'PARTIAL', reconcileCut: { cap: 1 }, offersCut: { cap: 1 } });
    expect(whole.statements).toBe(half!.statements);
    // The run says something: every code was drawn at least once.
    expect(Object.keys(byCode).length).toBeGreaterThanOrEqual(6);
});

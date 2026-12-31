/* eslint-disable @typescript-eslint/no-explicit-any -- test mocks + fake DB. */
/**
 * Unit tests for `src/app-layer/usecases/audit-readiness/sharing.ts` —
 * the share-link access-control surface (the auditor-account list was
 * retired in #6045).
 *
 * Wave-3 branch coverage. Compliance-critical: a bug here either
 *   - lets a stale token through after the pack was revoked, OR
 *   - lets a DRAFT pack leak before the freeze step ran.
 *
 * Branch matrix covered:
 *   - generateShareLink:  pack-not-found / pack-DRAFT / happy-path
 *   - revokeShare:        share-not-found / already-revoked / happy-path
 *   - getPackByShareToken: invalid token / expired / happy-path
 *   - hashToken / generateShareToken: deterministic / non-deterministic
 */

const policyCalls: string[] = [];
const auditCalls: any[] = [];

const appendCalls: any[] = [];

jest.mock('@/app-layer/usecases/active-maker', () => jest.requireActual('../../helpers/leaver-access-double').anActiveMaker());
jest.mock('@/app-layer/policies/audit-readiness.policies', () => ({
    assertCanSharePack: jest.fn(() => policyCalls.push('share')),
    assertCanViewPack: jest.fn(() => policyCalls.push('view')),
}));

jest.mock('@/app-layer/events/audit', () => ({
    logEvent: jest.fn(async (_db: any, _ctx: any, evt: any) => {
        auditCalls.push(evt);
    }),
}));

jest.mock('@/lib/security/encryption', () => ({
    hashForLookup: jest.fn((s: string) => `hash(${s})`),
}));

jest.mock('@/lib/security/sanitize', () => ({
    // Strip tags so the "sanitised on write" assertion is real. Applied
    // repeatedly until stable: a single pass over nested markup (`<scr<x>ipt>`)
    // can re-form the very sequence it just removed.
    sanitizePlainText: jest.fn((s: any) => {
        if (s == null) return '';
        let out = String(s);
        for (let prev = ''; out !== prev; ) {
            prev = out;
            out = out.replace(/<[^>]*>/g, '');
        }
        return out;
    }),
}));

jest.mock('@/lib/audit', () => ({
    appendAuditEntry: jest.fn(async (entry: any) => { appendCalls.push(entry); }),
}));

const tenantDb: any = {
    auditPack: { findFirst: jest.fn() },
    auditPackShare: { create: jest.fn(), findFirst: jest.fn(), findMany: jest.fn(), update: jest.fn(), updateMany: jest.fn() },
    auditPackItem: { findFirst: jest.fn(), findMany: jest.fn() },
    // `updateMany` is the CLAIM materializeShareCommentFinding now takes before
    // creating anything — see the claim-before-create fix. Without it here the
    // stub returns undefined and the create path throws on `.count`.
    auditPackShareComment: { create: jest.fn(), findFirst: jest.fn(), findMany: jest.fn(), update: jest.fn(), updateMany: jest.fn() },
    // feat/audit-cycle-unify — materialize path reads for the finding cascade.
    finding: { findFirst: jest.fn() },
    audit: { findFirst: jest.fn() },
    // #5996 — a shared link is shown in its workspace's default language.
    tenant: { findUnique: jest.fn() },
};

// The materialize cascade delegates to the ctx-level createFinding / createTask
// usecases (own tenant contexts); mock them to assert the cascade wiring.
const createFindingMock = jest.fn(async (..._args: any[]) => ({ id: 'find-new' }));
const createTaskMock = jest.fn(async (..._args: any[]) => ({ id: 'task-new' }));
jest.mock('@/app-layer/usecases/finding', () => ({ createFinding: (...a: any[]) => createFindingMock(...a) }));
jest.mock('@/app-layer/usecases/task', () => ({ createSourceRemediationTask: (...a: any[]) => createTaskMock(...a) }));
const globalDb: any = {
    // getPackByShareToken resolves the share in the global context (the token
    // is the authority), then reads the pack + items AS THE SHARE'S TENANT
    // (`withTenantDb`), so the encrypted item snapshots decrypt.
    auditPackShare: { findFirst: jest.fn() },
};

jest.mock('@/lib/db-context', () => {
    const actual = jest.requireActual('@/lib/db-context');
    return {
        ...actual,
        runInTenantContext: jest.fn(async (_ctx: any, callback: any) => callback(tenantDb)),
        runInGlobalContext: jest.fn(async (callback: any) => callback(globalDb)),
        withTenantDb: jest.fn(async (_tenantId: any, callback: any) => callback(tenantDb)),
    };
});

import {
    hashToken,
    generateShareToken,
    generateShareLink,
    revokeShare,
    getPackByShareToken,
    addShareComment,
    listShareComments,
    resolveShareComment,
    materializeShareCommentFinding,
    listPackShares,
} from '@/app-layer/usecases/audit-readiness/sharing';
import {
    assertCanSharePack,
} from '@/app-layer/policies/audit-readiness.policies';
import { makeRequestContext } from '../../helpers/make-context';
import { withTenantDb } from '@/lib/db-context';

beforeEach(() => {
    policyCalls.length = 0;
    auditCalls.length = 0;
    appendCalls.length = 0;
    [
        tenantDb.auditPack.findFirst,
        tenantDb.auditPackShare.create, tenantDb.auditPackShare.findFirst, tenantDb.auditPackShare.update,
        tenantDb.auditPackItem.findFirst,
        tenantDb.auditPackShareComment.create, tenantDb.auditPackShareComment.findFirst,
        tenantDb.auditPackShareComment.findMany, tenantDb.auditPackShareComment.update,
        tenantDb.auditPackShareComment.updateMany,
        tenantDb.auditPackShare.findMany, tenantDb.auditPackShare.updateMany,
        globalDb.auditPackShare.findFirst, tenantDb.auditPackItem.findMany,
        assertCanSharePack as jest.Mock,
    ].forEach((m: any) => m.mockReset && m.mockReset());
    (assertCanSharePack as jest.Mock).mockImplementation(() => policyCalls.push('share'));
    // materializeShareCommentFinding CLAIMS the comment before creating
    // anything and requires count === 1 to proceed. mockReset above clears the
    // resolution, so without this default the claim reads undefined.count. The
    // race-specific assertions live in share-comment-claim-before-create.
    tenantDb.auditPackShareComment.updateMany.mockResolvedValue({ count: 1 });
    // #6032 — a valid open is recorded on the share; by default it is the
    // first open in the quiet interval, so it also asks for an audit row.
    tenantDb.auditPackShare.updateMany.mockResolvedValue({ count: 1 });
});

const ctx = makeRequestContext('ADMIN');
/** A link that is still open: every link carries an expiry (#6046). */
const LIVE_UNTIL = new Date(Date.now() + 86_400_000);

// ──────────────────────────────────────────────────────────────────────
// Token primitives — deterministic hash, fresh token
// ──────────────────────────────────────────────────────────────────────
describe('hashToken / generateShareToken', () => {
    it('hashToken is deterministic SHA-256 hex (64 chars)', () => {
        const a = hashToken('abc');
        const b = hashToken('abc');
        expect(a).toBe(b);
        expect(a).toMatch(/^[0-9a-f]{64}$/);
        // Different input → different hash (sanity check).
        expect(hashToken('xyz')).not.toBe(a);
    });

    it('generateShareToken produces 32 bytes of fresh entropy (64 hex chars)', () => {
        const a = generateShareToken();
        const b = generateShareToken();
        expect(a).toMatch(/^[0-9a-f]{64}$/);
        expect(a).not.toBe(b); // Probability of collision is ~ 2^-256
    });
});

// ──────────────────────────────────────────────────────────────────────
// generateShareLink — 3 branches
// ──────────────────────────────────────────────────────────────────────
describe('generateShareLink', () => {
    it('throws notFound when the pack id is foreign to the tenant', async () => {
        tenantDb.auditPack.findFirst.mockResolvedValueOnce(null);
        await expect(
            generateShareLink(ctx, 'pack-foreign'),
        ).rejects.toThrow(/audit pack not found/i);
        expect(tenantDb.auditPackShare.create).not.toHaveBeenCalled();
        expect(auditCalls).toHaveLength(0);
    });

    it('rejects with badRequest when the pack is still DRAFT (must be frozen first)', async () => {
        // A DRAFT pack is still being edited; sharing it would leak
        // in-progress, pre-attestation content. The freeze step is
        // the compliance gate.
        tenantDb.auditPack.findFirst.mockResolvedValueOnce({ id: 'p-1', status: 'DRAFT' });
        await expect(
            generateShareLink(ctx, 'p-1'),
        ).rejects.toThrow(/draft pack/i);
        expect(tenantDb.auditPackShare.create).not.toHaveBeenCalled();
        expect(auditCalls).toHaveLength(0);
    });

    it('creates the share row, fires AUDIT_PACK_SHARED, and returns { token, expiresAt }', async () => {
        tenantDb.auditPack.findFirst.mockResolvedValueOnce({ id: 'p-1', status: 'FROZEN' });
        tenantDb.auditPackShare.create.mockResolvedValueOnce({ id: 's-1' });
        const chosen = new Date(Date.now() + 10 * 86_400_000).toISOString();

        const result = await generateShareLink(ctx, 'p-1', chosen);

        expect(result.token).toMatch(/^[0-9a-f]{64}$/);
        expect(result.expiresAt).toBe(chosen);
        expect(policyCalls).toEqual(['share']);
        // Token stored as HASH, never raw — load-bearing for the
        // "leaked DB dump cannot replay" property.
        const createArg = tenantDb.auditPackShare.create.mock.calls[0][0];
        expect(createArg.data.tokenHash).toBe(hashToken(result.token));
        expect(createArg.data.expiresAt.toISOString()).toBe(chosen);
        expect(auditCalls).toHaveLength(1);
        expect(auditCalls[0].action).toBe('AUDIT_PACK_SHARED');
    });

    // #6032 — a link always expires.
    it('gives a link with no chosen date 30 days, never no expiry', async () => {
        tenantDb.auditPack.findFirst.mockResolvedValueOnce({ id: 'p-1', status: 'FROZEN' });
        tenantDb.auditPackShare.create.mockResolvedValueOnce({ id: 's-1' });
        const before = Date.now();

        const result = await generateShareLink(ctx, 'p-1');

        const stored: Date = tenantDb.auditPackShare.create.mock.calls[0][0].data.expiresAt;
        expect(stored).toBeInstanceOf(Date);
        const days = (stored.getTime() - before) / 86_400_000;
        expect(days).toBeGreaterThanOrEqual(30 - 0.001);
        expect(days).toBeLessThan(30.01);
        expect(result.expiresAt).toBe(stored.toISOString());
    });

    it.each([
        ['a date that does not parse', 'next tuesday', 'SHARE_EXPIRY_INVALID'],
        ['a date in the past', new Date(Date.now() - 60_000).toISOString(), 'SHARE_EXPIRY_IN_PAST'],
        ['a date past the 365-day ceiling', new Date(Date.now() + 367 * 86_400_000).toISOString(), 'SHARE_EXPIRY_TOO_LONG'],
    ])('refuses %s by name and writes nothing', async (_label, requested, reason) => {
        let thrown: any;
        try {
            await generateShareLink(ctx, 'p-1', requested);
        } catch (err) {
            thrown = err;
        }
        expect(thrown?.details?.reason).toBe(reason);
        expect(tenantDb.auditPack.findFirst).not.toHaveBeenCalled();
        expect(tenantDb.auditPackShare.create).not.toHaveBeenCalled();
        expect(auditCalls).toHaveLength(0);
    });
});

// ──────────────────────────────────────────────────────────────────────
// revokeShare — 3 branches
// ──────────────────────────────────────────────────────────────────────
describe('revokeShare', () => {
    it('throws notFound when the share id is foreign to the tenant', async () => {
        tenantDb.auditPackShare.findFirst.mockResolvedValueOnce(null);
        await expect(revokeShare(ctx, 'p-1', 's-foreign')).rejects.toThrow(/share not found/i);
        expect(tenantDb.auditPackShare.update).not.toHaveBeenCalled();
    });

    it('throws notFound when the share belongs to a DIFFERENT pack (URL pack is not decorative)', async () => {
        // The share resolves (same tenant) but is attached to another pack —
        // revoking it via this pack's URL must 404, not silently revoke a
        // sibling pack's share and mis-attribute AUDIT_PACK_REVOKED.
        tenantDb.auditPackShare.findFirst.mockResolvedValueOnce({
            id: 's-1', auditPackId: 'p-OTHER', revokedAt: null,
        });
        await expect(revokeShare(ctx, 'p-1', 's-1')).rejects.toThrow(/share not found/i);
        expect(tenantDb.auditPackShare.update).not.toHaveBeenCalled();
        expect(auditCalls).toHaveLength(0);
    });

    it('is IDEMPOTENT-rejecting: already-revoked share throws badRequest (no double-write)', async () => {
        tenantDb.auditPackShare.findFirst.mockResolvedValueOnce({
            id: 's-1', auditPackId: 'p-1', revokedAt: new Date('2026-01-01'),
        });
        await expect(revokeShare(ctx, 'p-1', 's-1')).rejects.toThrow(/already revoked/i);
        expect(tenantDb.auditPackShare.update).not.toHaveBeenCalled();
        expect(auditCalls).toHaveLength(0);
    });

    it('stamps revokedAt + fires AUDIT_PACK_REVOKED on the happy-path', async () => {
        tenantDb.auditPackShare.findFirst.mockResolvedValueOnce({ id: 's-1', auditPackId: 'p-1', revokedAt: null });
        tenantDb.auditPackShare.update.mockResolvedValueOnce({ id: 's-1', revokedAt: new Date() });

        const result = await revokeShare(ctx, 'p-1', 's-1');

        expect(result).toEqual({ revoked: true });
        expect(tenantDb.auditPackShare.update).toHaveBeenCalledWith({
            where: { id: 's-1' },
            data: { revokedAt: expect.any(Date) },
        });
        expect(auditCalls[0].action).toBe('AUDIT_PACK_REVOKED');
    });
});

// ──────────────────────────────────────────────────────────────────────
// getPackByShareToken — 3 branches, no auth (the token IS the auth)
// ──────────────────────────────────────────────────────────────────────
describe('getPackByShareToken', () => {
    it('throws notFound when the token hash matches no live share row', async () => {
        globalDb.auditPackShare.findFirst.mockResolvedValueOnce(null);
        await expect(getPackByShareToken('bogus')).rejects.toThrow(/invalid or expired/i);
    });

    it('throws forbidden when the share has expired', async () => {
        // Reaching this branch is what protects pasted-from-Slack-link
        // attacks that arrive past the configured expiry.
        globalDb.auditPackShare.findFirst.mockResolvedValueOnce({
            id: 's-1',
            expiresAt: new Date('2026-01-01T00:00:00Z'),
            revokedAt: null,
            pack: { id: 'p-1', items: [], cycle: { frameworkKey: 'iso' } },
        });
        await expect(getPackByShareToken('valid-but-expired')).rejects.toThrow(/expired/i);
    });

    it('refuses a link with no expiry as expired (#6046): the database requires one', async () => {
        globalDb.auditPackShare.findFirst.mockResolvedValueOnce({ id: 's-1', auditPackId: 'p-1', expiresAt: null, tenantId: 't-1' });
        await expect(getPackByShareToken('legacy-open-ended')).rejects.toThrow(/expired/i);
        expect(tenantDb.auditPack.findFirst).not.toHaveBeenCalled();
    });

    it('returns a PROJECTED { pack, cycle, items } on the happy-path (no internal fields leak)', async () => {
        globalDb.auditPackShare.findFirst.mockResolvedValueOnce({ auditPackId: 'p-1', expiresAt: LIVE_UNTIL, tenantId: 't-1' });
        tenantDb.auditPack.findFirst.mockResolvedValueOnce({
            id: 'p-1', name: 'Q1 pack', status: 'FROZEN', frozenAt: new Date('2026-02-01'),
            cycle: { name: 'Cycle 1', frameworkKey: 'iso', frameworkVersion: '2022' },
        });
        tenantDb.auditPackItem.findMany.mockResolvedValueOnce([
            { id: 'i-1', entityType: 'CONTROL', entityId: 'c-1', snapshotJson: '{}' },
        ]);

        const result = await getPackByShareToken('legit');

        // The public payload carries ONLY the projected pack fields — no
        // tenantId, notes, frozenByUserId, spExport*, deletedAt.
        expect(result.pack).toEqual({ id: 'p-1', name: 'Q1 pack', status: 'FROZEN', frozenAt: expect.any(Date) });
        expect(result.cycle.frameworkKey).toBe('iso');
        expect(result.items).toHaveLength(1);

        const packQuery = tenantDb.auditPack.findFirst.mock.calls[0][0];
        expect(Object.keys(packQuery.select).sort()).toEqual(['cycle', 'frozenAt', 'id', 'name', 'status']);
        expect(packQuery.where.deletedAt).toBeNull(); // soft-deleted packs filtered out
        expect(tenantDb.auditPackItem.findMany.mock.calls[0][0].take).toBe(2000); // bounded read
        // Read as the share's tenant: the item snapshots are encrypted under its
        // DEK, and decrypt only with that tenant in context.
        expect(withTenantDb).toHaveBeenCalledWith('t-1', expect.any(Function));
        expect(packQuery.where.tenantId).toBe('t-1');
    });

    // #6032 — a valid open is recorded on the share, and logged at most once
    // in the quiet interval.
    describe('records the open', () => {
        const openValid = () => {
            globalDb.auditPackShare.findFirst.mockResolvedValueOnce({ id: 's-1', auditPackId: 'p-1', expiresAt: LIVE_UNTIL, tenantId: 't-1' });
            tenantDb.auditPack.findFirst.mockResolvedValueOnce({ id: 'p-1', name: 'Q1', status: 'FROZEN', frozenAt: null, cycle: {} });
            tenantDb.auditPackItem.findMany.mockResolvedValueOnce([]);
        };

        it('counts the first open in the quiet interval and writes one AUDIT_PACK_SHARE_OPENED row', async () => {
            openValid();
            await getPackByShareToken('legit');

            const guarded = tenantDb.auditPackShare.updateMany.mock.calls[0][0];
            expect(guarded.where.id).toBe('s-1');
            expect(guarded.where.OR).toEqual([{ lastOpenedAt: null }, { lastOpenedAt: { lt: expect.any(Date) } }]);
            const quietFor = Date.now() - guarded.where.OR[1].lastOpenedAt.lt.getTime();
            expect(Math.round(quietFor / 60_000)).toBe(15);
            expect(guarded.data).toEqual({ lastOpenedAt: expect.any(Date), openCount: { increment: 1 } });
            expect(tenantDb.auditPackShare.updateMany).toHaveBeenCalledTimes(1);

            const opened = appendCalls.filter((e) => e.action === 'AUDIT_PACK_SHARE_OPENED');
            expect(opened).toEqual([expect.objectContaining({ tenantId: 't-1', userId: null, entity: 'AuditPackShare', entityId: 's-1' })]);
        });

        it('counts an open inside the quiet interval without another audit row', async () => {
            openValid();
            tenantDb.auditPackShare.updateMany.mockResolvedValueOnce({ count: 0 }).mockResolvedValueOnce({ count: 1 });
            await getPackByShareToken('legit');

            expect(tenantDb.auditPackShare.updateMany).toHaveBeenCalledTimes(2);
            expect(tenantDb.auditPackShare.updateMany.mock.calls[1][0]).toEqual({
                where: { id: 's-1' },
                data: { lastOpenedAt: expect.any(Date), openCount: { increment: 1 } },
            });
            expect(appendCalls.filter((e) => e.action === 'AUDIT_PACK_SHARE_OPENED')).toEqual([]);
        });

        it('still serves the link when the open cannot be recorded', async () => {
            openValid();
            tenantDb.auditPackShare.updateMany.mockRejectedValueOnce(new Error('db down'));
            const result = await getPackByShareToken('legit');

            expect(result.pack.id).toBe('p-1');
            expect(appendCalls.filter((e) => e.action === 'AUDIT_PACK_SHARE_OPENED')).toEqual([]);
        });

        it('records nothing for an expired link', async () => {
            globalDb.auditPackShare.findFirst.mockResolvedValueOnce({ id: 's-1', auditPackId: 'p-1', expiresAt: new Date(Date.now() - 1000), tenantId: 't-1' });
            await expect(getPackByShareToken('expired')).rejects.toThrow(/expired/i);
            expect(tenantDb.auditPackShare.updateMany).not.toHaveBeenCalled();
        });
    });

    it("serves the snapshots as frozen, with their catalogue text translated beside them in the workspace's language (#5996)", async () => {
        const frozen = JSON.stringify({ code: 'A.5.15', title: 'Access control', description: 'Our own words' });
        globalDb.auditPackShare.findFirst.mockResolvedValueOnce({ auditPackId: 'p-1', expiresAt: LIVE_UNTIL, tenantId: 't-1' });
        tenantDb.auditPack.findFirst.mockResolvedValueOnce({
            id: 'p-1', name: 'Q1 pack', status: 'FROZEN', frozenAt: null,
            cycle: { name: 'Cycle 1', frameworkKey: 'iso', frameworkVersion: '2022' },
        });
        tenantDb.auditPackItem.findMany.mockResolvedValueOnce([
            { id: 'i-1', entityType: 'CONTROL', entityId: 'c-1', snapshotJson: frozen },
            { id: 'i-2', entityType: 'POLICY', entityId: 'p-9', snapshotJson: 'not json' },
        ]);
        tenantDb.tenant.findUnique.mockResolvedValueOnce({ defaultLocale: 'bg' });

        const result = await getPackByShareToken('legit');

        expect(result.locale).toBe('bg');
        expect(result.items[0].snapshotJson).toBe(frozen);
        // Only catalogue text is translated; a person's own words are not.
        expect(result.translations).toEqual({ 'Access control': 'Контрол на достъпа' });
    });

    // #6031 — the page now shows a control's objective and a Statement of
    // Applicability's rows, so their catalogue text is offered for translation.
    it.each([
        ['a control objective', { code: 'A.5.15', objective: 'Access control' }],
        ['a Statement of Applicability row title', { type: 'SOA_REPORT', title: 'SoA', entries: [{ code: 'A.5.15', title: 'Access control' }] }],
    ])('translates %s', async (_label, snapshot) => {
        globalDb.auditPackShare.findFirst.mockResolvedValueOnce({ auditPackId: 'p-1', expiresAt: LIVE_UNTIL, tenantId: 't-1' });
        tenantDb.auditPack.findFirst.mockResolvedValueOnce({ id: 'p-1', name: 'Q1', status: 'FROZEN', frozenAt: null, cycle: {} });
        tenantDb.auditPackItem.findMany.mockResolvedValueOnce([
            { id: 'i-1', entityType: 'CONTROL', entityId: 'c-1', snapshotJson: JSON.stringify(snapshot) },
        ]);
        tenantDb.tenant.findUnique.mockResolvedValueOnce({ defaultLocale: 'bg' });
        const result = await getPackByShareToken('legit');
        expect(result.translations).toEqual(expect.objectContaining({ 'Access control': 'Контрол на достъпа' }));
    });

    it('shows a link in English when its workspace is English, or its language cannot be read', async () => {
        for (const tenantRead of [() => Promise.resolve({ defaultLocale: 'en' }), () => Promise.reject(new Error('down'))]) {
            globalDb.auditPackShare.findFirst.mockResolvedValueOnce({ auditPackId: 'p-1', expiresAt: LIVE_UNTIL, tenantId: 't-1' });
            tenantDb.auditPack.findFirst.mockResolvedValueOnce({ id: 'p-1', name: 'Q1', status: 'FROZEN', frozenAt: null, cycle: {} });
            tenantDb.auditPackItem.findMany.mockResolvedValueOnce([
                { id: 'i-1', entityType: 'CONTROL', entityId: 'c-1', snapshotJson: JSON.stringify({ title: 'Access control' }) },
            ]);
            tenantDb.tenant.findUnique.mockImplementationOnce(tenantRead);
            const result = await getPackByShareToken('legit');
            expect(result.locale).toBe('en');
            expect(result.translations).toEqual({});
        }
    });

    it('treats a soft-deleted OR DRAFT pack as a dead link (never serves it)', async () => {
        // deletedAt filter yields no row → invalid link.
        globalDb.auditPackShare.findFirst.mockResolvedValueOnce({ auditPackId: 'p-1', expiresAt: LIVE_UNTIL, tenantId: 't-1' });
        tenantDb.auditPack.findFirst.mockResolvedValueOnce(null);
        await expect(getPackByShareToken('legit')).rejects.toThrow(/invalid or expired/i);

        // A pack that regressed to DRAFT must not be served publicly either.
        globalDb.auditPackShare.findFirst.mockResolvedValueOnce({ auditPackId: 'p-1', expiresAt: LIVE_UNTIL, tenantId: 't-1' });
        tenantDb.auditPack.findFirst.mockResolvedValueOnce({ id: 'p-1', name: 'x', status: 'DRAFT', frozenAt: null, cycle: {} });
        await expect(getPackByShareToken('legit')).rejects.toThrow(/invalid or expired/i);
        expect(tenantDb.auditPackItem.findMany).not.toHaveBeenCalled();
    });

    it('queries by tokenHash AND revokedAt-null (no auth bypass via revoked share)', async () => {
        globalDb.auditPackShare.findFirst.mockResolvedValueOnce(null);
        await expect(getPackByShareToken('any')).rejects.toThrow(/invalid/i);

        const where = globalDb.auditPackShare.findFirst.mock.calls[0][0].where;
        expect(where.tokenHash).toBe(hashToken('any'));
        expect(where.revokedAt).toBeNull();
    });
});

// ──────────────────────────────────────────────────────────────────────
// listPackShares — management reader
// (The auditor-account usecases were retired in #6045.)
// ──────────────────────────────────────────────────────────────────────
describe('listPackShares', () => {
    it('throws notFound when the pack is foreign to the tenant', async () => {
        tenantDb.auditPack.findFirst.mockResolvedValueOnce(null);
        await expect(listPackShares(ctx, 'p-foreign')).rejects.toThrow(/audit pack not found/i);
        expect(tenantDb.auditPackShare.findMany).not.toHaveBeenCalled();
    });

    it('returns the pack share rows newest-first (share-gated, never leaks tokenHash)', async () => {
        tenantDb.auditPack.findFirst.mockResolvedValueOnce({ id: 'p-1' });
        tenantDb.auditPackShare.findMany.mockResolvedValueOnce([
            { id: 's-1', createdAt: new Date('2026-03-01'), expiresAt: null, revokedAt: null, createdByUserId: 'u-1' },
        ]);

        const result = await listPackShares(ctx, 'p-1');

        expect(result).toHaveLength(1);
        expect(result[0].id).toBe('s-1');
        expect(policyCalls).toEqual(['share']);
        const args = tenantDb.auditPackShare.findMany.mock.calls[0][0];
        expect(args.where).toEqual({ tenantId: ctx.tenantId, auditPackId: 'p-1' });
        expect(args.orderBy).toEqual({ createdAt: 'desc' });
        // Only lifecycle metadata is selected — the token hash is never returned.
        expect(args.select.tokenHash).toBeUndefined();
    });
});

// ──────────────────────────────────────────────────────────────────────
// Return channel — addShareComment (public, token-authenticated)
// ──────────────────────────────────────────────────────────────────────
describe('addShareComment', () => {
    // The pack the share names is live and frozen unless a case says otherwise.
    beforeEach(() => {
        tenantDb.auditPack.findFirst.mockResolvedValue({ status: 'FROZEN' });
    });

    it.each([
        ['soft-deleted', null],
        ['DRAFT', { status: 'DRAFT' }],
    ])('refuses a write through a link to a %s pack, as the GET does (#5317)', async (_label, pack) => {
        globalDb.auditPackShare.findFirst.mockResolvedValueOnce({
            id: 's-1', tenantId: 't-1', auditPackId: 'p-1', expiresAt: LIVE_UNTIL,
        });
        tenantDb.auditPack.findFirst.mockResolvedValue(pack);
        await expect(addShareComment('legit', { kind: 'FINDING', body: 'a gap' }))
            .rejects.toThrow(/invalid or expired/i);
        expect(tenantDb.auditPackShareComment.create).not.toHaveBeenCalled();
        expect(tenantDb.auditPack.findFirst.mock.calls[0][0].where).toEqual({ id: 'p-1', deletedAt: null });
    });

    it('throws notFound when the token matches no live share', async () => {
        globalDb.auditPackShare.findFirst.mockResolvedValueOnce(null);
        await expect(addShareComment('bogus', { kind: 'COMMENT', body: 'hi' }))
            .rejects.toThrow(/invalid or expired/i);
        expect(tenantDb.auditPackShareComment.create).not.toHaveBeenCalled();
    });

    it('throws forbidden when the share has expired', async () => {
        globalDb.auditPackShare.findFirst.mockResolvedValueOnce({
            id: 's-1', tenantId: 't-1', auditPackId: 'p-1',
            expiresAt: new Date('2020-01-01T00:00:00Z'),
        });
        await expect(addShareComment('stale', { kind: 'COMMENT', body: 'hi' }))
            .rejects.toThrow(/expired/i);
        expect(tenantDb.auditPackShareComment.create).not.toHaveBeenCalled();
    });

    it('refuses a write through a link with no expiry (#6046)', async () => {
        globalDb.auditPackShare.findFirst.mockResolvedValueOnce({
            id: 's-1', tenantId: 't-1', auditPackId: 'p-1', expiresAt: null,
        });
        await expect(addShareComment('legacy', { kind: 'COMMENT', body: 'hi' }))
            .rejects.toThrow(/expired/i);
        expect(tenantDb.auditPackShareComment.create).not.toHaveBeenCalled();
    });

    it('rejects an empty body (after sanitisation)', async () => {
        globalDb.auditPackShare.findFirst.mockResolvedValueOnce({
            id: 's-1', tenantId: 't-1', auditPackId: 'p-1', expiresAt: LIVE_UNTIL,
        });
        await expect(addShareComment('ok', { kind: 'COMMENT', body: '   ' }))
            .rejects.toThrow(/body is required/i);
    });

    it('resolves the share cross-tenant, sanitises body, writes the row + audits as AUDITOR', async () => {
        globalDb.auditPackShare.findFirst.mockResolvedValueOnce({
            id: 's-1', tenantId: 't-1', auditPackId: 'p-1', expiresAt: LIVE_UNTIL,
        });
        tenantDb.auditPackShareComment.create.mockResolvedValueOnce({
            id: 'c-1', kind: 'FINDING', status: 'OPEN', createdAt: new Date(),
        });

        const result = await addShareComment('legit', {
            kind: 'FINDING',
            body: 'Control gap<script>alert(1)</script>',
            authorLabel: 'jane@auditco.com',
        });

        expect(result.id).toBe('c-1');
        // Resolved cross-tenant on tokenHash + revokedAt null.
        const where = globalDb.auditPackShare.findFirst.mock.calls[0][0].where;
        expect(where.tokenHash).toBe(hashToken('legit'));
        expect(where.revokedAt).toBeNull();
        // Row written into the resolved tenant + sanitised body (no <script>).
        const createArg = tenantDb.auditPackShareComment.create.mock.calls[0][0];
        expect(createArg.data.tenantId).toBe('t-1');
        expect(createArg.data.auditPackId).toBe('p-1');
        expect(createArg.data.auditPackShareId).toBe('s-1');
        expect(createArg.data.kind).toBe('FINDING');
        // Case-insensitive and open-ended: `<SCRIPT>` / `<script src=…>` are the
        // same failure as `<script>`, so the assertion must catch them too.
        expect(createArg.data.body).not.toMatch(/<script/i);
        expect(createArg.data.authorLabel).toBe('jane@auditco.com');
        // External actor — audit row carries no platform userId.
        expect(appendCalls).toHaveLength(1);
        expect(appendCalls[0].actorType).toBe('AUDITOR');
        expect(appendCalls[0].userId).toBeNull();
        expect(appendCalls[0].action).toBe('AUDIT_SHARE_COMMENT_ADDED');
    });

    it('falls back to a generic authorLabel when none is supplied', async () => {
        globalDb.auditPackShare.findFirst.mockResolvedValueOnce({
            id: 's-1', tenantId: 't-1', auditPackId: 'p-1', expiresAt: LIVE_UNTIL,
        });
        tenantDb.auditPackShareComment.create.mockResolvedValueOnce({ id: 'c-2', kind: 'COMMENT', status: 'OPEN', createdAt: new Date() });

        await addShareComment('legit', { kind: 'COMMENT', body: 'nice pack' });

        const createArg = tenantDb.auditPackShareComment.create.mock.calls[0][0];
        expect(createArg.data.authorLabel).toBe('External auditor');
    });

    it('rejects an item that does not belong to the resolved pack', async () => {
        globalDb.auditPackShare.findFirst.mockResolvedValueOnce({
            id: 's-1', tenantId: 't-1', auditPackId: 'p-1', expiresAt: LIVE_UNTIL,
        });
        tenantDb.auditPackItem.findFirst.mockResolvedValueOnce(null);
        await expect(addShareComment('legit', { kind: 'COMMENT', body: 'x', auditPackItemId: 'i-foreign' }))
            .rejects.toThrow(/does not belong/i);
        expect(tenantDb.auditPackShareComment.create).not.toHaveBeenCalled();
    });
});

// ──────────────────────────────────────────────────────────────────────
// Return channel — listShareComments / resolveShareComment (tenant)
// ──────────────────────────────────────────────────────────────────────
describe('listShareComments', () => {
    it('throws notFound when the pack is foreign to the tenant', async () => {
        tenantDb.auditPack.findFirst.mockResolvedValueOnce(null);
        await expect(listShareComments(ctx, 'p-foreign')).rejects.toThrow(/pack not found/i);
    });

    it('returns comments + openCount (COMMENT rows are NOT counted as open)', async () => {
        tenantDb.auditPack.findFirst.mockResolvedValueOnce({ id: 'p-1' });
        tenantDb.auditPackShareComment.findMany.mockResolvedValueOnce([
            { id: 'c-1', kind: 'FINDING', status: 'OPEN' },
            { id: 'c-2', kind: 'EVIDENCE_REQUEST', status: 'RESOLVED' },
            { id: 'c-3', kind: 'COMMENT', status: 'OPEN' },
            { id: 'c-4', kind: 'QUESTION', status: 'OPEN' },
        ]);

        const result = await listShareComments(ctx, 'p-1');

        expect(result.comments).toHaveLength(4);
        // Two OPEN actionable rows (FINDING + QUESTION); the OPEN COMMENT
        // and the RESOLVED request are excluded from the badge count.
        expect(result.openCount).toBe(2);
        expect(policyCalls).toContain('view');
    });
});

describe('resolveShareComment', () => {
    it('throws notFound when the entry is foreign to the tenant/pack', async () => {
        tenantDb.auditPackShareComment.findFirst.mockResolvedValueOnce(null);
        await expect(resolveShareComment(ctx, 'p-1', 'c-x')).rejects.toThrow(/not found/i);
    });

    it('refuses to resolve a plain COMMENT', async () => {
        tenantDb.auditPackShareComment.findFirst.mockResolvedValueOnce({ id: 'c-1', kind: 'COMMENT', status: 'OPEN' });
        await expect(resolveShareComment(ctx, 'p-1', 'c-1')).rejects.toThrow(/cannot be resolved/i);
        expect(tenantDb.auditPackShareComment.update).not.toHaveBeenCalled();
    });

    it('is idempotent-rejecting: already-resolved throws badRequest', async () => {
        tenantDb.auditPackShareComment.findFirst.mockResolvedValueOnce({ id: 'c-1', kind: 'FINDING', status: 'RESOLVED' });
        await expect(resolveShareComment(ctx, 'p-1', 'c-1')).rejects.toThrow(/already resolved/i);
        expect(tenantDb.auditPackShareComment.update).not.toHaveBeenCalled();
    });

    it('stamps RESOLVED + resolvedByUserId and fires AUDIT_SHARE_COMMENT_RESOLVED', async () => {
        tenantDb.auditPackShareComment.findFirst.mockResolvedValueOnce({ id: 'c-1', kind: 'EVIDENCE_REQUEST', status: 'OPEN' });
        tenantDb.auditPackShareComment.update.mockResolvedValueOnce({ id: 'c-1', status: 'RESOLVED', resolvedAt: new Date() });

        const result = await resolveShareComment(ctx, 'p-1', 'c-1');

        expect(result.status).toBe('RESOLVED');
        const updateArg = tenantDb.auditPackShareComment.update.mock.calls[0][0];
        expect(updateArg.data.status).toBe('RESOLVED');
        expect(updateArg.data.resolvedByUserId).toBe(ctx.userId);
        expect(auditCalls[0].action).toBe('AUDIT_SHARE_COMMENT_RESOLVED');
    });
});

describe('materializeShareCommentFinding — auditor FINDING → real Finding+Task', () => {
    beforeEach(() => {
        createFindingMock.mockClear();
        createTaskMock.mockClear();
        createFindingMock.mockResolvedValue({ id: 'find-new' });
        tenantDb.finding.findFirst.mockReset();
        tenantDb.audit.findFirst.mockReset();
    });

    it('rejects a plain COMMENT / QUESTION (only FINDING & EVIDENCE_REQUEST)', async () => {
        tenantDb.auditPackShareComment.findFirst.mockResolvedValueOnce({ id: 'c-1', kind: 'QUESTION', status: 'OPEN', body: 'hi', auditPackItemId: null });
        await expect(materializeShareCommentFinding(ctx, 'p-1', 'c-1')).rejects.toThrow(/FINDING or EVIDENCE_REQUEST/i);
        expect(createFindingMock).not.toHaveBeenCalled();
    });

    it('a FINDING creates a Finding + Task tied to the cycle audit and resolves the comment', async () => {
        tenantDb.auditPackShareComment.findFirst.mockResolvedValueOnce({ id: 'c-1', kind: 'FINDING', status: 'OPEN', body: 'Control X is not implemented', auditPackItemId: 'item-1' });
        tenantDb.finding.findFirst.mockResolvedValueOnce(null); // no existing materialisation
        tenantDb.auditPack.findFirst.mockResolvedValueOnce({ auditCycleId: 'cyc-1' });
        tenantDb.audit.findFirst.mockResolvedValueOnce({ id: 'aud-1' }); // a fieldwork audit exists
        tenantDb.auditPackItem.findFirst.mockResolvedValueOnce({ entityType: 'CONTROL', entityId: 'ctrl-9' });
        tenantDb.auditPackShareComment.update.mockResolvedValueOnce({ id: 'c-1', status: 'RESOLVED' });

        const result = await materializeShareCommentFinding(ctx, 'p-1', 'c-1');

        expect(result.findingId).toBe('find-new');
        expect(result.attachedToAudit).toBe(true);
        // Finding is tied to the cycle's fieldwork audit + the control the item targets.
        expect(createFindingMock).toHaveBeenCalledWith(
            ctx,
            expect.objectContaining({ auditId: 'aud-1', controlId: 'ctrl-9', type: 'NONCONFORMITY', sourceKind: 'AUDITOR_SHARE_COMMENT', sourceRef: 'c-1' }),
        );
        // A remediation Task links the finding.
        expect(createTaskMock).toHaveBeenCalledWith(ctx, expect.objectContaining({ findingId: 'find-new', type: 'AUDIT_FINDING' }));
        // The comment is resolved + a materialization audit entry fires.
        // Via `updateMany` predicated on status OPEN, not a bare `update`: the
        // resolve is now the CLAIM that runs BEFORE the creates, so exactly one
        // caller can proceed. Same outcome, and it is now also the interlock.
        const resolve = tenantDb.auditPackShareComment.updateMany.mock.calls[0][0];
        expect(resolve.data.status).toBe('RESOLVED');
        expect(resolve.where.status).toBe('OPEN');
        expect(auditCalls.some((e) => e.action === 'AUDIT_SHARE_COMMENT_MATERIALIZED')).toBe(true);
    });

    it('is idempotent — an already-materialised comment returns the existing finding without a duplicate', async () => {
        tenantDb.auditPackShareComment.findFirst.mockResolvedValueOnce({ id: 'c-1', kind: 'FINDING', status: 'OPEN', body: 'x', auditPackItemId: null });
        tenantDb.finding.findFirst.mockResolvedValueOnce({ id: 'find-existing' });
        tenantDb.auditPack.findFirst.mockResolvedValueOnce({ auditCycleId: 'cyc-1' });
        tenantDb.audit.findFirst.mockResolvedValueOnce(null);
        tenantDb.auditPackShareComment.update.mockResolvedValueOnce({ id: 'c-1', status: 'RESOLVED' });

        const result = await materializeShareCommentFinding(ctx, 'p-1', 'c-1');

        // `attachedToAudit` (#4129): the existing finding carries no audit, so
        // the page must not claim it reached the cycle.
        expect(result).toEqual({ findingId: 'find-existing', alreadyExisted: true, attachedToAudit: false });
        expect(createFindingMock).not.toHaveBeenCalled();
    });

    it('reports whether the new finding reached the cycle (#4129)', async () => {
        // A finding links to the cycle only through a fieldwork audit. With
        // none, the toast "Finding created and linked to the cycle" was false.
        tenantDb.auditPackShareComment.findFirst.mockResolvedValueOnce({ id: 'c-1', kind: 'FINDING', status: 'OPEN', body: 'x', auditPackItemId: null });
        tenantDb.finding.findFirst.mockResolvedValueOnce(null);
        tenantDb.auditPack.findFirst.mockResolvedValueOnce({ auditCycleId: 'cyc-1' });
        tenantDb.audit.findFirst.mockResolvedValueOnce(null); // no fieldwork audit

        const result = await materializeShareCommentFinding(ctx, 'p-1', 'c-1');

        expect(result).toEqual({ findingId: 'find-new', alreadyExisted: false, attachedToAudit: false });
        expect(createFindingMock).toHaveBeenCalledWith(ctx, expect.objectContaining({ auditId: null }));
    });
});

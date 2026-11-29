/* eslint-disable @typescript-eslint/no-explicit-any -- test mocks + fake DB. */
/**
 * Unit tests for `src/app-layer/usecases/audit-readiness/sharing.ts` —
 * the share-link + auditor-account access-control surface.
 *
 * Wave-3 branch coverage. Compliance-critical: a bug here either
 *   - lets a stale token through after the pack was revoked, OR
 *   - lets a DRAFT pack leak before the freeze step ran, OR
 *   - lets an auditor keep access after `revokeAuditorAccess`.
 *
 * Branch matrix covered:
 *   - generateShareLink:  pack-not-found / pack-DRAFT / happy-path
 *   - revokeShare:        share-not-found / already-revoked / happy-path
 *   - getPackByShareToken: invalid token / expired / happy-path
 *   - inviteAuditor:      new / back on the list / already listed (no write)
 *   - grantAuditorAccess: auditor-not-found / revoked auditor / pack-not-found /
 *                         draft pack / already-recorded (caught) / happy-path
 *   - revokeAuditorAccess: deleteMany + audit
 *   - hashToken / generateShareToken: deterministic / non-deterministic
 */

const policyCalls: string[] = [];
const auditCalls: any[] = [];

const appendCalls: any[] = [];

jest.mock('@/app-layer/policies/audit-readiness.policies', () => ({
    assertCanSharePack: jest.fn(() => policyCalls.push('share')),
    assertCanManageAuditors: jest.fn(() => policyCalls.push('manage')),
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
    auditorAccount: { upsert: jest.fn(), findUnique: jest.fn(), findFirst: jest.fn(), findMany: jest.fn(), update: jest.fn() },
    auditorPackAccess: { create: jest.fn(), deleteMany: jest.fn() },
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
jest.mock('@/app-layer/usecases/task', () => ({ createTask: (...a: any[]) => createTaskMock(...a) }));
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
    inviteAuditor,
    grantAuditorAccess,
    revokeAuditorAccess,
    revokeAuditorAccount,
    listAuditors,
    listPackShares,
} from '@/app-layer/usecases/audit-readiness/sharing';
import {
    assertCanSharePack,
    assertCanManageAuditors,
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
        tenantDb.auditorAccount.upsert, tenantDb.auditorAccount.findUnique, tenantDb.auditorAccount.findFirst, tenantDb.auditorAccount.findMany, tenantDb.auditorAccount.update,
        tenantDb.auditPackShare.findMany, tenantDb.auditPackShare.updateMany,
        tenantDb.auditorPackAccess.create, tenantDb.auditorPackAccess.deleteMany,
        globalDb.auditPackShare.findFirst, tenantDb.auditPackItem.findMany,
        assertCanSharePack as jest.Mock,
        assertCanManageAuditors as jest.Mock,
    ].forEach((m: any) => m.mockReset && m.mockReset());
    (assertCanSharePack as jest.Mock).mockImplementation(() => policyCalls.push('share'));
    (assertCanManageAuditors as jest.Mock).mockImplementation(() => policyCalls.push('manage'));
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

    it('returns a PROJECTED { pack, cycle, items } on the happy-path (no internal fields leak)', async () => {
        globalDb.auditPackShare.findFirst.mockResolvedValueOnce({ auditPackId: 'p-1', expiresAt: null, tenantId: 't-1' });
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
            globalDb.auditPackShare.findFirst.mockResolvedValueOnce({ id: 's-1', auditPackId: 'p-1', expiresAt: null, tenantId: 't-1' });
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
        globalDb.auditPackShare.findFirst.mockResolvedValueOnce({ auditPackId: 'p-1', expiresAt: null, tenantId: 't-1' });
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
        globalDb.auditPackShare.findFirst.mockResolvedValueOnce({ auditPackId: 'p-1', expiresAt: null, tenantId: 't-1' });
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
            globalDb.auditPackShare.findFirst.mockResolvedValueOnce({ auditPackId: 'p-1', expiresAt: null, tenantId: 't-1' });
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
        globalDb.auditPackShare.findFirst.mockResolvedValueOnce({ auditPackId: 'p-1', expiresAt: null, tenantId: 't-1' });
        tenantDb.auditPack.findFirst.mockResolvedValueOnce(null);
        await expect(getPackByShareToken('legit')).rejects.toThrow(/invalid or expired/i);

        // A pack that regressed to DRAFT must not be served publicly either.
        globalDb.auditPackShare.findFirst.mockResolvedValueOnce({ auditPackId: 'p-1', expiresAt: null, tenantId: 't-1' });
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
// inviteAuditor / grantAuditorAccess / revokeAuditorAccess
// ──────────────────────────────────────────────────────────────────────
describe('inviteAuditor', () => {
    it('adds a new auditor to the list as INVITED (listed) and audits it', async () => {
        tenantDb.auditorAccount.findUnique.mockResolvedValueOnce(null);
        tenantDb.auditorAccount.upsert.mockResolvedValueOnce({ id: 'a-1', email: 'auditor@ex.com' });

        const result = await inviteAuditor(ctx, 'auditor@ex.com', 'Audrey');

        expect(result.id).toBe('a-1');
        expect(result.reactivated).toBe(false);
        expect(result.alreadyListed).toBe(false);
        expect(policyCalls).toEqual(['manage']);
        const upsertArg = tenantDb.auditorAccount.upsert.mock.calls[0][0];
        expect(upsertArg.create.status).toBe('INVITED');
        // A concurrent first add that won the insert is left as it is.
        expect(upsertArg.update).toEqual({});
        expect(auditCalls[0].action).toBe('AUDITOR_INVITED');
    });

    it('puts a REVOKED auditor back on the list and says so', async () => {
        tenantDb.auditorAccount.findUnique.mockResolvedValueOnce({ id: 'a-1', status: 'REVOKED' });
        tenantDb.auditorAccount.update.mockResolvedValueOnce({ id: 'a-1', email: 'auditor@ex.com', status: 'INVITED' });

        const result = await inviteAuditor(ctx, 'auditor@ex.com', 'Audrey');

        expect(result.reactivated).toBe(true);
        expect(tenantDb.auditorAccount.update.mock.calls[0][0].data).toEqual({ name: 'Audrey', status: 'INVITED' });
        expect(tenantDb.auditorAccount.upsert).not.toHaveBeenCalled();
        expect(auditCalls[0].action).toBe('AUDITOR_REACTIVATED');
    });

    // #4730 — adding the same email again used to set ACTIVE, which the page
    // showed as "Active" although nobody had heard from the auditor.
    it.each(['INVITED', 'ACTIVE'])('changes nothing for an auditor already listed (%s)', async (status) => {
        tenantDb.auditorAccount.findUnique.mockResolvedValueOnce({ id: 'a-1', email: 'auditor@ex.com', status });

        const result = await inviteAuditor(ctx, 'auditor@ex.com', 'Someone else');

        expect(result.alreadyListed).toBe(true);
        expect(result.reactivated).toBe(false);
        expect(result.status).toBe(status);
        expect(tenantDb.auditorAccount.upsert).not.toHaveBeenCalled();
        expect(tenantDb.auditorAccount.update).not.toHaveBeenCalled();
        expect(auditCalls).toHaveLength(0);
    });
});

describe('revokeAuditorAccount', () => {
    it('throws notFound when the auditor is foreign to the tenant', async () => {
        tenantDb.auditorAccount.findFirst.mockResolvedValueOnce(null);
        await expect(revokeAuditorAccount(ctx, 'a-foreign')).rejects.toThrow(/auditor not found/i);
        expect(policyCalls).toEqual(['manage']);
    });

    it('throws badRequest when the auditor is already revoked', async () => {
        tenantDb.auditorAccount.findFirst.mockResolvedValueOnce({ id: 'a-1', email: 'a@ex.com', status: 'REVOKED' });
        await expect(revokeAuditorAccount(ctx, 'a-1')).rejects.toMatchObject({
            message: expect.stringMatching(/already revoked/i),
            details: { reason: 'AUDITOR_ALREADY_REVOKED' },
        });
    });

    it('flips the account to REVOKED, drops all pack access, and audits', async () => {
        tenantDb.auditorAccount.findFirst.mockResolvedValueOnce({ id: 'a-1', email: 'a@ex.com', status: 'ACTIVE' });
        tenantDb.auditorAccount.update.mockResolvedValueOnce({ id: 'a-1' });
        tenantDb.auditorPackAccess.deleteMany.mockResolvedValueOnce({ count: 2 });

        const result = await revokeAuditorAccount(ctx, 'a-1');

        expect(result).toEqual({ revoked: true });
        expect(tenantDb.auditorAccount.update.mock.calls[0][0].data.status).toBe('REVOKED');
        expect(tenantDb.auditorPackAccess.deleteMany).toHaveBeenCalledWith({ where: { auditorId: 'a-1', tenantId: ctx.tenantId } });
        expect(auditCalls[0].action).toBe('AUDITOR_ACCOUNT_REVOKED');
    });
});

describe('grantAuditorAccess', () => {
    it('throws notFound when the auditor is foreign to the tenant', async () => {
        tenantDb.auditorAccount.findFirst.mockResolvedValueOnce(null);
        await expect(grantAuditorAccess(ctx, 'a-foreign', 'p-1')).rejects.toThrow(/auditor not found/i);
    });

    it('throws notFound when the pack is foreign to the tenant', async () => {
        tenantDb.auditorAccount.findFirst.mockResolvedValueOnce({ id: 'a-1', email: 'a@ex.com' });
        tenantDb.auditPack.findFirst.mockResolvedValueOnce(null);
        await expect(grantAuditorAccess(ctx, 'a-1', 'p-foreign')).rejects.toMatchObject({
            message: expect.stringMatching(/pack not found/i),
            details: { reason: 'AUDITOR_PACK_NOT_FOUND' },
        });
    });

    it('rethrows duplicate-access (catch-block) as a badRequest (idempotent semantics)', async () => {
        // Prisma raises P2002 on the unique tuple (tenantId,auditorId,packId).
        // The usecase translates that to badRequest("already has access")
        // so the API surface is one stable shape across the underlying
        // concurrency outcomes.
        tenantDb.auditorAccount.findFirst.mockResolvedValueOnce({ id: 'a-1', email: 'a@ex.com' });
        tenantDb.auditPack.findFirst.mockResolvedValueOnce({ id: 'p-1' });
        tenantDb.auditorPackAccess.create.mockRejectedValueOnce(
            Object.assign(new Error('unique constraint'), { code: 'P2002' }),
        );
        await expect(grantAuditorAccess(ctx, 'a-1', 'p-1')).rejects.toMatchObject({
            message: expect.stringMatching(/already recorded/i),
            details: { reason: 'AUDITOR_PACK_ALREADY_RECORDED' },
        });
        expect(auditCalls).toHaveLength(0);
    });

    // #4730 — the page hid the picker for a revoked auditor, and nothing
    // behind it refused.
    it('refuses to record a pack against a revoked auditor', async () => {
        tenantDb.auditorAccount.findFirst.mockResolvedValueOnce({ id: 'a-1', email: 'a@ex.com', status: 'REVOKED' });
        await expect(grantAuditorAccess(ctx, 'a-1', 'p-1')).rejects.toMatchObject({ details: { reason: 'AUDITOR_REVOKED' } });
        expect(tenantDb.auditPack.findFirst).not.toHaveBeenCalled();
        expect(tenantDb.auditorPackAccess.create).not.toHaveBeenCalled();
    });

    // A draft cannot be shared, so it is not recorded against anybody.
    it('refuses to record a draft pack', async () => {
        tenantDb.auditorAccount.findFirst.mockResolvedValueOnce({ id: 'a-1', email: 'a@ex.com', status: 'INVITED' });
        tenantDb.auditPack.findFirst.mockResolvedValueOnce({ id: 'p-1', status: 'DRAFT' });
        await expect(grantAuditorAccess(ctx, 'a-1', 'p-1')).rejects.toMatchObject({ details: { reason: 'AUDITOR_PACK_DRAFT' } });
        expect(tenantDb.auditorPackAccess.create).not.toHaveBeenCalled();
        expect(auditCalls).toHaveLength(0);
    });

    it('does NOT mask a non-duplicate failure (FK / RLS / connection) as "already has access"', async () => {
        // Only P2002 means "already granted". Any other error — here a
        // dropped connection — must propagate untouched; swallowing it as an
        // idempotent success is a fail-open that hides real infra faults.
        tenantDb.auditorAccount.findFirst.mockResolvedValueOnce({ id: 'a-1', email: 'a@ex.com' });
        tenantDb.auditPack.findFirst.mockResolvedValueOnce({ id: 'p-1' });
        tenantDb.auditorPackAccess.create.mockRejectedValueOnce(
            Object.assign(new Error('connection terminated'), { code: 'P1001' }),
        );
        await expect(grantAuditorAccess(ctx, 'a-1', 'p-1')).rejects.toThrow(/connection terminated/i);
        expect(auditCalls).toHaveLength(0);
    });

    it('creates the access row + audit on happy-path', async () => {
        tenantDb.auditorAccount.findFirst.mockResolvedValueOnce({ id: 'a-1', email: 'a@ex.com' });
        tenantDb.auditPack.findFirst.mockResolvedValueOnce({ id: 'p-1' });
        tenantDb.auditorPackAccess.create.mockResolvedValueOnce({ id: 'ap-1' });

        const result = await grantAuditorAccess(ctx, 'a-1', 'p-1');

        expect(result).toEqual({ granted: true });
        expect(auditCalls[0].action).toBe('AUDITOR_GRANTED');
    });
});

describe('revokeAuditorAccess', () => {
    it('deletes ALL access rows for the (auditorId, packId) pair and fires AUDITOR_REVOKED', async () => {
        // Uses `deleteMany` instead of `delete`-by-id so a duplicate
        // row (shouldn't exist due to the unique tuple but the
        // resilience is cheap) gets cleaned up in the same call.
        tenantDb.auditorPackAccess.deleteMany.mockResolvedValueOnce({ count: 1 });

        const result = await revokeAuditorAccess(ctx, 'a-1', 'p-1');

        expect(result).toEqual({ revoked: true });
        expect(tenantDb.auditorPackAccess.deleteMany).toHaveBeenCalledWith({
            where: { auditorId: 'a-1', auditPackId: 'p-1', tenantId: ctx.tenantId },
        });
        expect(auditCalls[0].action).toBe('AUDITOR_REVOKED');
    });

    it('still emits the audit when deleteMany matches zero rows (idempotent revoke)', async () => {
        // Revoking an already-revoked / never-granted auditor is a
        // no-op against the DB but still produces an audit row so
        // the action is traceable to the principal who attempted it.
        tenantDb.auditorPackAccess.deleteMany.mockResolvedValueOnce({ count: 0 });

        await revokeAuditorAccess(ctx, 'a-1', 'p-1');

        expect(auditCalls).toHaveLength(1);
    });
});

// ──────────────────────────────────────────────────────────────────────
// listAuditors / listPackShares — management readers
// ──────────────────────────────────────────────────────────────────────
describe('listAuditors', () => {
    it('returns auditors with their pack-access refs (manage-gated)', async () => {
        tenantDb.auditorAccount.findMany.mockResolvedValueOnce([
            {
                id: 'a-1', email: 'a@ex.com', name: 'Audrey', status: 'ACTIVE',
                createdAt: new Date('2026-01-01'),
                packAccess: [{ auditPackId: 'p-1', grantedAt: new Date('2026-02-01') }],
            },
            {
                id: 'a-2', email: 'b@ex.com', name: null, status: 'INVITED',
                createdAt: new Date('2026-01-02'), packAccess: [],
            },
        ]);

        const result = await listAuditors(ctx);

        expect(result).toHaveLength(2);
        expect(result[0].packAccess[0].auditPackId).toBe('p-1');
        expect(result[1].name).toBeNull();
        expect(policyCalls).toEqual(['manage']);
        // Scoped to the caller's tenant.
        const where = tenantDb.auditorAccount.findMany.mock.calls[0][0].where;
        expect(where.tenantId).toBe(ctx.tenantId);
    });
});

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
            id: 's-1', tenantId: 't-1', auditPackId: 'p-1', expiresAt: null,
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

    it('rejects an empty body (after sanitisation)', async () => {
        globalDb.auditPackShare.findFirst.mockResolvedValueOnce({
            id: 's-1', tenantId: 't-1', auditPackId: 'p-1', expiresAt: null,
        });
        await expect(addShareComment('ok', { kind: 'COMMENT', body: '   ' }))
            .rejects.toThrow(/body is required/i);
    });

    it('resolves the share cross-tenant, sanitises body, writes the row + audits as AUDITOR', async () => {
        globalDb.auditPackShare.findFirst.mockResolvedValueOnce({
            id: 's-1', tenantId: 't-1', auditPackId: 'p-1', expiresAt: null,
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
            id: 's-1', tenantId: 't-1', auditPackId: 'p-1', expiresAt: null,
        });
        tenantDb.auditPackShareComment.create.mockResolvedValueOnce({ id: 'c-2', kind: 'COMMENT', status: 'OPEN', createdAt: new Date() });

        await addShareComment('legit', { kind: 'COMMENT', body: 'nice pack' });

        const createArg = tenantDb.auditPackShareComment.create.mock.calls[0][0];
        expect(createArg.data.authorLabel).toBe('External auditor');
    });

    it('rejects an item that does not belong to the resolved pack', async () => {
        globalDb.auditPackShare.findFirst.mockResolvedValueOnce({
            id: 's-1', tenantId: 't-1', auditPackId: 'p-1', expiresAt: null,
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

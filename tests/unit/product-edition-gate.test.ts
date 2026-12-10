/**
 * The product edition gate (Infleqt Audit 0b, `docs/infleqt-audit-roadmap.md`).
 *
 * Two things are held here: what the audit edition's allowlist admits, and
 * that the real edge middleware refuses a path outside it for a workspace
 * whose claim carries the edition, while every other workspace is untouched.
 */
import { NextRequest, type NextFetchEvent } from 'next/server';

jest.mock('../../src/lib/rate-limit/authRateLimit', () => ({
    checkAuthRateLimit: jest.fn().mockResolvedValue({ ok: true }),
}));
jest.mock('../../src/lib/rate-limit/apiReadRateLimit', () => ({
    checkApiReadRateLimit: jest.fn().mockResolvedValue({ ok: true }),
    isApiReadRateLimited: jest.fn().mockReturnValue(false),
    extractTenantSlug: jest.fn().mockReturnValue(null),
}));
jest.mock('next-auth/jwt', () => ({ getToken: jest.fn() }));

import * as fs from 'fs';
import * as path from 'path';
import middleware from '../../src/middleware';
import { getToken } from 'next-auth/jwt';
import {
    AUDIT_EDITION_ADMIN_API_ROOTS,
    AUDIT_EDITION_ADMIN_PAGE_ROOTS,
    AUDIT_EDITION_API_ROOTS,
    AUDIT_EDITION_FLAT_API_ROOTS,
    AUDIT_EDITION_PAGE_ROOTS,
    coerceEdition,
    editionAdmitsFlatApiPath,
    editionAdmitsTenantPath,
    editionRefusalSlug,
} from '@/lib/edition/edition';

const mockGetToken = getToken as jest.Mock;
const ROOT = path.resolve(__dirname, '../..');

/** An OWNER of `firm` (audit edition) and of `acme` (no edition in the claim). */
const TOKEN = {
    sub: 'user-1',
    userId: 'user-1',
    role: 'OWNER',
    mfaPending: false,
    tenantId: 'tenant-1',
    tenantSlug: 'firm',
    memberships: [
        { slug: 'firm', role: 'OWNER', tenantId: 'tenant-1', edition: 'AUDIT' },
        { slug: 'acme', role: 'OWNER', tenantId: 'tenant-2' },
    ],
    orgMemberships: [],
};

async function atEdge(pathname: string, method = 'GET') {
    mockGetToken.mockResolvedValue(TOKEN);
    const req = new NextRequest(`http://localhost:3000${pathname}`, {
        method,
        headers: new Headers({ 'sec-fetch-site': 'same-origin' }),
    });
    return middleware(req, {} as NextFetchEvent);
}

describe('coerceEdition', () => {
    it('reads no organization as the whole product', () => {
        expect(coerceEdition(null)).toBe('COMPLIANCE');
        expect(coerceEdition(undefined)).toBe('COMPLIANCE');
        expect(coerceEdition('COMPLIANCE')).toBe('COMPLIANCE');
    });

    it('reads AUDIT, and any value it does not know, as the narrower product', () => {
        expect(coerceEdition('AUDIT')).toBe('AUDIT');
        expect(coerceEdition('SOMETHING_NEWER')).toBe('AUDIT');
    });
});

describe('the audit edition allowlist', () => {
    it('admits every tenant path for COMPLIANCE', () => {
        expect(editionAdmitsTenantPath('COMPLIANCE', '/t/acme/vendors')).toBe(true);
        expect(editionAdmitsTenantPath('COMPLIANCE', '/api/t/acme/agents/x')).toBe(true);
    });

    it.each([
        '/t/firm',
        '/t/firm/dashboard',
        '/t/firm/audits/requests/abc',
        '/t/firm/controls',
        '/t/firm/admin',
        '/t/firm/admin/members',
        '/api/t/firm/audits/evidence-requests',
        '/api/t/firm/admin/members',
        '/api/t/firm/security/mfa/challenge',
    ])('admits %s', (p) => {
        expect(editionAdmitsTenantPath('AUDIT', p)).toBe(true);
    });

    it.each([
        '/t/firm/vendors',
        '/t/firm/agents',
        '/t/firm/assets',
        '/t/firm/policies/abc',
        '/t/firm/admin/ai-features',
        '/t/firm/admin/integrations',
        '/api/t/firm/agents',
        '/api/t/firm/assistant/stream',
        '/api/t/firm/vendors',
        '/api/t/firm/admin',
        '/api/t/firm/admin/mcp/quarantine',
        // A prefix is matched on a segment boundary, never as a string.
        '/t/firm/auditsx',
        '/api/t/firm/risks-extra',
        // A path that cannot be read is never admitted on a guess.
        '/t/firm/audits/%2e%2e/vendors',
        '/t/firm//audits',
        '/t/firm/audits/../vendors',
    ])('refuses %s', (p) => {
        expect(editionAdmitsTenantPath('AUDIT', p)).toBe(false);
    });

    it('admits only the listed flat API routes', () => {
        expect(editionAdmitsFlatApiPath('AUDIT', '/api/evidence/abc')).toBe(true);
        expect(editionAdmitsFlatApiPath('AUDIT', '/api/trust/download/tok')).toBe(false);
        expect(editionAdmitsFlatApiPath('AUDIT', '/api/evidencex')).toBe(false);
        expect(editionAdmitsFlatApiPath('COMPLIANCE', '/api/trust/download/tok')).toBe(true);
    });

    it('names only pages and routes that exist', () => {
        const has = (dir: string) => fs.existsSync(path.join(ROOT, dir));
        const pages = 'src/app/t/[tenantSlug]/(app)';
        const api = 'src/app/api/t/[tenantSlug]';
        const missing = [
            ...AUDIT_EDITION_PAGE_ROOTS.filter(
                (r) => !has(`${pages}/${r}`) && !has(`src/app/t/[tenantSlug]/${r}`),
            ).map((r) => `page ${r}`),
            ...AUDIT_EDITION_ADMIN_PAGE_ROOTS.filter((r) => !has(`${pages}/admin/${r}`)).map((r) => `admin page ${r}`),
            ...AUDIT_EDITION_API_ROOTS.filter((r) => !has(`${api}/${r}`)).map((r) => `api ${r}`),
            ...AUDIT_EDITION_ADMIN_API_ROOTS.filter((r) => !has(`${api}/admin/${r}`)).map((r) => `admin api ${r}`),
            ...AUDIT_EDITION_FLAT_API_ROOTS.filter((r) => !has(`src/app/api/${r}`)).map((r) => `flat api ${r}`),
        ];
        expect(missing).toEqual([]);
    });
});

describe('editionRefusalSlug', () => {
    const claim = TOKEN.memberships;

    it('names the workspace for a path outside its edition', () => {
        expect(editionRefusalSlug('/t/firm/vendors', claim)).toBe('firm');
        expect(editionRefusalSlug('/api/t/firm/agents', claim)).toBe('firm');
    });

    it('says nothing for an admitted path, another workspace, or no claim entry', () => {
        expect(editionRefusalSlug('/t/firm/audits', claim)).toBeNull();
        expect(editionRefusalSlug('/t/acme/vendors', claim)).toBeNull();
        expect(editionRefusalSlug('/t/other/vendors', claim)).toBeNull();
        expect(editionRefusalSlug('/org/firm/settings', claim)).toBeNull();
        expect(editionRefusalSlug('/t/firm/vendors', undefined)).toBeNull();
    });
});

describe('the edge middleware', () => {
    it('refuses an API route outside the edition with a 403', async () => {
        const res = await atEdge('/api/t/firm/vendors');
        expect(res.status).toBe(403);
        expect(await res.json()).toEqual({ error: 'not_in_edition' });
    });

    it('refuses a write outside the edition too', async () => {
        const res = await atEdge('/api/t/firm/agents', 'POST');
        expect(res.status).toBe(403);
    });

    it('sends a page outside the edition to the workspace dashboard', async () => {
        const res = await atEdge('/t/firm/vendors');
        expect(res.status).toBe(303);
        expect(res.headers.get('location')).toBe('http://localhost:3000/t/firm/dashboard');
    });

    it('lets the edition\'s own pages and routes through', async () => {
        for (const p of ['/t/firm/dashboard', '/t/firm/audits/requests', '/api/t/firm/audits', '/t/firm/admin/members']) {
            const res = await atEdge(p);
            expect([res.status, p]).not.toEqual([403, p]);
            expect(res.headers.get('location')).toBeNull();
        }
    });

    it('leaves a workspace without the edition exactly as it was', async () => {
        for (const p of ['/t/acme/vendors', '/api/t/acme/agents', '/t/acme/admin/ai-features']) {
            const res = await atEdge(p);
            expect([res.status, p]).not.toEqual([403, p]);
            expect(res.headers.get('location')).toBeNull();
        }
    });
});

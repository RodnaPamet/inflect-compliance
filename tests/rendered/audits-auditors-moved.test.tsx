/**
 * #6045 (auditor step 16) — the retired auditor list's address sends somebody
 * who can open Admin → External auditors there, with a "moved" notice, and
 * tells anybody else where it went rather than sending them to a page the
 * admin console would refuse.
 */
import * as React from 'react';
import { render, screen } from '@testing-library/react';
import type { Role } from '@prisma/client';

jest.mock('next-intl/server', () => {
    const en = jest.requireActual('../../messages/en.json') as Record<string, unknown>;
    const lookup = (o: unknown, path: string): unknown =>
        path.split('.').reduce<unknown>((acc, k) => (acc && typeof acc === 'object' ? (acc as Record<string, unknown>)[k] : undefined), o);
    return {
        __esModule: true,
        getTranslations: async (ns: string) => (key: string) => {
            const v = lookup(lookup(en, ns), key);
            return typeof v === 'string' ? v : key;
        },
    };
});

const redirect = jest.fn((url: string) => {
    throw new Error(`NEXT_REDIRECT ${url}`);
});
jest.mock('next/navigation', () => ({ redirect: (url: string) => redirect(url) }));
jest.mock('@/components/nav/BackAffordance', () => ({ BackAffordance: () => null }));
jest.mock('@/components/layout/PageBreadcrumbs', () => ({ PageBreadcrumbs: () => null }));

let ctx: unknown;
jest.mock('@/app-layer/context', () => ({ getTenantCtx: async () => ctx }));

import { getPermissionsForRole } from '@/lib/permissions';
import AuditorsMovedPage from '@/app/t/[tenantSlug]/(app)/audits/auditors/page';
import en from '../../messages/en.json';

const contextFor = (role: Role, membershipRole: Role = role) => ({
    role,
    membershipRole,
    permissions: {},
    appPermissions: getPermissionsForRole(role),
});

const open = () => AuditorsMovedPage({ params: Promise.resolve({ tenantSlug: 'acme' }) });

beforeEach(() => redirect.mockClear());

it.each(['OWNER', 'ADMIN'] as const)('sends an %s to External auditors, saying the list moved', async (role) => {
    ctx = contextFor(role);
    await expect(open()).rejects.toThrow('NEXT_REDIRECT');
    expect(redirect).toHaveBeenCalledWith('/t/acme/admin/external-auditors?moved=auditors');
});

it.each(['EDITOR', 'READER', 'AUDITOR'] as const)('tells an %s where the list went, without a redirect', async (role) => {
    ctx = contextFor(role);
    render(await open());
    expect(redirect).not.toHaveBeenCalled();
    expect(screen.getByTestId('auditors-moved-notice')).toHaveTextContent(en.audits.auditorsMoved.body);
    expect(document.getElementById('auditors-moved-back')).toHaveAttribute('href', '/t/acme/audits');
});

it('does not send a custom role on an ADMIN base, held by an EDITOR membership, to the admin console', async () => {
    ctx = contextFor('ADMIN', 'EDITOR');
    render(await open());
    expect(redirect).not.toHaveBeenCalled();
    expect(screen.getByTestId('auditors-moved-notice')).toBeInTheDocument();
});

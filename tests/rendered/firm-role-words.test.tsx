/**
 * Infleqt Audit 1c — an audit firm's console names its roles in the firm's
 * words: Partner, Manager, Auditor.
 *
 * - The firm's Members table: each member's role.
 * - The firm's audit log: a role change and the workspace role the
 *   provisioning fan-out wrote.
 * - What the Members page says before a partner or manager becomes an Auditor
 *   or leaves: the clients they own pass to whoever makes the change.
 * - Beside each, the same component under an Inflect Compliance organization
 *   keeps its own words, on the same render path.
 */
import * as React from 'react';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

jest.setTimeout(60_000);

jest.mock('next/navigation', () => ({
    useRouter: () => ({ refresh: jest.fn(), push: jest.fn(), replace: jest.fn(), back: jest.fn(), prefetch: jest.fn() }),
    usePathname: () => '/org/acme/members',
    useSearchParams: () => new URLSearchParams(),
}));
jest.mock('next-intl', () => {
    const en = require('../../messages/en.json') as Record<string, unknown>;
    const resolve = (path: string): unknown =>
        path.split('.').reduce<unknown>(
            (o, k) => (o && typeof o === 'object' ? (o as Record<string, unknown>)[k] : undefined),
            en,
        );
    // Stable per namespace, with `has`, as next-intl's own translator is.
    const cache = new Map<string, unknown>();
    const make = (ns: string) => {
        const t = (key: string, params?: Record<string, unknown>) => {
            const v = resolve(`${ns}.${key}`);
            if (typeof v !== 'string') return key;
            return v.replace(/\{(\w+)(?:,[^}]*\})?\}/g, (m: string, name: string) =>
                params && name in params ? String(params[name]) : m,
            );
        };
        t.has = (key: string) => typeof resolve(`${ns}.${key}`) === 'string';
        t.rich = (key: string, params?: Record<string, unknown>) => t(key, params).replace(/<\/?b>/g, '');
        return t;
    };
    return {
        useTranslations: (ns: string) => {
            if (!cache.has(ns)) cache.set(ns, make(ns));
            return cache.get(ns);
        },
        useLocale: () => 'en',
    };
});

import { OrgProvider } from '@/lib/org-context-provider';
import { getOrgPermissions } from '@/lib/permissions';
import { MembersTable } from '@/app/org/[orgSlug]/(app)/members/MembersTable';
import { AuditLogTable } from '@/app/org/[orgSlug]/(app)/audit/AuditLogTable';

function inOrg(edition: 'AUDIT' | 'COMPLIANCE', node: React.ReactNode) {
    return render(
        <OrgProvider
            value={{
                organizationId: 'org-1',
                orgSlug: 'acme',
                orgName: 'Acme LLP',
                role: 'ORG_OWNER',
                permissions: getOrgPermissions('ORG_OWNER', edition),
                edition,
            }}
        >
            {node}
        </OrgProvider>,
    );
}

const member = (userId: string, role: 'ORG_OWNER' | 'ORG_ADMIN' | 'ORG_READER') => ({
    membershipId: `m-${userId}`,
    userId,
    role,
    joinedAt: '2026-01-01T00:00:00.000Z',
    user: { id: userId, email: `${userId}@example.com`, name: userId },
});

const members = () => (
    <MembersTable
        orgSlug="acme"
        currentUserId="partner"
        viewerRole="ORG_OWNER"
        rows={[member('partner', 'ORG_OWNER'), member('manager', 'ORG_ADMIN'), member('staff', 'ORG_READER')]}
        invites={[]}
    />
);

let n = 0;
const row = (action: string, detailsJson: unknown) => ({
    id: `e-${++n}`,
    occurredAt: '2026-11-01T09:00:00.000Z',
    action,
    actorType: 'USER',
    actor: { id: 'u-1', email: 'partner@example.com', name: 'Pat Partner' },
    target: null,
    detailsJson,
    requestId: null,
    entryHash: 'h',
    previousHash: null,
    version: 1,
});

const auditLog = () => (
    <AuditLogTable
        orgSlug="acme"
        initialRows={
            [
                row('ORG_MEMBER_ROLE_CHANGED', { previousRole: 'ORG_READER', newRole: 'ORG_ADMIN' }),
                row('ORG_ADMIN_PROVISIONED_TO_TENANTS', { tenantCount: 2, role: 'ADMIN' }),
            ] as never
        }
        initialNextCursor={null}
    />
);

describe('the firm’s Members table', () => {
    it('names each role Partner, Manager or Auditor', () => {
        inOrg('AUDIT', members());
        const table = document.getElementById('org-members-table') ?? document.body;
        expect(table.textContent).toContain('Partner');
        expect(table.textContent).toContain('Manager');
        expect(table.textContent).toContain('Auditor');
        expect(table.textContent).not.toContain('Org admin');
    });

    it('an Inflect Compliance organization keeps its own words', () => {
        inOrg('COMPLIANCE', members());
        const table = document.getElementById('org-members-table') ?? document.body;
        expect(table.textContent).toContain('Org admin');
        expect(table.textContent).not.toContain('Manager');
    });
});

describe('before a partner or manager loses their clients', () => {
    it.each([
        ['AUDIT', /access to every client of the firm.*You become the Partner/],
        ['COMPLIANCE', /by other means stays/],
    ] as const)('%s: the page says what becoming a reader, or leaving, does', async (edition, says) => {
        const user = userEvent.setup();
        const view = inOrg(edition, members());
        await user.click(screen.getByTestId('org-member-role-manager'));
        await user.click(await screen.findByTestId('org-change-role-ORG_READER'));
        expect(await screen.findByTestId('org-change-role-demotion-callout')).toHaveTextContent(says);
        view.unmount();

        inOrg(edition, members());
        await user.click(screen.getByTestId('org-member-remove-manager'));
        expect(await screen.findByTestId('org-remove-member-body')).toHaveTextContent(says);
    });

    it.each([
        ['AUDIT', true],
        ['COMPLIANCE', false],
    ] as const)('%s: removing a member who is neither warns only in a firm', async (edition, warns) => {
        const user = userEvent.setup();
        inOrg(edition, members());
        await user.click(screen.getByTestId('org-member-remove-staff'));
        await screen.findByTestId('org-remove-member-body');
        expect(screen.queryByText(/lose access to every client of the firm/) !== null).toBe(warns);
        expect(screen.queryByText(/by other means stays/)).toBeNull();
    });

    it('a refused handover is said in the page’s words', async () => {
        (globalThis as { fetch?: unknown }).fetch = jest.fn(async () => ({
            ok: false,
            status: 409,
            json: async () => ({ error: { message: 'server', details: { reason: 'CLIENT_OWNERSHIP_NEEDS_HANDOVER' } } }),
        }));
        const user = userEvent.setup();
        inOrg('AUDIT', members());
        await user.click(screen.getByTestId('org-member-remove-manager'));
        await user.click(await screen.findByTestId('org-remove-member-confirm'));
        expect(await screen.findByTestId('org-remove-member-error')).toHaveTextContent('clients that cannot pass to you');
        delete (globalThis as { fetch?: unknown }).fetch;
    });
});

describe('the firm’s audit log', () => {
    it('words a role change and the fan-out in the firm’s words', () => {
        inOrg('AUDIT', auditLog());
        expect(screen.getByText('Auditor → Manager')).toBeTruthy();
        expect(document.body.textContent).toMatch(/Manager/);
        expect(document.body.textContent).not.toContain('Org reader');
    });

    it('an Inflect Compliance organization keeps its own words', () => {
        inOrg('COMPLIANCE', auditLog());
        expect(screen.getByText('Org reader → Org admin')).toBeTruthy();
    });
});

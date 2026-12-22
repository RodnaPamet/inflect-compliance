/**
 * THE ORG AUDIT LOG SAYS WHAT EVERY ENTRY IS (#4849).
 *
 *   1. Each of the ten actions the page did not know renders a label and a
 *      summary in words: no missing key, no empty summary, no stored role,
 *      level or status value.
 *   2. An action a newer deploy wrote renders as "Other event".
 *   3. The action filter re-reads the first page with `action=`, and Load
 *      older keeps the filter.
 *   4. A Load older that returns after the filter changed is dropped: its
 *      unfiltered rows are not appended to the filtered list, and its cursor
 *      does not replace the filtered one (#5313).
 */
import * as React from 'react';
import { render, screen, within, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

jest.setTimeout(60_000);

jest.mock('next-intl', () => {
    const en = require('../../messages/en.json') as Record<string, unknown>;
    const resolve = (path: string): unknown =>
        path.split('.').reduce<unknown>(
            (o, k) => (o && typeof o === 'object' ? (o as Record<string, unknown>)[k] : undefined),
            en,
        );
    const PLURAL = /\{(\w+),\s*plural,((?:\s*(?:=\d+|one|other)\s*\{[^{}]*\})+)\s*\}/g;
    const OPTION = /(=\d+|one|other)\s*\{([^{}]*)\}/g;
    const format = (str: string, params?: Record<string, unknown>) =>
        str
            .replace(PLURAL, (block: string, name: string, options: string) => {
                if (!params || !(name in params)) return block;
                const n = Number(params[name]);
                const forms = new Map<string, string>();
                for (const m of options.matchAll(OPTION)) forms.set(m[1], m[2]);
                const body = forms.get(`=${n}`) ?? (n === 1 ? forms.get('one') : undefined) ?? forms.get('other');
                return body === undefined ? block : body.split('#').join(String(n));
            })
            .replace(/\{(\w+)\}/g, (m: string, name: string) => (params && name in params ? String(params[name]) : m));
    const cache = new Map<string, (key: string, params?: Record<string, unknown>) => string>();
    return {
        useTranslations: (ns: string) => {
            if (!cache.has(ns)) {
                cache.set(ns, (key: string, params?: Record<string, unknown>) => {
                    const v = resolve(`${ns}.${key}`);
                    return typeof v === 'string' ? format(v, params) : `MISSING:${key}`;
                });
            }
            return cache.get(ns);
        },
        useLocale: () => 'en',
    };
});
jest.mock('next/navigation', () => ({
    useRouter: () => ({ push: jest.fn(), replace: jest.fn(), refresh: jest.fn(), back: jest.fn(), prefetch: jest.fn() }),
    usePathname: () => '/org/acme/audit',
    useSearchParams: () => new URLSearchParams(),
}));

import { AuditLogTable } from '@/app/org/[orgSlug]/(app)/audit/AuditLogTable';

const actor = { id: 'u-1', email: 'owner@example.com', name: 'Olivia Owner' };
let n = 0;
const row = (action: string, detailsJson: unknown) => ({
    id: `e-${++n}`,
    occurredAt: '2026-11-01T09:00:00.000Z',
    action,
    actorType: 'USER',
    actor,
    target: null,
    detailsJson,
    requestId: null,
    entryHash: 'h',
    previousHash: null,
    version: 1,
});

const NEW_ACTIONS: Array<[string, unknown, string, string]> = [
    ['ORG_INVITE_CREATED', { email: 'new@example.com', role: 'ORG_ADMIN' }, 'Invitation sent', 'new@example.com as Org admin'],
    ['ORG_INVITE_REDEEMED', { role: 'ORG_READER' }, 'Invitation accepted', 'Joined as Org reader'],
    ['ORG_INVITE_REVOKED', { email: 'old@example.com', role: 'ORG_READER' }, 'Invitation revoked', 'old@example.com as Org reader'],
    ['ORG_THREAT_LEVEL_SET', { level: 'ELEVATED' }, 'Threat level set', 'Level: Elevated'],
    ['ORG_MATURITY_RATING_SET', { domain: 'PROTECT', level: 'DEFINED' }, 'Maturity rated', 'Protect: 3 · Defined'],
    ['ORG_INITIATIVE_CREATED', { title: 'Roll out MFA' }, 'Initiative created', 'Roll out MFA'],
    ['ORG_INITIATIVE_STATUS_CHANGED', { from: 'PLANNED', to: 'IN_PROGRESS' }, 'Initiative status changed', 'Planned → In progress'],
    ['ORG_AUTHZ_DENIED', { reason: 'OWNER_MEMBERSHIP_NEEDS_OWNER' }, 'Access refused', "Tried to change an owner's membership without being an owner"],
    ['ORG_TENANT_DELETED', { name: 'Acme EU', slug: 'acme-eu', revokedMemberships: 4 }, 'Workspace deleted', 'Acme EU (acme-eu) · 4 memberships ended'],
    ['ORG_AGENT_SWITCHES_CHANGED', { changes: { agentProfiles: { before: true, after: false } } }, 'Agent features changed', 'Agent profiles: on → off'],
    ['ORG_AGENT_TURN_CAPS_CHANGED', { changes: { delegationsPerTurn: { before: 3, after: 1 }, toolCallsPerTurn: { before: 1, after: 2 } } }, 'Per-turn limits changed', 'Delegations per turn: 3 → 1; Tool calls per turn: 1 → 2'],
    // Owner decision 2026-11-27: an evaluation nightly switched, and an owner
    // of a non-operator organization refused.
    ['ORG_EVAL_NIGHTLY_SWITCHED', { nightly: 'ragas', before: false, after: true }, 'Evaluation switched', 'Ragas: off → on'],
    ['ORG_AUTHZ_DENIED', { reason: 'EVALS_SWITCH_NOT_OPERATOR_ORG', orgRole: 'ORG_OWNER', nightly: 'garak' }, 'Access refused', "Tried to switch an evaluation outside the platform operator's organization"],
];

afterEach(() => {
    delete (globalThis as { fetch?: unknown }).fetch;
});

describe('the org audit log — an invite row written since #5950', () => {
    // The row names the invite, never its address; the read resolves the
    // invite and hands the address as `invitee`. A row the read could not
    // resolve (the invite is gone) shows a dash, never an id-shaped guess.
    it('shows the invitee the read resolved, and a dash when it resolved none', () => {
        render(
            <AuditLogTable
                orgSlug="acme"
                initialRows={[
                    { ...row('ORG_INVITE_CREATED', { inviteId: 'inv-1', role: 'ORG_ADMIN' }), invitee: { email: 'resolved@example.com' } },
                    { ...row('ORG_INVITE_REVOKED', { inviteId: 'inv-2', role: 'ORG_READER' }), invitee: null },
                ] as never}
                initialNextCursor={null}
            />,
        );
        expect(screen.getByText('resolved@example.com as Org admin')).toBeInTheDocument();
        expect(screen.getByText('— as Org reader')).toBeInTheDocument();
    });

    // A person the read could not decrypt is named by id. One whose name only
    // begins "v2:" is not one of those.
    it('hides an undecrypted name and shows one that only begins like it', () => {
        const people = [
            { id: 'u-typed', name: 'v2: Vera', email: 'vera@example.com' },
            { id: 'u-sealed', name: `v2:${'A'.repeat(48)}`, email: `v1:${'B'.repeat(48)}` },
        ];
        render(
            <AuditLogTable
                orgSlug="acme"
                initialRows={people.map((p) => ({ ...row('ORG_THREAT_LEVEL_SET', { level: 'ELEVATED' }), actor: p })) as never}
                initialNextCursor={null}
            />,
        );
        expect(screen.getByText('v2: Vera (vera@example.com)')).toBeInTheDocument();
        expect(document.body.textContent).toContain('u-sealed');
        expect(document.body.textContent).not.toMatch(/A{48}|B{48}/);
    });
});

describe('the org audit log', () => {
    it('labels and summarizes every action it used not to know, in words', () => {
        render(<AuditLogTable orgSlug="acme" initialRows={NEW_ACTIONS.map(([a, d]) => row(a, d)) as never} initialNextCursor={null} />);
        const table = document.body;
        for (const [, , label, summary] of NEW_ACTIONS) {
            expect(within(table).getAllByText(label).length).toBeGreaterThan(0);
            expect(within(table).getByText(summary)).toBeInTheDocument();
        }
        expect(table.textContent ?? '').not.toMatch(/MISSING:|ORG_(ADMIN|READER|OWNER)|ELEVATED|IN_PROGRESS/);
    });

    it('says role changes in words', () => {
        render(
            <AuditLogTable
                orgSlug="acme"
                initialRows={[row('ORG_MEMBER_ROLE_CHANGED', { previousRole: 'ORG_READER', newRole: 'ORG_ADMIN' })] as never}
                initialNextCursor={null}
            />,
        );
        expect(screen.getByText('Org reader → Org admin')).toBeInTheDocument();
    });

    it('names an action this build does not know as "Other event"', () => {
        render(<AuditLogTable orgSlug="acme" initialRows={[row('ORG_SOMETHING_NEW', {})] as never} initialNextCursor={null} />);
        expect(screen.getByText('Other event')).toBeInTheDocument();
    });

    it('filters by action through the API, and Load older keeps the filter', async () => {
        const user = userEvent.setup();
        const urls: string[] = [];
        (globalThis as { fetch?: unknown }).fetch = jest.fn(async (url: string) => {
            urls.push(url);
            const page = urls.length === 1
                ? { rows: [row('ORG_INVITE_CREATED', { email: 'a@example.com', role: 'ORG_ADMIN' })], nextCursor: 'c2' }
                : { rows: [row('ORG_INVITE_CREATED', { email: 'b@example.com', role: 'ORG_READER' })], nextCursor: null };
            return { ok: true, status: 200, json: async () => page };
        }) as unknown as typeof fetch;

        render(<AuditLogTable orgSlug="acme" initialRows={[row('ORG_MEMBER_ADDED', { role: 'ORG_READER' })] as never} initialNextCursor={null} />);
        await user.click(screen.getByRole('combobox', { name: 'Filter by action' }));
        await user.click(await screen.findByRole('option', { name: 'Invitation sent' }));

        await waitFor(() => expect(screen.getByText('a@example.com as Org admin')).toBeInTheDocument());
        expect(screen.queryByText('Role: Org reader')).toBeNull();
        expect(urls[0]).toBe('/api/org/acme/audit-log?limit=20&action=ORG_INVITE_CREATED');

        await user.click(screen.getByTestId('org-audit-load-more'));
        await waitFor(() => expect(screen.getByText('b@example.com as Org reader')).toBeInTheDocument());
        expect(urls[1]).toBe('/api/org/acme/audit-log?limit=20&cursor=c2&action=ORG_INVITE_CREATED');
    });

    it('drops a Load older that returns after the filter changed (#5313)', async () => {
        const user = userEvent.setup();
        const urls: string[] = [];
        let releaseOlder: (() => void) | null = null;
        (globalThis as { fetch?: unknown }).fetch = jest.fn((url: string) => {
            urls.push(url);
            if (url.includes('cursor=c1')) {
                // The unfiltered 'Load older' — held until the filter has
                // already been changed and answered.
                return new Promise((resolve) => {
                    releaseOlder = () =>
                        resolve({
                            ok: true,
                            status: 200,
                            json: async () => ({
                                rows: [row('ORG_MEMBER_ADDED', { role: 'ORG_ADMIN' })],
                                nextCursor: 'stale-cursor',
                            }),
                        });
                });
            }
            return Promise.resolve({
                ok: true,
                status: 200,
                json: async () => ({
                    rows: [row('ORG_INVITE_CREATED', { email: 'f@example.com', role: 'ORG_READER' })],
                    nextCursor: 'filtered-c2',
                }),
            });
        }) as unknown as typeof fetch;

        render(<AuditLogTable orgSlug="acme" initialRows={[row('ORG_MEMBER_ADDED', { role: 'ORG_READER' })] as never} initialNextCursor="c1" />);
        await user.click(screen.getByTestId('org-audit-load-more'));
        await user.click(screen.getByRole('combobox', { name: 'Filter by action' }));
        await user.click(await screen.findByRole('option', { name: 'Invitation sent' }));
        await waitFor(() => expect(screen.getByText('f@example.com as Org reader')).toBeInTheDocument());

        // Now the stale unfiltered page arrives.
        expect(releaseOlder).not.toBeNull();
        releaseOlder!();
        await new Promise((r) => setTimeout(r, 20));
        expect(screen.queryByText('Role: Org admin')).toBeNull();

        // And Load older continues the FILTERED stream.
        await user.click(screen.getByTestId('org-audit-load-more'));
        await waitFor(() => expect(urls.length).toBe(3));
        expect(urls[2]).toBe('/api/org/acme/audit-log?limit=20&cursor=filtered-c2&action=ORG_INVITE_CREATED');
    });
});

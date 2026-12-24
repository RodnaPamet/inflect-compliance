/**
 * A page for the PM timeline's rendered tests (Islestone module A15;
 * Islestone's `work-items-harness.tsx`, same licensor, cut to what they use):
 * a fresh SWR cache, the view configuration (one team, one project, one type),
 * a toaster, and a `fetch` routed by method and path that records every
 * request, so a test can assert what was sent (`If-Match`, bodies) and answer
 * each route as the API would.
 */
import { render, type RenderResult } from '@testing-library/react';
import type { ReactNode } from 'react';
import { Toaster } from 'sonner';
import { SWRConfig } from 'swr';

import { WorkConfigProvider } from '@/components/pm/work-items/data/use-work-config';
import type { WorkItemAffordances, WorkItemRow, WorkItemViewConfig } from '@/lib/pm/work-items/types';

const API = '/api/t/acme/pm';
export const TEAM = 'team-1';
export const PROJECT = 'proj-1';

export const CONFIG: WorkItemViewConfig = {
    projects: [{ id: PROJECT, teamId: TEAM, name: 'Website', keyPrefix: 'WEB', archived: false }],
    teams: [{ id: TEAM, name: 'Core' }],
    states: [
        { id: 'st-todo', teamId: TEAM, name: 'Todo', category: 'UNSTARTED', isDefault: true },
        { id: 'st-done', teamId: TEAM, name: 'Done', category: 'DONE', isDefault: false },
    ],
    types: [{ id: 'type-1', name: 'Task', icon: null, color: null }],
    labels: [],
    customFields: [],
    cycles: [],
    milestones: [],
    fieldSetEntries: [],
};
const ALL: WorkItemAffordances = { create: true, edit: true, assign: true, comment: true, delete: true, manageCustomFields: false };

export function row(n: number, over: Partial<WorkItemRow> = {}): WorkItemRow {
    return {
        id: `wi-${n}`, key: `WEB-${n}`, number: n, title: `Item ${n}`, projectId: PROJECT, teamId: TEAM, typeId: 'type-1',
        stateId: 'st-todo', stateCategory: 'UNSTARTED', priority: 'NONE', assigneeId: null, createdByUserId: 'u-ana', parentId: null, cycleId: null, milestoneId: null,
        sortKey: `a${n}`, startDate: null, dueDate: null, version: 1, labelIds: [],
        createdAt: '2026-11-01T10:00:00.000Z', updatedAt: '2026-11-01T10:00:00.000Z',
        ...over,
    };
}

export interface Recorded {
    method: string;
    /** The path under `/api/t/acme/pm`. */
    path: string;
    search: URLSearchParams;
    body: unknown;
    ifMatch: string | null;
}

type Answer = { status?: number; body?: unknown };
/** An answer, or one worked out from the request. */
export type Reply = Answer | ((call: Recorded) => Answer);

/** A routing `fetch`: `routes['GET /work-items/timeline']` answers by method and path (search ignored). */
export function installFetch(routes: Record<string, Reply>): { calls: Recorded[] } {
    const calls: Recorded[] = [];
    const fn = async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = new URL(String(input), 'http://localhost');
        const method = (init?.method ?? 'GET').toUpperCase();
        const path = url.pathname.startsWith(API) ? url.pathname.slice(API.length) : url.pathname;
        const headers = (init?.headers ?? {}) as Record<string, string>;
        const call: Recorded = {
            method,
            path,
            search: url.searchParams,
            body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined,
            ifMatch: headers['If-Match'] ?? null,
        };
        calls.push(call);
        const reply = routes[`${method} ${path}`];
        const answer = typeof reply === 'function' ? reply(call) : reply;
        const status = answer?.status ?? (answer ? 200 : 404);
        const body = answer?.body ?? { error: { code: 'NOT_FOUND', message: 'Not found' } };
        // jsdom has no `Response`: a minimal one with what the clients read.
        return { ok: status >= 200 && status < 300, status, url: url.toString(), json: async () => body, text: async () => JSON.stringify(body), headers: { get: () => null } };
    };
    global.fetch = fn as unknown as typeof fetch;
    return { calls };
}

export function renderTimeline(ui: ReactNode): RenderResult {
    return render(
        <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
            <WorkConfigProvider config={CONFIG} affordances={ALL}>
                <main>{ui}</main>
            </WorkConfigProvider>
            <Toaster />
        </SWRConfig>,
    );
}

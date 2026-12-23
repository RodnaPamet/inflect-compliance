/**
 * The Memory page opens only where its own reads are admitted, and says what
 * the workspace's switch is. The sheet reads under `/api/t/:slug/admin/`, which
 * the edge admits by the BUILT-IN membership role: a custom role granting the
 * memory keys to an Editor used to open a page whose every row answered 403.
 */
import type { RequestContext } from '@/app-layer/types';
import { makeRequestContext } from '../helpers/make-context';

const getTenantCtxMock = jest.fn();
const sessionMock = jest.fn();
const indexMock = jest.fn();
const settingsMock = jest.fn();
jest.mock('next-auth', () => ({ getServerSession: (...a: unknown[]) => sessionMock(...a) }));
jest.mock('@/auth', () => ({ authOptions: {} }));
jest.mock('next-intl/server', () => ({ getTranslations: async () => (k: string) => k }));
jest.mock('@/app-layer/context', () => ({ getTenantCtx: (...a: unknown[]) => getTenantCtxMock(...a) }));
jest.mock('@/app-layer/usecases/agent-memory', () => ({ listAgentsWithMemories: (...a: unknown[]) => indexMock(...a) }));
jest.mock('@/app-layer/usecases/agent-oversight-settings', () => ({
    oversightReadsFor: async () => ({ decisions: true, receipts: true, quarantine: true }),
    readAgentOversightSettings: (...a: unknown[]) => settingsMock(...a),
}));
jest.mock('@/app/t/[tenantSlug]/(app)/agents/memory/MemoryClient', () => ({ MemoryClient: () => null }));

import AgentMemoryPage from '@/app/t/[tenantSlug]/(app)/agents/memory/page';
import { MemoryClient } from '@/app/t/[tenantSlug]/(app)/agents/memory/MemoryClient';

function signedInAs(membershipRole: string, keys: { view: boolean; manage: boolean }) {
    const base = makeRequestContext('ADMIN');
    const ctx: RequestContext = {
        ...base,
        appPermissions: { ...base.appPermissions, agent_memory: { recall: true, ...keys } },
    };
    getTenantCtxMock.mockResolvedValue(ctx);
    sessionMock.mockResolvedValue({
        user: { role: membershipRole, memberships: [{ slug: 'acme', role: membershipRole, tenantId: 't-1' }] },
    });
}

const page = () => AgentMemoryPage({ params: Promise.resolve({ tenantSlug: 'acme' }) });

beforeEach(() => {
    jest.clearAllMocks();
    indexMock.mockResolvedValue({ agents: [], truncated: false });
    settingsMock.mockResolvedValue({ agentMemoryEnabled: false });
});

it.each(['EDITOR', 'READER', 'AUDITOR'])('both keys on an %s membership: refused, and nothing is read', async (role) => {
    signedInAs(role, { view: true, manage: true });
    expect((await page()).type).not.toBe(MemoryClient);
    expect(indexMock).not.toHaveBeenCalled();
});

it.each(['OWNER', 'ADMIN', 'AI_ADMIN'])('both keys on an %s membership: opens, with the delete controls', async (role) => {
    signedInAs(role, { view: true, manage: true });
    const el = await page();
    expect(el.type).toBe(MemoryClient);
    expect(el.props).toMatchObject({ canManage: true });
});

it('the read key alone offers no delete, and no key opens nothing', async () => {
    signedInAs('ADMIN', { view: true, manage: false });
    expect((await page()).props).toMatchObject({ canManage: false });
    signedInAs('ADMIN', { view: false, manage: false });
    expect((await page()).type).not.toBe(MemoryClient);
});

it.each([true, false])('hands the page the owner’s switch (%s)', async (agentMemoryEnabled) => {
    settingsMock.mockResolvedValue({ agentMemoryEnabled });
    signedInAs('ADMIN', { view: true, manage: true });
    expect((await page()).props).toMatchObject({ memoryEnabled: agentMemoryEnabled });
});

/**
 * THE AGENT DETAIL PAGE FOR A READER HOLDING ONLY THE INVENTORY VIEW KEY (#3710).
 *
 * The page renders for the inventory read (the view key, or the register key),
 * so a tab may no longer assume the register key. The shell disables every tab
 * whose own GET is gated on that key, and offers no write: an AUDITOR opens the
 * agent's row and its runs, and is never handed a control the server refuses.
 */
import * as React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

// Mounting the register mounts the table, the filter system and the create
// modal's form stack, which is slow on a loaded machine. Nothing here is about
// speed.
jest.setTimeout(180_000);

// next-intl is ESM (jest cannot parse it); resolve real en.json values. `make`
// is memoised per namespace so the column `useMemo([t])` stays stable.
jest.mock('next-intl', () => {
    const en = require('../../messages/en.json') as Record<string, Record<string, unknown>>;
    const walk = (root: unknown, dotted: string): unknown =>
        dotted.split('.').reduce<unknown>(
            (o, k) => (o && typeof o === 'object' ? (o as Record<string, unknown>)[k] : undefined),
            root,
        );
    const cache = new Map<string, (key: string, params?: Record<string, unknown>) => string>();
    const make = (ns: string) => {
        const hit = cache.get(ns);
        if (hit) return hit;
        const t = (key: string, params?: Record<string, unknown>) => {
            let v = walk(walk(en, ns), key);
            if (typeof v !== 'string') return key;
            if (params)
                for (const [p, val] of Object.entries(params))
                    v = (v as string).replace(new RegExp('\\{' + p + '\\}', 'g'), String(val));
            return v as string;
        };
        cache.set(ns, t);
        return t;
    };
    return { useTranslations: (ns: string) => make(ns), useLocale: () => 'en' };
});

const mockRouterRefresh = jest.fn();
jest.mock('next/navigation', () => ({
    useParams: () => ({ tenantSlug: 'acme' }),
    useRouter: () => ({
        push: jest.fn(),
        replace: jest.fn(),
        back: jest.fn(),
        forward: jest.fn(),
        refresh: mockRouterRefresh,
        prefetch: jest.fn(),
    }),
    usePathname: () => '/t/acme/agents/agent-1',
    useSearchParams: () => new URLSearchParams(),
}));

// The detail shell's tabs and actions fetch on mount. None of them is under
// test: the claim is about the header's meta strip, which the shell computes
// from its `agent` prop alone.
jest.mock('@/app/t/[tenantSlug]/(app)/agents/[agentId]/tabs/OverviewTab', () => ({ OverviewTab: () => null }));
jest.mock('@/app/t/[tenantSlug]/(app)/agents/[agentId]/tabs/ServicePrincipalLinkCard', () => ({ ServicePrincipalLinkCard: () => null }));
jest.mock('@/app/t/[tenantSlug]/(app)/agents/[agentId]/tabs/Agent365IdentityCard', () => ({ Agent365IdentityCard: () => null }));
jest.mock('@/app/t/[tenantSlug]/(app)/agents/[agentId]/tabs/BehaviourFingerprintCard', () => ({ BehaviourFingerprintCard: () => null }));
jest.mock('@/app/t/[tenantSlug]/(app)/agents/[agentId]/tabs/SpendingAuthorityCard', () => ({ SpendingAuthorityCard: () => null }));
jest.mock('@/app/t/[tenantSlug]/(app)/agents/[agentId]/tabs/RiskAssessmentTab', () => ({ RiskAssessmentTab: () => null }));
jest.mock('@/app/t/[tenantSlug]/(app)/agents/[agentId]/tabs/PolicyCardTab', () => ({ PolicyCardTab: () => null }));
jest.mock('@/app/t/[tenantSlug]/(app)/agents/[agentId]/tabs/ToolsTab', () => ({ ToolsTab: () => null }));
jest.mock('@/app/t/[tenantSlug]/(app)/agents/[agentId]/tabs/CoverageTab', () => ({ CoverageTab: () => null }));
jest.mock('@/app/t/[tenantSlug]/(app)/agents/[agentId]/tabs/SkillsTab', () => ({ SkillsTab: () => null }));
jest.mock('@/app/t/[tenantSlug]/(app)/agents/[agentId]/tabs/BehaviourTab', () => ({ BehaviourTab: () => null }));
jest.mock('@/app/t/[tenantSlug]/(app)/agents/[agentId]/tabs/RunsTab', () => ({ RunsTab: () => null }));
jest.mock('@/app/t/[tenantSlug]/(app)/agents/[agentId]/tabs/CircuitBreakerTab', () => ({ CircuitBreakerTab: () => null }));
jest.mock('@/app/t/[tenantSlug]/(app)/agents/[agentId]/AgentKillSwitchAction', () => ({
    AgentKillSwitchAction: () => null,
    AgentKillSwitchBanner: () => null,
}));
jest.mock('@/app/t/[tenantSlug]/(app)/agents/[agentId]/AgentAmendModal', () => ({ AgentAmendModal: () => null }));

// The modal's own PATCH is covered in agent-amend-owner-readonly; here only
// what the detail shell does once the modal says the amend was saved.
jest.mock('@/app/t/[tenantSlug]/(app)/agents/[agentId]/AgentAmendModal', () => ({
    AgentAmendModal: ({ onAmended }: { onAmended: () => void }) => (
        <button type="button" data-testid="stub-amended" onClick={onAmended}>
            amended
        </button>
    ),
}));
import { AgentDetailClient, type AgentDetailPermissions } from '@/app/t/[tenantSlug]/(app)/agents/[agentId]/AgentDetailClient';
import { agentDetailGroupOf, type AgentDetailTabKey } from '@/app/t/[tenantSlug]/(app)/agents/[agentId]/agent-detail-tabs';

const AGENT = {
    id: 'agent-1',
    name: 'Agent one',
    status: 'ACTIVE',
    autonomyLevel: 2,
    dataAccessScope: 'READ_TENANT_DATA',
    reversibility: 'COMPENSABLE',
    provenance: 'FIRST_PARTY',
    riskTier: 'MODERATE',
    aiActRiskTier: 'HIGH',
    description: null,
    modelRef: null,
    ownerUserId: 'user-1',
    vendorId: null,
    registrationEnforced: true,
};

const VIEW_ONLY: AgentDetailPermissions = {
    canReadRegistry: false,
    canManageRegistry: false,
    canEditPolicyCard: false,
    canGrantTools: false,
    canKill: false,
    canCloseBreaker: false,
};

function renderWith(perms: AgentDetailPermissions, profilesEnabled?: boolean) {
    return render(
        <AgentDetailClient tenantSlug="acme" agent={AGENT} perms={perms} owners={[]} vendors={[]} profilesEnabled={profilesEnabled} />,
    );
}

const byId = (id: string) => document.getElementById(id) as HTMLButtonElement | null;

/**
 * A SECTION's tab (#5898): the nine sections sit in four group tabs, and a
 * group's section tabs render while the group is open. Open the section's
 * group (when the reader may) and read the section's own tab; a closed group
 * means every section in it is closed. Overview is its own group.
 */
const tab = (key: AgentDetailTabKey): { disabled: boolean } | null => {
    const group = agentDetailGroupOf(key);
    const groupTab = byId(`tab-${group}`);
    if (!groupTab) return null;
    if (group === key) return groupTab;
    if (groupTab.disabled) {
        // Present in the page's section list at all? Behaviour may not be.
        return { disabled: true };
    }
    fireEvent.click(groupTab);
    return byId(`tab-${key}`);
};

describe('a view-key-only reader', () => {
    it('opens Overview and Runs, and finds every register-key tab disabled', () => {
        renderWith(VIEW_ONLY);
        const disabled = (['overview', 'risk', 'policy', 'tools', 'skills', 'coverage', 'runs', 'breaker'] as const).filter(
            (k) => tab(k)?.disabled,
        );
        expect(disabled).toEqual(['risk', 'policy', 'tools', 'skills', 'coverage', 'breaker']);
    });

    it('is offered no amend action', () => {
        renderWith(VIEW_ONLY);
        expect(screen.queryByTestId('agent-amend-action')).toBeNull();
    });

    it('is told why the greyed tabs are closed (#4937)', () => {
        renderWith(VIEW_ONLY);
        const notice = screen.getByTestId('agent-tabs-view-only-notice');
        const DETAIL = (require('../../messages/en.json') as { admin: { agentDetail: Record<string, string> } }).admin
            .agentDetail;
        expect(notice).toHaveTextContent(DETAIL.viewOnlyTabs);
    });

    it('Tools opens for a holder of the tool-exposure key without the register key — the grants are theirs', () => {
        renderWith({ ...VIEW_ONLY, canGrantTools: true });
        expect(tab('tools')?.disabled).toBe(false);
        expect(tab('risk')?.disabled).toBe(true);
    });

    it('the paired positive: a register-key holder has every tab the narrow keys do not close', () => {
        renderWith({ ...VIEW_ONLY, canReadRegistry: true, canManageRegistry: true });
        const disabled = (['overview', 'risk', 'policy', 'tools', 'skills', 'coverage', 'runs', 'breaker'] as const).filter(
            (k) => tab(k)?.disabled,
        );
        expect(disabled).toEqual(['policy']);
        expect(screen.getByTestId('agent-amend-action')).toBeTruthy();
        expect(screen.queryByTestId('agent-tabs-view-only-notice')).toBeNull();
    });
});

// The Runs tab reads `GET /agent-runs`, which takes the runs page's gate
// (`admin.view` OR the view key) rather than this page's inventory read. The one
// reader they disagree about — a custom role holding the register key and
// neither of those — finds the tab disabled rather than opened and refused.
describe('the Runs tab', () => {
    it('is disabled for a register-key holder the runs route refuses', () => {
        renderWith({ ...VIEW_ONLY, canReadRegistry: true, canReadRuns: false });
        expect(tab('runs')?.disabled).toBe(true);
        expect(tab('risk')?.disabled).toBe(false);
    });

    it('is open when the runs route admits the reader, and when the flag is not threaded', () => {
        renderWith({ ...VIEW_ONLY, canReadRuns: true });
        expect(tab('runs')?.disabled).toBe(false);
        cleanup();
        renderWith(VIEW_ONLY);
        expect(tab('runs')?.disabled).toBe(false);
    });
});

// Step 1b (#4144): the Behaviour tab exists only while AGENT_PROFILES is on, and
// its read takes the register key, so a view-key reader finds it disabled.
describe('the Behaviour tab', () => {
    it('is absent while agent profiles are off', () => {
        renderWith({ ...VIEW_ONLY, canReadRegistry: true, canManageRegistry: true });
        expect(tab('behaviour')).toBeNull();
    });

    it('is disabled for a view-key reader and open to a register-key holder', () => {
        renderWith(VIEW_ONLY, true);
        expect(tab('behaviour')?.disabled).toBe(true);
        cleanup();
        renderWith({ ...VIEW_ONLY, canReadRegistry: true }, true);
        expect(tab('behaviour')?.disabled).toBe(false);
    });
});

// The header, meta strip and the amend form's seed are SERVER-rendered from the
// `agent` prop, so re-keying the tabs leaves them showing the pre-amend values.
describe('a saved amend re-renders the route (#5152)', () => {
    it('asks the router to refresh once the modal reports the amend', async () => {
        renderWith({ ...VIEW_ONLY, canReadRegistry: true, canManageRegistry: true });
        fireEvent.click(screen.getByTestId('agent-amend-action'));
        fireEvent.click(await screen.findByTestId('stub-amended'));
        await waitFor(() => expect(mockRouterRefresh).toHaveBeenCalledTimes(1));
    });
});

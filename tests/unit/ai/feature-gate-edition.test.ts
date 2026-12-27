/**
 * Infleqt Audit has no AI features (owner decision 2026-12-10, roadmap 0d).
 *
 * The edition gate refuses every AI route for an audit-edition workspace; the
 * AI feature gate refuses again, so an AI usecase reached from a section the
 * edition keeps (risks, say) is refused too. The edition is read with the
 * workspace's AI switches, and from the workspace row when it has no settings
 * row — the case a read of the settings row alone would let through.
 */
import type { RequestContext } from '@/app-layer/types';

const settingsFindUnique = jest.fn();
const tenantFindUnique = jest.fn();

jest.mock('@/lib/db-context', () => ({
    runInTenantContext: async (_ctx: unknown, fn: (db: unknown) => unknown) =>
        fn({
            tenantSecuritySettings: { findUnique: settingsFindUnique },
            tenant: { findUnique: tenantFindUnique },
        }),
}));
jest.mock('@/lib/observability/logger', () => {
    const actual = jest.requireActual('@/lib/observability/logger');
    return { ...actual, logger: { ...actual.logger, warn: jest.fn() } };
});

const ctx = {
    userId: 'u1',
    tenantId: 't1',
    requestId: 'r1',
    role: 'ADMIN',
    permissions: { canRead: true, canWrite: true, canAdmin: true, canAudit: true, canExport: true },
    // The assistant asks for the key to the controls beside the write tier (6.4d).
    appPermissions: { controls: { view: true } },
} as unknown as RequestContext;

function loadGate() {
    const env = {
        AI_RISK_ENABLED: 'true',
        AI_RISK_SUGGESTIONS_ENABLED: 'true',
        AI_ASSISTANT_ENABLED: 'true',
        AI_QUESTIONNAIRE_ENABLED: 'true',
    };
    const saved: Record<string, string | undefined> = {};
    for (const [k, v] of Object.entries(env)) {
        saved[k] = process.env[k];
        process.env[k] = v;
    }
    let mod!: typeof import('@/app-layer/ai/risk-assessment/feature-gate');
    jest.isolateModules(() => {
        mod = require('@/app-layer/ai/risk-assessment/feature-gate');
    });
    for (const [k, v] of Object.entries(saved)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
    }
    return mod;
}

const ALL_ON = { aiEnabled: true, aiRiskSuggestionsEnabled: true, aiAssistantEnabled: true, aiQuestionnaireEnabled: true };

beforeEach(() => {
    settingsFindUnique.mockReset();
    tenantFindUnique.mockReset();
});

describe('the AI gate refuses an Infleqt Audit workspace', () => {
    it('refuses with its own code even when every switch is on', async () => {
        settingsFindUnique.mockResolvedValue({ ...ALL_ON, tenant: { organization: { productEdition: 'AUDIT' } } });
        const gate = loadGate();
        for (const feature of ['risk', 'assistant', 'questionnaire'] as const) {
            const result = await gate.checkFeatureGateWithPlan(ctx, feature);
            expect(result).toMatchObject({ allowed: false, code: gate.AI_GATE_REFUSAL.NOT_IN_EDITION });
        }
        await expect(gate.enforceFeatureGate(ctx, 'risk')).rejects.toMatchObject({
            details: { reason: 'AI_NOT_IN_EDITION' },
        });
    });

    it('asks the settings read for the edition, in the same read', async () => {
        settingsFindUnique.mockResolvedValue({ ...ALL_ON, tenant: { organization: { productEdition: 'AUDIT' } } });
        await loadGate().checkFeatureGateWithPlan(ctx, 'risk');
        const select = settingsFindUnique.mock.calls[0][0].select;
        expect(select.tenant).toEqual({ select: { organization: { select: { productEdition: true } } } });
        expect(tenantFindUnique).not.toHaveBeenCalled();
    });

    it('refuses an audit workspace that has never saved its AI settings', async () => {
        settingsFindUnique.mockResolvedValue(null);
        tenantFindUnique.mockResolvedValue({ organization: { productEdition: 'AUDIT' } });
        const result = await loadGate().checkFeatureGateWithPlan(ctx, 'assistant');
        expect(result).toMatchObject({ allowed: false, code: 'AI_NOT_IN_EDITION' });
        expect(tenantFindUnique).toHaveBeenCalledWith(expect.objectContaining({ where: { id: 't1' } }));
    });

    it('refuses when the workspace read fails, as every unreadable gate read does', async () => {
        settingsFindUnique.mockResolvedValue(null);
        tenantFindUnique.mockRejectedValue(new Error('connection terminated'));
        const result = await loadGate().checkFeatureGateWithPlan(ctx, 'risk');
        expect(result).toMatchObject({ allowed: false, code: 'AI_AVAILABILITY_UNCONFIRMED' });
    });
});

describe('Inflect Compliance is unchanged', () => {
    it('allows a workspace in a Compliance organization', async () => {
        settingsFindUnique.mockResolvedValue({ ...ALL_ON, tenant: { organization: { productEdition: 'COMPLIANCE' } } });
        await expect(loadGate().checkFeatureGateWithPlan(ctx, 'risk')).resolves.toEqual({ allowed: true });
    });

    it('allows a workspace with no organization, with or without a settings row', async () => {
        settingsFindUnique.mockResolvedValue({ ...ALL_ON, tenant: { organization: null } });
        await expect(loadGate().checkFeatureGateWithPlan(ctx, 'risk')).resolves.toEqual({ allowed: true });
        settingsFindUnique.mockResolvedValue(null);
        tenantFindUnique.mockResolvedValue({ organization: null });
        await expect(loadGate().checkFeatureGateWithPlan(ctx, 'risk')).resolves.toEqual({ allowed: true });
    });

    it('still refuses a Compliance workspace that turned AI off', async () => {
        settingsFindUnique.mockResolvedValue({ ...ALL_ON, aiEnabled: false, tenant: { organization: null } });
        const result = await loadGate().checkFeatureGateWithPlan(ctx, 'risk');
        expect(result).toMatchObject({ allowed: false, code: 'AI_TURNED_OFF_FOR_WORKSPACE' });
    });
});

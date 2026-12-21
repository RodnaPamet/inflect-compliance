/**
 * AGENT CODE EXECUTION, STEP 4 — THE KEYS, the parts with no database
 * (`docs/agent-code-execution-design.md`, "Who may use it: four keys and a
 * brake").
 *
 *   1. `run_code` in the catalogue: a READ tool (owner decision 2026-12-20),
 *      grantable and permittable, never served at `/api/mcp`, never the
 *      auditor's, reaching tenant data.
 *   2. The switch: three states of the operator's variable against the
 *      workspace owner's toggle, read through the one reader.
 *   3. `RUNS_CODE`: classified for every engine, and admission refuses a
 *      version naming `run_code` on an engine whose entry is false.
 *   4. The connect wizard: a run-bound grant is in no key scope or tool list.
 *   5. A withheld `run_code` is named in the empty-catalogue sentence.
 */
const envState: Record<string, string | undefined> = {};
jest.mock('@/env', () => ({
    env: new Proxy({}, { get: (_t, key) => (typeof key === 'string' ? envState[key] : undefined) }),
}));
const findFirst = jest.fn();
jest.mock('@/lib/prisma', () => ({
    __esModule: true,
    default: { tenantSecuritySettings: { findFirst: (...a: unknown[]) => findFirst(...a) } },
}));

import { AGENT_DRIVERS } from '@/lib/agentic/agent-driver';
import { namesRunCode, runsCode, runsProfiles } from '@/lib/agentic/agent-profile';
import { resolveCodeExecutionSwitch, resolveWorkspaceAgentSwitch } from '@/lib/agentic/agent-switches';
import { codeExecutionDecisionFor, codeExecutionDeployment } from '@/lib/agentic/agent-switches-policy';
import { AUDITOR_TOOL_REMIT } from '@/lib/agentic/audit-procedure-library';
import { RUN_CODE_TOOL_NAME } from '@/lib/agentic/code-execution/run-code-tool';
import { CODE_EXECUTION_OFF, codeExecutionOffError } from '@/lib/agentic/code-execution/switch';
import {
    connectKeyScopes,
    managedAgentConfig,
    runBoundGrants,
    sdkAllowedTools,
    unscopedGrants,
} from '@/lib/agentic/connect-wizard';
import { emptyCatalogueMessage } from '@/lib/agentic/empty-catalogue-message';
import { withholdingReasonForTool } from '@/lib/agentic/policy-card-evaluation';
import {
    MCP_RUN_BOUND_TOOL_NAMES,
    MCP_TOOL_KEY_SCOPE,
    MCP_TOOL_NAMES,
    isGrantableAgentTool,
    isKnownMcpTool,
    isRunBoundTool,
    mcpToolCapabilityClass,
} from '@/lib/mcp/tool-catalogue';
import { baseDataScopeForTool } from '@/lib/mcp/tool-data-scope';
import { assertEngineRunsProfiles } from '@/app-layer/usecases/agent-profile-runs';
import type { ProfileRunSpec } from '@/lib/agentic/workflow-types';

beforeEach(() => {
    for (const k of Object.keys(envState)) delete envState[k];
    findFirst.mockReset();
});

describe('1. run_code in the catalogue', () => {
    it('is a run-bound tool, by the name the arm registers, beside recall_memory (agent memory, Step 5)', () => {
        expect([...MCP_RUN_BOUND_TOOL_NAMES]).toEqual([RUN_CODE_TOOL_NAME, 'recall_memory']);
        expect(isRunBoundTool('run_code')).toBe(true);
        expect(isRunBoundTool('list_risks')).toBe(false);
    });

    it('keeps the read class (owner decision 2026-12-20): autonomy 1 and tenant-data reach', () => {
        expect(mcpToolCapabilityClass('run_code')).toBe('read');
        expect(baseDataScopeForTool('run_code')).toBe('READ_TENANT_DATA');
    });

    it('is grantable, and is not a tool /api/mcp serves', () => {
        expect(isGrantableAgentTool('run_code')).toBe(true);
        expect(isKnownMcpTool('run_code')).toBe(false);
        expect(MCP_TOOL_NAMES).not.toContain('run_code');
        expect(Object.keys(MCP_TOOL_KEY_SCOPE)).not.toContain('run_code');
        expect(isGrantableAgentTool('not_a_tool')).toBe(false);
    });

    it("is never in the auditor's remit", () => {
        expect(AUDITOR_TOOL_REMIT.has('run_code')).toBe(false);
    });

    it('a policy card may permit it like a read tool, and a metadata-only card withholds it', () => {
        expect(withholdingReasonForTool('run_code', { maxAutonomyLevel: 1, maxDataScope: 'READ_TENANT_DATA' })).toBeNull();
        expect(withholdingReasonForTool('run_code', { maxAutonomyLevel: 1, maxDataScope: 'READ_METADATA' })).toMatchObject({
            reason: 'DATA_SCOPE_ABOVE_CARD',
        });
        expect(withholdingReasonForTool('run_code', { maxAutonomyLevel: 0, maxDataScope: 'READ_TENANT_DATA' })).toMatchObject({
            reason: 'AUTONOMY_ABOVE_CARD',
        });
    });
});

describe('2. the switch: the operator overrides, the workspace decides', () => {
    it('the rule, in all six combinations', () => {
        for (const workspace of [true, false]) {
            expect(resolveWorkspaceAgentSwitch({ deployment: 'ON', workspace })).toEqual({ on: true, basis: 'DEPLOYMENT_ON' });
            expect(resolveWorkspaceAgentSwitch({ deployment: 'OFF', workspace })).toEqual({ on: false, basis: 'DEPLOYMENT_OFF' });
        }
        expect(resolveWorkspaceAgentSwitch({ deployment: 'UNSET', workspace: true })).toEqual({ on: true, basis: 'WORKSPACE_ON' });
        expect(resolveWorkspaceAgentSwitch({ deployment: 'UNSET', workspace: false })).toEqual({ on: false, basis: 'WORKSPACE_OFF' });
    });

    it('the plan (D-CX-7) sits below the veto and above everything else', () => {
        for (const workspace of [true, false]) {
            // The veto first, whatever the plan.
            for (const planIncludes of [true, false]) {
                expect(resolveCodeExecutionSwitch({ deployment: 'OFF', planIncludes, workspace })).toEqual({ on: false, basis: 'DEPLOYMENT_OFF' });
            }
            // A plan without it is off, the operator's ON included.
            for (const deployment of ['ON', 'UNSET'] as const) {
                expect(resolveCodeExecutionSwitch({ deployment, planIncludes: false, workspace })).toEqual({ on: false, basis: 'PLAN_EXCLUDES' });
                // A plan with it is the workspace switch's rule, unchanged.
                expect(resolveCodeExecutionSwitch({ deployment, planIncludes: true, workspace })).toEqual(
                    resolveWorkspaceAgentSwitch({ deployment, workspace }),
                );
            }
        }
        expect(codeExecutionOffError({ on: false, basis: 'PLAN_EXCLUDES' }).message).toMatch(/^CODE_EXECUTION_OFF: .*Pro and Enterprise/);
    });

    it('reads the variable in three states, a typo being a veto', () => {
        expect(codeExecutionDeployment()).toBe('UNSET');
        envState.AGENT_CODE_EXECUTION = '1';
        expect(codeExecutionDeployment()).toBe('ON');
        envState.AGENT_CODE_EXECUTION = 'true';
        expect(codeExecutionDeployment()).toBe('ON');
        envState.AGENT_CODE_EXECUTION = 'yes';
        expect(codeExecutionDeployment()).toBe('OFF');
        envState.AGENT_CODE_EXECUTION = '  ';
        expect(codeExecutionDeployment()).toBe('UNSET');
    });

    it("unset, the workspace's own column decides, and an absent row is off", async () => {
        findFirst.mockResolvedValueOnce({ codeExecutionEnabled: true });
        await expect(codeExecutionDecisionFor({ tenantId: 't1' })).resolves.toEqual({ on: true, basis: 'WORKSPACE_ON' });
        expect(findFirst).toHaveBeenLastCalledWith({ where: { tenantId: 't1' }, select: { codeExecutionEnabled: true } });
        findFirst.mockResolvedValueOnce(null);
        await expect(codeExecutionDecisionFor({ tenantSlug: 'acme' })).resolves.toEqual({ on: false, basis: 'WORKSPACE_OFF' });
        expect(findFirst).toHaveBeenLastCalledWith({ where: { tenant: { slug: 'acme' } }, select: { codeExecutionEnabled: true } });
    });

    it('set, the operator decides and the column is not read', async () => {
        envState.AGENT_CODE_EXECUTION = '0';
        await expect(codeExecutionDecisionFor({ tenantId: 't1' })).resolves.toEqual({ on: false, basis: 'DEPLOYMENT_OFF' });
        envState.AGENT_CODE_EXECUTION = '1';
        await expect(codeExecutionDecisionFor({ tenantId: 't1' })).resolves.toEqual({ on: true, basis: 'DEPLOYMENT_ON' });
        expect(findFirst).not.toHaveBeenCalled();
    });

    it('an off answer is one refusal by name, saying who can change it', () => {
        const workspaceOff = codeExecutionOffError({ on: false, basis: 'WORKSPACE_OFF' });
        expect(workspaceOff.message).toMatch(/^CODE_EXECUTION_OFF: .*An owner turns it on/);
        expect(workspaceOff.details).toEqual({ reason: CODE_EXECUTION_OFF, basis: 'WORKSPACE_OFF' });
        expect(codeExecutionOffError({ on: false, basis: 'DEPLOYMENT_OFF' }).message).toMatch(/operator/);
    });
});

describe('3. RUNS_CODE and admission', () => {
    const profile = (toolNames: readonly string[]): ProfileRunSpec =>
        ({
            profileId: 'p',
            agentId: 'a',
            versionId: 'v',
            version: 1,
            instructions: 'x',
            instructionsHash: 'h',
            toolNames,
            skillRefs: [],
            modelTier: 'balanced',
            effort: 'medium',
            maxTurns: 4,
            outputKind: 'ANSWER_ONLY',
            allowedTriggers: ['ASK'],
        }) as ProfileRunSpec;

    it('is classified for every driver: the Tool Runner and Managed Agents run code (Step 7); Flue does not, by decision', () => {
        expect(AGENT_DRIVERS.map((d) => [d, typeof runsCode(d)])).toEqual(AGENT_DRIVERS.map((d) => [d, 'boolean']));
        expect(AGENT_DRIVERS.filter((d) => runsCode(d))).toEqual(['tool-runner', 'managed-agents']);
    });

    it('every engine that runs profiles runs code, so the refusal is the brake a revert of the flip restores', () => {
        expect(AGENT_DRIVERS.filter((d) => runsProfiles(d) && !runsCode(d))).toEqual([]);
    });

    it('a version naming run_code is refused by name on an engine whose entry is false (the brake a revert restores)', () => {
        jest.isolateModules(() => {
            jest.doMock('@/lib/agentic/agent-profile', () => ({
                ...jest.requireActual('@/lib/agentic/agent-profile'),
                runsCode: () => false,
            }));
            const { assertEngineRunsProfiles: assertWithCodeOff } = require('@/app-layer/usecases/agent-profile-runs');
            expect(() => assertWithCodeOff('managed-agents', profile(['list_risks', 'run_code']))).toThrow(/PROFILE_CODE_NOT_RUNNABLE/);
            expect(() => assertWithCodeOff('managed-agents', profile(['list_risks']))).not.toThrow();
        });
        jest.dontMock('@/lib/agentic/agent-profile');
    });

    it('both engines that run code admit a version naming it', () => {
        expect(() => assertEngineRunsProfiles('tool-runner', profile(['list_risks', 'run_code']))).not.toThrow();
        expect(() => assertEngineRunsProfiles('managed-agents', profile(['list_risks', 'run_code']))).not.toThrow();
    });

    it('names run_code only when the list does', () => {
        expect(namesRunCode(['list_risks', 'run_code'])).toBe(true);
        expect(namesRunCode(['list_risks'])).toBe(false);
        expect(namesRunCode(undefined)).toBe(false);
        // The other run-bound tool is not code.
        expect(namesRunCode(['recall_memory'])).toBe(false);
    });
});

describe('4. the connect wizard leaves a run-bound grant out', () => {
    const GRANTS = ['list_risks', 'run_code'];

    it('no key scope, no tool list, no Console toolset names it', () => {
        expect(connectKeyScopes(GRANTS)).toEqual(['mcp:read', 'risks:read']);
        expect(sdkAllowedTools(GRANTS)).toEqual(['mcp__inflect__list_risks']);
        expect(managedAgentConfig({ origin: 'https://app.example', grantedTools: GRANTS }).mcpToolset.configs.map((c) => c.name)).toEqual([
            'list_risks',
        ]);
    });

    it('it is named apart, never as a tool this build does not know', () => {
        expect(unscopedGrants(GRANTS)).toEqual([]);
        expect(runBoundGrants(GRANTS)).toEqual(['run_code']);
        expect(runBoundGrants(['list_risks'])).toEqual([]);
    });
});

describe('5. a withheld run_code is named in the empty-catalogue sentence', () => {
    it('names the switch, not the grant', () => {
        const message = emptyCatalogueMessage('tool_runner', {
            grantedTools: new Set(['run_code']),
            permittedTools: null,
            offeredTools: ['list_risks'],
            omitted: [{ name: 'run_code', reason: 'CODE_EXECUTION_OFF' }],
            profileTools: ['run_code'],
        });
        expect(message).toMatch(/agent code execution is turned off/);
        expect(message).toMatch(/run_code/);
        expect(message).not.toMatch(/not granted/);
    });
});

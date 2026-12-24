/**
 * `resolveDriverForTenant` / `resolveDriverForRun` fallbacks: every engine off
 * answers ENV_DISABLED before any read; an unreadable switch or setting falls
 * back to the static engine, never a grant; an unrecognised stored setting is
 * reported and logged at WARN; a registered workflow asking for the Tool Runner
 * makes it reachable without the profile surface.
 */
const mockEnv: { AGENT_DRIVER_FLUE?: string; AGENT_DRIVER_TOOL_RUNNER?: string } = {};
jest.mock('@/env', () => ({ env: mockEnv }));

jest.mock('@/lib/prisma', () => ({ __esModule: true, default: { tag: 'prisma' } }));

const mockReadStored = jest.fn();
jest.mock('@/lib/agentic/agent-driver-stored-mode', () => ({
    readStoredDriverMode: (...args: unknown[]) => mockReadStored(...args),
}));

const mockWarn = jest.fn();
jest.mock('@/lib/observability/logger', () => ({
    logger: { warn: (...args: unknown[]) => mockWarn(...args), info: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));

let mockManagedDeployment: 'ON' | 'OFF' | 'UNSET' = 'OFF';
const mockToolRunnerDecision = jest.fn();
const mockManagedDecision = jest.fn();
const mockProfilesOn = jest.fn();
jest.mock('@/lib/agentic/agent-switches-policy', () => ({
    managedAgentsDeployment: () => mockManagedDeployment,
    toolRunnerDecisionFor: (...args: unknown[]) => mockToolRunnerDecision(...args),
    managedAgentsDecisionFor: (...args: unknown[]) => mockManagedDecision(...args),
    agentProfilesOnFor: (...args: unknown[]) => mockProfilesOn(...args),
}));

let mockDefinitions: Array<{ driver?: string }> = [];
jest.mock('@/lib/agentic/workflow-registry', () => ({
    listWorkflowDefinitions: () => mockDefinitions,
}));

import {
    resolveDriverForRun,
    resolveDriverForTenant,
    somethingRequestsToolRunner,
} from '@/lib/agentic/agent-driver-policy';

beforeEach(() => {
    mockEnv.AGENT_DRIVER_FLUE = undefined;
    mockEnv.AGENT_DRIVER_TOOL_RUNNER = undefined;
    mockManagedDeployment = 'OFF';
    mockDefinitions = [];
    mockReadStored.mockReset();
    mockWarn.mockReset();
    mockToolRunnerDecision.mockReset().mockResolvedValue({ on: false });
    mockManagedDecision.mockReset().mockResolvedValue({ on: false });
    mockProfilesOn.mockReset().mockResolvedValue(false);
});

describe('resolveDriverForTenant', () => {
    it('answers ENV_DISABLED without any read when every engine switch is off', async () => {
        mockEnv.AGENT_DRIVER_TOOL_RUNNER = 'off';
        await expect(resolveDriverForTenant('t-1')).resolves.toEqual({ driver: 'static', reason: 'ENV_DISABLED' });
        expect(mockToolRunnerDecision).not.toHaveBeenCalled();
        expect(mockManagedDecision).not.toHaveBeenCalled();
        expect(mockReadStored).not.toHaveBeenCalled();
    });

    it('falls back to static TENANT_NOT_OPTED_IN when a switch read throws an Error', async () => {
        mockToolRunnerDecision.mockRejectedValue(new Error('connection reset'));
        await expect(resolveDriverForTenant('t-1')).resolves.toEqual({ driver: 'static', reason: 'TENANT_NOT_OPTED_IN' });
        expect(mockWarn).toHaveBeenCalledWith(
            'agent-driver: settings read failed, falling back to the static engine',
            { tenantId: 't-1', error: 'connection reset' },
        );
        expect(mockReadStored).not.toHaveBeenCalled();
    });

    it('logs a non-Error failure as text', async () => {
        mockEnv.AGENT_DRIVER_FLUE = '1';
        mockReadStored.mockRejectedValue('socket hang up');
        await expect(resolveDriverForTenant('t-2')).resolves.toEqual({ driver: 'static', reason: 'TENANT_NOT_OPTED_IN' });
        expect(mockWarn).toHaveBeenCalledWith(
            'agent-driver: settings read failed, falling back to the static engine',
            { tenantId: 't-2', error: 'socket hang up' },
        );
    });
});

describe('resolveDriverForRun', () => {
    it('logs an unrecognised stored setting at WARN and runs static', async () => {
        mockEnv.AGENT_DRIVER_FLUE = 'true';
        mockReadStored.mockResolvedValue('QUANTUM');
        const decision = await resolveDriverForRun('t-3', { requestId: 'req-1', workflowKey: 'posture-review' });
        expect(decision).toEqual({ driver: 'static', reason: 'UNRECOGNISED_SETTING' });
        expect(mockWarn).toHaveBeenCalledWith('agent-driver: configured driver not used', {
            tenantId: 't-3',
            requestId: 'req-1',
            workflowKey: 'posture-review',
            driver: 'static',
            reason: 'UNRECOGNISED_SETTING',
        });
    });

    it('does not log a tenant that never opted in', async () => {
        mockEnv.AGENT_DRIVER_FLUE = 'true';
        mockReadStored.mockResolvedValue(null);
        await expect(resolveDriverForRun('t-4', {})).resolves.toEqual({ driver: 'static', reason: 'TENANT_NOT_OPTED_IN' });
        expect(mockWarn).not.toHaveBeenCalled();
    });
});

describe('somethingRequestsToolRunner', () => {
    it('is true when a registered workflow asks for the Tool Runner, without asking the profile surface', async () => {
        mockDefinitions = [{ driver: 'flue' }, { driver: 'tool-runner' }];
        await expect(somethingRequestsToolRunner('acme')).resolves.toBe(true);
        expect(mockProfilesOn).not.toHaveBeenCalled();
    });

    it('otherwise follows the profile surface for the workspace', async () => {
        mockDefinitions = [{ driver: 'flue' }];
        mockProfilesOn.mockResolvedValue(true);
        await expect(somethingRequestsToolRunner('acme')).resolves.toBe(true);
        expect(mockProfilesOn).toHaveBeenCalledWith('acme');
    });
});

/**
 * What `resources/read` and a template's completion answer: the framework
 * list, one framework's coverage, nothing for a reference this module does
 * not own, and one audited refusal for a credential without the scope.
 */
const authorizeResourceRead = jest.fn();
const denyToolCall = jest.fn();
const enforceApiKeyScope = jest.fn();
const listFrameworks = jest.fn();
const listInstallableFrameworks = jest.fn();
const computeCoverage = jest.fn();
jest.mock('@/lib/mcp/authorize', () => ({
    authorizeResourceRead: (...a: unknown[]) => authorizeResourceRead(...a),
    denyToolCall: (...a: unknown[]) => denyToolCall(...a),
}));
jest.mock('@/lib/mcp/token-exchange', () => ({ MCP_RESOURCES_AUDIENCE: 'resources' }));
jest.mock('@/lib/auth/api-key-auth', () => ({ enforceApiKeyScope: (...a: unknown[]) => enforceApiKeyScope(...a) }));
jest.mock('@/app-layer/usecases/framework', () => ({
    listFrameworks: (...a: unknown[]) => listFrameworks(...a),
    listInstallableFrameworks: (...a: unknown[]) => listInstallableFrameworks(...a),
}));
jest.mock('@/app-layer/usecases/framework/coverage', () => ({ computeCoverage: (...a: unknown[]) => computeCoverage(...a) }));

import { forbidden } from '@/lib/errors/types';
import type { McpInvocation } from '@/lib/mcp/authorize';
import { completeMcpResourceArgument, FRAMEWORK_REQUIREMENTS_TEMPLATE, readMcpResource } from '@/lib/mcp/resources';
import { makeRequestContext } from '../../helpers/make-context';

const ctx = makeRequestContext('READER');
const inv = { ctx, governedAgentId: 'agent-1' } as unknown as McpInvocation;
const FRAMEWORKS = 'inflect://frameworks';

beforeEach(() => {
    jest.resetAllMocks();
    listInstallableFrameworks.mockResolvedValue([{ key: 'soc2' }, { key: 'iso27001' }, { key: 'SOX' }]);
});

describe('completing the template’s key', () => {
    const request = { ref: { type: 'ref/resource' as const, uri: FRAMEWORK_REQUIREMENTS_TEMPLATE }, argument: { name: 'key', value: 'so' } };

    it('offers the framework keys that begin with what was typed, behind the resources gate', async () => {
        await expect(completeMcpResourceArgument(inv, request)).resolves.toEqual({
            completion: { values: ['soc2', 'SOX'], total: 2 },
        });
        expect(authorizeResourceRead).toHaveBeenCalledWith(inv);
    });

    it.each([
        ['a prompt', { ...request, ref: { type: 'ref/prompt' as const, name: 'x' } }],
        ['another resource', { ...request, ref: { ...request.ref, uri: FRAMEWORKS } }],
        ['another argument', { ...request, argument: { name: 'version', value: '' } }],
    ])('answers nothing for %s, and reads nothing', async (_name, other) => {
        await expect(completeMcpResourceArgument(inv, other)).resolves.toBeNull();
        expect(listInstallableFrameworks).not.toHaveBeenCalled();
    });
});

describe('reading a resource', () => {
    it('gives the frameworks as JSON', async () => {
        listFrameworks.mockResolvedValue([{ key: 'soc2' }]);
        const read = await readMcpResource(inv, FRAMEWORKS);
        expect(read.contents).toEqual([
            { uri: FRAMEWORKS, mimeType: 'application/json', text: JSON.stringify([{ key: 'soc2' }], null, 2) },
        ]);
        expect(enforceApiKeyScope).toHaveBeenCalledWith(ctx, 'frameworks', 'read');
    });

    it('gives one framework’s coverage by the key in its uri', async () => {
        computeCoverage.mockResolvedValue({
            framework: { key: 'soc2' }, total: 4, mapped: 3, unmapped: 1, coveragePercent: 75,
            bySection: [{ section: 'CC1' }], unmappedRequirements: ['CC1.1'],
        });
        const uri = `${FRAMEWORKS}/soc2/requirements`;
        const read = await readMcpResource(inv, uri);
        expect(computeCoverage).toHaveBeenCalledWith(ctx, 'soc2');
        expect(JSON.parse(String(read.contents[0].text))).toEqual({
            framework: { key: 'soc2' },
            summary: { total: 4, mapped: 3, unmapped: 1, coveragePercent: 75 },
            bySection: [{ section: 'CC1' }],
        });
    });

    it('refuses a uri with no framework key, and one it does not serve', async () => {
        await expect(readMcpResource(inv, `${FRAMEWORKS}//requirements`)).rejects.toMatchObject({ status: 400 });
        await expect(readMcpResource(inv, 'inflect://risks')).rejects.toMatchObject({ status: 400 });
        expect(computeCoverage).not.toHaveBeenCalled();
    });

    it('records a missing scope as one refusal naming the uri, and reads nothing', async () => {
        enforceApiKeyScope.mockImplementation(() => {
            throw forbidden('needs frameworks:read');
        });
        denyToolCall.mockRejectedValue(forbidden('refused'));
        await expect(readMcpResource(inv, FRAMEWORKS)).rejects.toThrow('refused');
        expect(denyToolCall).toHaveBeenCalledTimes(1);
        expect(denyToolCall).toHaveBeenCalledWith(ctx, 'scope_denied', {
            tool: 'resources',
            agentId: 'agent-1',
            message: 'needs frameworks:read',
            extra: { resource: 'frameworks', action: 'read', uri: FRAMEWORKS },
        });
        expect(listFrameworks).not.toHaveBeenCalled();
    });

    it('does not record a fault as a refusal', async () => {
        enforceApiKeyScope.mockImplementation(() => {
            throw new TypeError('broken');
        });
        await expect(readMcpResource(inv, FRAMEWORKS)).rejects.toThrow(TypeError);
        expect(denyToolCall).not.toHaveBeenCalled();
    });
});

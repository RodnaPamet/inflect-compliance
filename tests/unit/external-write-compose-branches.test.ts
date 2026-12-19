/* eslint-disable @typescript-eslint/no-explicit-any -- standard
 * test-mock pattern; per-line typing has poor cost/benefit ratio. */
/**
 * The compose surface's less-travelled paths (#3301, #4895).
 *
 * The neighbouring suites prove the happy path and the four widening refusals.
 * These cases hold the rest of the contract: a template that is missing,
 * unreadable or names a tool that cannot be parsed refuses by name; a
 * connection without a usable address or credential refuses rather than
 * reading prior state with nothing; a pairing whose read tool cannot be parsed
 * proposes nothing; and the compose form keeps every population state apart,
 * including one this build does not define.
 */
const mockFindFirstSet = jest.fn();
const mockFindFirstConn = jest.fn();
const mockFindManyConn = jest.fn();
jest.mock('@/lib/db-context', () => ({
    runInTenantContext: (_c: unknown, fn: (db: unknown) => unknown) =>
        fn({
            externalToolParameterSet: { findFirst: mockFindFirstSet },
            integrationConnection: { findFirst: mockFindFirstConn, findMany: mockFindManyConn },
        }),
}));

const mockOpenTenantSecret = jest.fn();
jest.mock('@/lib/security/tenant-sealed', () => ({
    openTenantSecret: (...a: unknown[]) => mockOpenTenantSecret(...a),
}));

const mockCallTool = jest.fn();
jest.mock('@/app-layer/integrations/mcp/client', () => ({
    callTool: (...a: unknown[]) => mockCallTool(...a),
}));

const mockAuthorizationFor = jest.fn();
jest.mock('@/app-layer/integrations/mcp/token', () => ({
    authorizationFor: (...a: unknown[]) => mockAuthorizationFor(...a),
}));

const mockGetPriorStateRead = jest.fn();
jest.mock('@/app-layer/usecases/external-prior-state-read', () => ({
    getPriorStateRead: (...a: unknown[]) => mockGetPriorStateRead(...a),
}));

const mockCheckTarget = jest.fn();
const mockResolveTarget = jest.fn();
const mockLabel = jest.fn();
jest.mock('@/app-layer/usecases/external-tool-target-populations', () => ({
    checkTargetInPopulation: (...a: unknown[]) => mockCheckTarget(...a),
    resolveTargetPopulation: (...a: unknown[]) => mockResolveTarget(...a),
    TARGET_POPULATIONS: {
        labelled_population: {
            key: 'labelled_population',
            label: (c: unknown, v: readonly string[]) => mockLabel(c, v),
        },
        unlabelled_population: { key: 'unlabelled_population' },
    },
}));

const mockCreateProposal = jest.fn();
jest.mock('@/app-layer/usecases/agent-proposals', () => ({
    createAgentProposal: (...a: unknown[]) => mockCreateProposal(...a),
}));

const mockListParameterSets = jest.fn();
jest.mock('@/app-layer/usecases/external-tool-parameters', () => ({
    listParameterSets: (...a: unknown[]) => mockListParameterSets(...a),
}));

const mockLoggerWarn = jest.fn();
jest.mock('@/lib/observability/logger', () => ({
    logger: {
        info: jest.fn(),
        warn: (...a: unknown[]) => mockLoggerWarn(...a),
        error: jest.fn(),
        debug: jest.fn(),
    },
}));

import {
    composeExternalWriteProposal,
    describeComposeRefusal,
    listComposableTemplates,
    listComposeOffer,
} from '@/app-layer/usecases/external-write-compose';
import { makeRequestContext } from '../helpers/make-context';

const ctx = makeRequestContext('EDITOR', { tenantId: 'tenant-A', userId: 'composer-1' });

/** A template that opens one enum field and approves nothing else. */
const enumSet = (over: Record<string, unknown> = {}) => ({
    id: 'set-1',
    label: 'grant a role',
    toolName: 'mcp__conn-1__grant_role',
    parameters: { accessPackageId: 'pkg-1' },
    openFields: { role: { kind: 'enum', values: ['reader', 'editor'] } },
    targetPopulation: null,
    ...over,
});

/** A template whose one open field is the subject, bounded by a population. */
const targetSet = (population: string, over: Record<string, unknown> = {}) => ({
    id: 'set-2',
    label: 'grant to a person',
    toolName: 'mcp__conn-1__grant_role',
    parameters: null,
    openFields: { targetId: { kind: 'target' } },
    targetPopulation: population,
    ...over,
});

const connection = (over: Record<string, unknown> = {}) => ({
    id: 'conn-1',
    name: 'Grant endpoint',
    configJson: { url: ' https://app.example.test/api/mcp/grant ' },
    secretEncrypted: 'sealed-secret',
    ...over,
});

const refusalOf = (out: Awaited<ReturnType<typeof composeExternalWriteProposal>>) => {
    if (out.ok) throw new Error('expected a refusal');
    return out.refusal;
};

beforeEach(() => {
    jest.clearAllMocks();
    mockFindFirstSet.mockResolvedValue(enumSet());
    mockFindFirstConn.mockResolvedValue(connection());
    mockFindManyConn.mockResolvedValue([]);
    mockOpenTenantSecret.mockResolvedValue(JSON.stringify({ authorization: 'Bearer s' }));
    mockAuthorizationFor.mockResolvedValue('Bearer s');
    mockGetPriorStateRead.mockResolvedValue({ readToolName: 'mcp__conn-1__get_role' });
    mockCallTool.mockResolvedValue({ content: [{ type: 'text', text: '{"prior":true}' }] });
    mockCheckTarget.mockResolvedValue({ ok: true });
    mockResolveTarget.mockResolvedValue({
        state: 'ok', key: 'labelled_population', values: new Set(['subject-1']),
    });
    mockLabel.mockResolvedValue(new Map([['subject-1', 'Ada Lovelace']]));
    mockCreateProposal.mockResolvedValue({ id: 'prop-1', status: 'PENDING', guardVerdict: null });
    mockListParameterSets.mockResolvedValue([]);
});

describe('listComposableTemplates', () => {
    it('keeps a template whose tool name cannot be parsed under its stored name, with no connection', async () => {
        mockListParameterSets.mockResolvedValueOnce([enumSet({ toolName: 'not-an-external-tool' })]);

        const out = await listComposableTemplates(ctx);

        expect(out).toEqual({
            templates: [{
                id: 'set-1',
                label: 'grant a role',
                toolName: 'not-an-external-tool',
                connectionName: null,
            }],
            notComposable: 0,
        });
        // Nothing parsed to a connection, so no connection is read.
        expect(mockFindManyConn).not.toHaveBeenCalled();
    });
});

describe('listComposeOffer', () => {
    it('refuses a template that is not in this workspace', async () => {
        mockFindFirstSet.mockResolvedValueOnce(null);
        expect(await listComposeOffer(ctx, 'gone')).toEqual({
            ok: false, refusal: { kind: 'set_not_found' },
        });
    });

    it('refuses a template whose open fields will not parse, rather than offering an empty form', async () => {
        mockFindFirstSet.mockResolvedValueOnce(enumSet({ openFields: { role: { kind: 'bogus' } } }));
        expect(await listComposeOffer(ctx, 'set-1')).toEqual({
            ok: false, refusal: { kind: 'open_fields_unreadable' },
        });
    });

    it('a template that opens nothing offers no fields', async () => {
        mockFindFirstSet.mockResolvedValueOnce(enumSet({ openFields: null, targetPopulation: null }));
        expect(await listComposeOffer(ctx, 'set-1')).toEqual({
            ok: true, label: 'grant a role', toolName: 'mcp__conn-1__grant_role', fields: [],
        });
    });

    it('a population state this build does not know reads as an undefined population, not as empty', async () => {
        mockFindFirstSet.mockResolvedValueOnce(targetSet('labelled_population'));
        mockResolveTarget.mockResolvedValueOnce({ state: 'unknown_key' });

        const out = await listComposeOffer(ctx, 'set-2');

        if (!out.ok) throw new Error('expected an offer');
        expect(out.fields).toHaveLength(1);
        expect(out.fields[0]).toMatchObject({ name: 'targetId', kind: 'target' });
        expect(out.fields[0].candidates).toBeUndefined();
        expect(out.fields[0].unavailable).toContain('which this build does not define');
    });

    it('a population with no label resolver offers its raw identifiers', async () => {
        mockFindFirstSet.mockResolvedValueOnce(targetSet('unlabelled_population'));
        mockResolveTarget.mockResolvedValueOnce({
            state: 'ok', key: 'unlabelled_population', values: new Set(['id-7', 'id-8']),
        });

        const out = await listComposeOffer(ctx, 'set-2');

        if (!out.ok) throw new Error('expected an offer');
        expect(out.fields[0].candidates).toEqual([
            { value: 'id-7', label: 'id-7' },
            { value: 'id-8', label: 'id-8' },
        ]);
        expect(mockLabel).not.toHaveBeenCalled();
    });

    it('a population the registry does not list still offers its resolved identifiers', async () => {
        mockFindFirstSet.mockResolvedValueOnce(targetSet('retired_population'));
        mockResolveTarget.mockResolvedValueOnce({
            state: 'ok', key: 'retired_population', values: new Set(['id-3']),
        });

        const out = await listComposeOffer(ctx, 'set-2');

        if (!out.ok) throw new Error('expected an offer');
        expect(out.fields[0].candidates).toEqual([{ value: 'id-3', label: 'id-3' }]);
    });

    it('a label resolver that throws something other than an Error still keeps the candidates', async () => {
        mockFindFirstSet.mockResolvedValueOnce(targetSet('labelled_population'));
        mockLabel.mockRejectedValueOnce('a string, not an Error');

        const out = await listComposeOffer(ctx, 'set-2');

        if (!out.ok) throw new Error('expected an offer');
        expect(out.fields[0].candidates).toEqual([{ value: 'subject-1', label: 'subject-1' }]);
        expect(mockLoggerWarn).toHaveBeenCalledWith(
            'compose offer: population labels unavailable',
            expect.objectContaining({ detail: 'unreadable', population: 'labelled_population' }),
        );
    });
});

describe('composeExternalWriteProposal — the template', () => {
    it('refuses a template that is not in this workspace', async () => {
        mockFindFirstSet.mockResolvedValueOnce(null);
        const out = await composeExternalWriteProposal(ctx, { parameterSetId: 'gone', openFieldValues: {} });
        expect(refusalOf(out)).toEqual({ kind: 'set_not_found' });
        expect(mockCreateProposal).not.toHaveBeenCalled();
    });

    it('refuses a template whose open fields will not parse', async () => {
        mockFindFirstSet.mockResolvedValueOnce(enumSet({ openFields: [1, 2] }));
        const out = await composeExternalWriteProposal(ctx, {
            parameterSetId: 'set-1', openFieldValues: { role: 'reader' },
        });
        expect(refusalOf(out)).toEqual({ kind: 'open_fields_unreadable' });
    });

    it('a template that opens nothing and approves nothing proposes an empty argument set', async () => {
        mockFindFirstSet.mockResolvedValueOnce(
            enumSet({ openFields: null, targetPopulation: null, parameters: null }),
        );

        const out = await composeExternalWriteProposal(ctx, { parameterSetId: 'set-1', openFieldValues: {} });

        expect(out).toEqual({ ok: true, proposalId: 'prop-1', status: 'PENDING', guardVerdict: null });
        const [, input] = mockCreateProposal.mock.calls[0] as [unknown, any];
        expect(input.payload.arguments).toEqual({});
        expect(mockCallTool).toHaveBeenCalledWith(
            { url: 'https://app.example.test/api/mcp/grant', authorization: 'Bearer s' },
            'get_role',
            {},
        );
    });

    it('refuses a template naming a tool that is not an external tool name', async () => {
        mockFindFirstSet.mockResolvedValueOnce(enumSet({ toolName: 'grant_role' }));
        const out = await composeExternalWriteProposal(ctx, {
            parameterSetId: 'set-1', openFieldValues: { role: 'reader' },
        });
        expect(refusalOf(out)).toEqual({ kind: 'tool_name_unusable' });
        expect(mockFindFirstConn).not.toHaveBeenCalled();
    });
});

describe('composeExternalWriteProposal — a target outside its population says which way', () => {
    it('an identifier that is not a string asks for a non-empty identifier', async () => {
        mockFindFirstSet.mockResolvedValueOnce(targetSet('labelled_population'));
        mockCheckTarget.mockResolvedValueOnce({ ok: false, kind: 'not_a_string' });

        const out = await composeExternalWriteProposal(ctx, {
            parameterSetId: 'set-2', openFieldValues: { targetId: 42 },
        });

        const refusal = refusalOf(out);
        expect(refusal).toMatchObject({ kind: 'target_refused', field: 'targetId' });
        expect(describeComposeRefusal(refusal)).toContain('takes a non-empty identifier');
    });

    it('a population this build does not define asks for the template to be re-approved', async () => {
        mockFindFirstSet.mockResolvedValueOnce(targetSet('labelled_population'));
        mockCheckTarget.mockResolvedValueOnce({ ok: false, kind: 'unknown_key' });

        const out = await composeExternalWriteProposal(ctx, {
            parameterSetId: 'set-2', openFieldValues: { targetId: 'subject-1' },
        });

        const refusal = refusalOf(out);
        if (refusal.kind !== 'target_refused') throw new Error('expected a target refusal');
        expect(refusal.detail).toContain('"labelled_population", which this build does not define');
    });

    it('a subject inside the population is merged into the arguments', async () => {
        mockFindFirstSet.mockResolvedValueOnce(targetSet('labelled_population'));

        const out = await composeExternalWriteProposal(ctx, {
            parameterSetId: 'set-2', openFieldValues: { targetId: 'subject-1' },
        });

        expect(out.ok).toBe(true);
        expect(mockCheckTarget).toHaveBeenCalledWith(ctx, 'labelled_population', 'subject-1');
        const [, input] = mockCreateProposal.mock.calls[0] as [unknown, any];
        expect(input.payload.arguments).toEqual({ targetId: 'subject-1' });
    });
});

describe('composeExternalWriteProposal — the connection', () => {
    it('refuses when the connection is gone or disabled', async () => {
        mockFindFirstConn.mockResolvedValueOnce(null);
        const out = await composeExternalWriteProposal(ctx, {
            parameterSetId: 'set-1', openFieldValues: { role: 'reader' },
        });
        expect(refusalOf(out)).toEqual({ kind: 'connection_unusable' });
        expect(mockFindFirstConn).toHaveBeenCalledWith(expect.objectContaining({
            where: { id: 'conn-1', tenantId: 'tenant-A', isEnabled: true },
        }));
    });

    it.each([
        ['no configuration at all', null],
        ['an address that is not a string', { url: 443 }],
        ['a blank address', { url: '   ' }],
    ])('refuses a connection with %s, before any credential is opened', async (_label, configJson) => {
        mockFindFirstConn.mockResolvedValueOnce(connection({ configJson }));

        const out = await composeExternalWriteProposal(ctx, {
            parameterSetId: 'set-1', openFieldValues: { role: 'reader' },
        });

        expect(refusalOf(out)).toEqual({ kind: 'connection_unusable' });
        expect(mockOpenTenantSecret).not.toHaveBeenCalled();
        expect(mockCallTool).not.toHaveBeenCalled();
    });

    it('a connection with no stored secret resolves its authorization from no secrets', async () => {
        mockFindFirstConn.mockResolvedValueOnce(connection({ secretEncrypted: null }));

        const out = await composeExternalWriteProposal(ctx, {
            parameterSetId: 'set-1', openFieldValues: { role: 'reader' },
        });

        expect(out.ok).toBe(true);
        expect(mockOpenTenantSecret).not.toHaveBeenCalled();
        expect(mockAuthorizationFor).toHaveBeenCalledWith(
            'conn-1',
            { url: ' https://app.example.test/api/mcp/grant ' },
            {},
        );
    });

    it('opens a stored secret under the workspace and hands it to the shared resolver', async () => {
        await composeExternalWriteProposal(ctx, { parameterSetId: 'set-1', openFieldValues: { role: 'reader' } });

        expect(mockOpenTenantSecret).toHaveBeenCalledWith('tenant-A', 'sealed-secret');
        expect(mockAuthorizationFor).toHaveBeenCalledWith(
            'conn-1',
            expect.any(Object),
            { authorization: 'Bearer s' },
        );
    });

    it.each([
        ['the secret cannot be opened', () => mockOpenTenantSecret.mockRejectedValueOnce(new Error('bad key'))],
        ['the secret is not JSON', () => mockOpenTenantSecret.mockResolvedValueOnce('not json')],
        ['the resolver refuses the credential', () => mockAuthorizationFor.mockRejectedValueOnce(new Error('oauth'))],
    ])('refuses when %s, and reads no prior state', async (_label, arrange) => {
        arrange();

        const out = await composeExternalWriteProposal(ctx, {
            parameterSetId: 'set-1', openFieldValues: { role: 'reader' },
        });

        expect(refusalOf(out)).toEqual({ kind: 'connection_unusable' });
        expect(mockGetPriorStateRead).not.toHaveBeenCalled();
        expect(mockCallTool).not.toHaveBeenCalled();
    });
});

describe('composeExternalWriteProposal — the paired read', () => {
    it('refuses a pairing whose read tool name cannot be parsed, and runs nothing', async () => {
        mockGetPriorStateRead.mockResolvedValueOnce({ readToolName: 'get_role' });

        const out = await composeExternalWriteProposal(ctx, {
            parameterSetId: 'set-1', openFieldValues: { role: 'reader' },
        });

        expect(refusalOf(out)).toEqual({ kind: 'tool_name_unusable' });
        expect(mockCallTool).not.toHaveBeenCalled();
        expect(mockCreateProposal).not.toHaveBeenCalled();
    });

    it('a read that throws something other than an Error is still "could not look"', async () => {
        mockCallTool.mockRejectedValueOnce({ code: 'ECONNRESET' });

        const out = await composeExternalWriteProposal(ctx, {
            parameterSetId: 'set-1', openFieldValues: { role: 'reader' },
        });

        expect(refusalOf(out)).toEqual({ kind: 'prior_state_unreadable', detail: 'unreadable' });
        expect(mockCreateProposal).not.toHaveBeenCalled();
    });

    it('reads the prior state at the trimmed address, with the approved and open values merged', async () => {
        await composeExternalWriteProposal(ctx, { parameterSetId: 'set-1', openFieldValues: { role: 'editor' } });

        expect(mockCallTool).toHaveBeenCalledWith(
            { url: 'https://app.example.test/api/mcp/grant', authorization: 'Bearer s' },
            'get_role',
            { accessPackageId: 'pkg-1', role: 'editor' },
        );
    });
});

describe('composeExternalWriteProposal — the proposal', () => {
    it('records the rationale it was given, the composer and the template', async () => {
        const out = await composeExternalWriteProposal(ctx, {
            parameterSetId: 'set-1',
            openFieldValues: { role: 'reader' },
            rationale: 'typed: give Ada reader; read as role=reader',
        });

        expect(out.ok).toBe(true);
        const [, input] = mockCreateProposal.mock.calls[0] as [unknown, any];
        expect(input).toMatchObject({
            kind: 'EXTERNAL_WRITE',
            rationale: 'typed: give Ada reader; read as role=reader',
            composedByUserId: 'composer-1',
            payload: {
                connectionId: 'conn-1',
                connectionName: 'Grant endpoint',
                endpointUrl: 'https://app.example.test/api/mcp/grant',
                toolName: 'mcp__conn-1__grant_role',
                advertisedToolName: 'grant_role',
                priorState: { content: [{ type: 'text', text: '{"prior":true}' }] },
            },
        });
        expect(input.proposedBySessionRef).toMatch(/^compose:grant a role:[0-9a-f-]{36}$/);
    });

    it('records no rationale as null rather than undefined', async () => {
        await composeExternalWriteProposal(ctx, { parameterSetId: 'set-1', openFieldValues: { role: 'reader' } });
        const [, input] = mockCreateProposal.mock.calls[0] as [unknown, any];
        expect(input.rationale).toBeNull();
    });

    it('returns the guard verdict the queue recorded', async () => {
        mockCreateProposal.mockResolvedValueOnce({ id: 'prop-9', status: 'QUARANTINED', guardVerdict: 'FLAGGED' });

        const out = await composeExternalWriteProposal(ctx, {
            parameterSetId: 'set-1', openFieldValues: { role: 'reader' },
        });

        expect(out).toEqual({ ok: true, proposalId: 'prop-9', status: 'QUARANTINED', guardVerdict: 'FLAGGED' });
    });

    it('reads an absent guard verdict as null', async () => {
        mockCreateProposal.mockResolvedValueOnce({ id: 'prop-2', status: 'PENDING' });

        const out = await composeExternalWriteProposal(ctx, {
            parameterSetId: 'set-1', openFieldValues: { role: 'reader' },
        });

        expect(out).toEqual({ ok: true, proposalId: 'prop-2', status: 'PENDING', guardVerdict: null });
    });

    it('a reader may look at the offer but may not compose', async () => {
        const reader = makeRequestContext('READER', { tenantId: 'tenant-A' });

        await expect(
            composeExternalWriteProposal(reader, { parameterSetId: 'set-1', openFieldValues: { role: 'reader' } }),
        ).rejects.toThrow();
        expect(mockFindFirstSet).not.toHaveBeenCalled();

        mockFindFirstSet.mockResolvedValueOnce(enumSet());
        const offer = await listComposeOffer(reader, 'set-1');
        expect(offer.ok).toBe(true);
    });
});

/* eslint-disable @typescript-eslint/no-explicit-any -- test mocks + fake DB. */
/**
 * Unit tests for `src/app-layer/usecases/webhook-processor.ts` —
 * the incoming-webhook processing pipeline.
 *
 * Wave-7 / stage-3e branch coverage. 485-line file with one huge
 * `processIncomingWebhook` function plus 4 helpers. Security-
 * critical: a bug here either:
 *   - lets an unsigned/tampered webhook through (auth bypass)
 *   - cross-tenants by trusting a caller-supplied tenant ID
 *     (resolution must always come from IntegrationConnection)
 *   - duplicates evidence/execution rows on replay attacks
 *
 * Branch matrix covered:
 *
 *   helpers:
 *     decryptWebhookSecret: null → {} / JSON-success / parse-fail → {}
 *     getWebhookSecret: 4 key-name fallbacks / none found
 *     verifyProviderSignature: no-secret allow / missing-sig-header
 *       reject / github / gitlab / generic-hmac
 *     stored headers: an allow-list, none of which carries a credential
 *
 *   processIncomingWebhook:
 *     - unknown provider → invalid_provider
 *     - body parse fail → fallback to raw
 *     - dedup hit within window → ignored
 *     - persist event fail → error
 *     - 0 connections → ignored
 *     - signature mismatch across all connections → auth_failed
 *     - matchedConnection found → tenantId resolved from DB
 *     - isWebhookEventProvider: yes / no branch
 *     - providerImpl.verifyWebhookSignature fail → auth_failed
 *     - providerImpl.handleWebhook throws → error path
 *     - triggeredKeys empty (no controls) → 0 executions
 *     - triggeredKeys + matching control → N executions + N evidence
 *     - integrationRegistry.has(provider) → orchestrator dispatch
 *     - orchestrator throw → swallowed (best-effort)
 *     - happy-path complete → status='processed' + counts
 */

const mockPrisma: any = {
    integrationWebhookEvent: {
        findFirst: jest.fn(),
        count: jest.fn(),
        create: jest.fn(),
        update: jest.fn(),
    },
    integrationConnection: { findMany: jest.fn() },
    control: { findMany: jest.fn() },
    integrationExecution: { create: jest.fn() },
    evidence: { create: jest.fn() },
    // Evidence↔Control is a many-to-many join now; webhook evidence attaches
    // to the matched control via an EvidenceControlLink row.
    evidenceControlLink: { create: jest.fn() },
};
jest.mock('@/lib/prisma', () => ({
    __esModule: true,
    prisma: mockPrisma,
    default: mockPrisma,
}));

// Registry exposes both `registry.getProvider` (provider-impl lookup)
// AND `integrationRegistry.has` / `.createOrchestrator` (sync layer).
const mockProviderImpl: any = {
    verifyWebhookSignature: jest.fn(),
    handleWebhook: jest.fn(),
};
const mockOrchestrator: any = {
    handleWebhookEvent: jest.fn(),
};
const mockRegistry = {
    getProvider: jest.fn(),
};
const mockIntegrationRegistry = {
    has: jest.fn(() => false),
    createOrchestrator: jest.fn(),
};
jest.mock('@/app-layer/integrations/bootstrap', () => ({}));
jest.mock('@/app-layer/integrations/registry', () => ({
    registry: mockRegistry,
    integrationRegistry: mockIntegrationRegistry,
}));

let _isWebhookProvider = false;
jest.mock('@/app-layer/integrations/types', () => ({
    isWebhookEventProvider: () => _isWebhookProvider,
}));

jest.mock('@/app-layer/integrations/prisma-sync-store', () => ({
    PrismaSyncMappingStore: jest.fn(),
}));
jest.mock('@/app-layer/integrations/prisma-local-store', () => ({
    PrismaLocalStore: jest.fn(),
}));

const mockExtractSig = jest.fn();
const mockVerifyHmac = jest.fn();
const mockVerifyGitHub = jest.fn();
jest.mock('@/app-layer/integrations/webhook-crypto', () => ({
    extractSignature: (...args: any[]) => mockExtractSig(...args),
    verifyHmacSha256: (...args: any[]) => mockVerifyHmac(...args),
    verifyGitHubSignature: (...args: any[]) => mockVerifyGitHub(...args),
}));

const mockDecryptField = jest.fn((enc: string) => enc); // pass-through
jest.mock('@/lib/security/encryption', () => ({
    decryptField: (enc: string) => mockDecryptField(enc),
}));

jest.mock('@/lib/observability/logger', () => ({
    logger: { warn: jest.fn(), info: jest.fn(), error: jest.fn() },
}));

// Spread the real module. A partial factory throws on every export it does not
// list, the moment that export is reached -- and a hand-rolled return value
// makes the ARGUMENT untestable besides, which is how a job's permission
// narrowing went unasserted in control-test-runner (#4397, #4388).
jest.mock('@/lib/permissions', () => ({
    ...jest.requireActual('@/lib/permissions'),
}));

import { processIncomingWebhook, UNVERIFIED_ROWS_PER_HOUR } from '@/app-layer/usecases/webhook-processor';

beforeEach(() => {
    [
        mockPrisma.integrationWebhookEvent.findFirst,
        mockPrisma.integrationWebhookEvent.count,
        mockPrisma.integrationWebhookEvent.create,
        mockPrisma.integrationWebhookEvent.update,
        mockPrisma.integrationConnection.findMany,
        mockPrisma.control.findMany,
        mockPrisma.integrationExecution.create,
        mockPrisma.evidence.create,
        mockRegistry.getProvider,
        mockIntegrationRegistry.has,
        mockIntegrationRegistry.createOrchestrator,
        mockProviderImpl.verifyWebhookSignature,
        mockProviderImpl.handleWebhook,
        mockOrchestrator.handleWebhookEvent,
        mockExtractSig, mockVerifyHmac, mockVerifyGitHub,
    ].forEach((m: any) => m.mockReset && m.mockReset());
    // Default: no orchestrator integration.
    mockIntegrationRegistry.has.mockReturnValue(false);
    _isWebhookProvider = false;
    // Signature verification FAILS CLOSED as of 2026-07-29, so a connection
    // must present a valid signature to be reached at all. Tests that are not
    // about signatures get a valid one by default; the ones that ARE override
    // these two mocks explicitly.
    mockExtractSig.mockReturnValue('sha256=valid');
    mockVerifyGitHub.mockReturnValue(true);
    mockVerifyHmac.mockReturnValue(true);
    // No unverified delivery recorded yet this hour.
    mockPrisma.integrationWebhookEvent.count.mockResolvedValue(0);
    mockDecryptField.mockClear();
});

// Helper: build a minimal viable input.
const makeInput = (overrides: any = {}) => ({
    provider: 'github',
    rawBody: '{"action":"opened"}',
    headers: { 'content-type': 'application/json' },
    ...overrides,
});

// ──────────────────────────────────────────────────────────────────────
// Entry-point branches
// ──────────────────────────────────────────────────────────────────────
describe('processIncomingWebhook — entry branches', () => {
    it('returns invalid_provider when no impl is registered', async () => {
        mockRegistry.getProvider.mockReturnValueOnce(null);
        const result = await processIncomingWebhook(makeInput());
        expect(result).toEqual({ status: 'invalid_provider' });
        expect(mockPrisma.integrationWebhookEvent.create).not.toHaveBeenCalled();
    });

    it('falls back to raw rawBody on JSON parse failure', async () => {
        // The persist call still goes through with a wrapper shape
        // (`{ raw: rawBody }`) — important so an unparseable webhook
        // is still durable for audit / replay.
        mockRegistry.getProvider.mockReturnValueOnce(mockProviderImpl);
        mockPrisma.integrationWebhookEvent.findFirst.mockResolvedValueOnce(null);
        mockPrisma.integrationConnection.findMany.mockResolvedValueOnce([
            { id: 'c-1', tenantId: 't-1', secretEncrypted: '{"webhookSecret":"s1"}', configJson: {} },
        ]);
        mockPrisma.integrationWebhookEvent.create.mockResolvedValueOnce({ id: 'evt-1' });
        mockPrisma.integrationWebhookEvent.update.mockResolvedValueOnce({});

        await processIncomingWebhook(makeInput({ rawBody: 'not-json{{{' }));

        const createArgs = mockPrisma.integrationWebhookEvent.create.mock.calls[0][0];
        expect(createArgs.data.payloadJson).toEqual({ raw: 'not-json{{{' });
        expect(createArgs.data.eventType).toBeNull();
    });

    it('dedupes after verification, and records the replay by hash and size alone', async () => {
        // Only an already-`processed` row in the SAME tenant can suppress
        // anything, so the check needs the tenant the signature names. The
        // replay's body is already on the first row, so it is not stored again.
        mockRegistry.getProvider.mockReturnValueOnce(mockProviderImpl);
        mockPrisma.integrationWebhookEvent.create.mockResolvedValueOnce({ id: 'evt-new' });
        mockPrisma.integrationConnection.findMany.mockResolvedValueOnce([
            { id: 'c-1', tenantId: 't-1', secretEncrypted: '{"webhookSecret":"s1"}', configJson: {} },
        ]);
        mockPrisma.integrationWebhookEvent.findFirst.mockResolvedValueOnce({ id: 'prior-evt' });
        mockPrisma.integrationWebhookEvent.update.mockResolvedValue({});
        _isWebhookProvider = false;

        const result = await processIncomingWebhook(makeInput());

        expect(result).toEqual({
            status: 'ignored', eventId: 'prior-evt', reason: 'duplicate_payload',
        });
        // The replay is recorded, not silently swallowed.
        expect(mockPrisma.integrationWebhookEvent.create).toHaveBeenCalledTimes(1);
        const { data } = mockPrisma.integrationWebhookEvent.create.mock.calls[0][0];
        expect(data).toMatchObject({ tenantId: 't-1', status: 'ignored' });
        expect(data.payloadJson).toEqual({ sizeBytes: makeInput().rawBody.length });
        expect(data.headersJson).toBeUndefined();
    });

    it('an UNVERIFIED replay cannot suppress a genuine delivery', async () => {
        // The poisoning case, stated directly: the dedupe query must only
        // consider rows that reached `processed`. An attacker's row never does.
        mockRegistry.getProvider.mockReturnValueOnce(mockProviderImpl);
        mockPrisma.integrationWebhookEvent.create.mockResolvedValueOnce({ id: 'evt-new' });
        mockPrisma.integrationConnection.findMany.mockResolvedValueOnce([
            { id: 'c-1', tenantId: 't-1', secretEncrypted: '{"webhookSecret":"s1"}', configJson: {} },
        ]);
        mockPrisma.integrationWebhookEvent.findFirst.mockResolvedValueOnce(null);
        mockPrisma.integrationWebhookEvent.update.mockResolvedValue({});
        _isWebhookProvider = false;

        await processIncomingWebhook(makeInput());

        const dedupeQuery = mockPrisma.integrationWebhookEvent.findFirst.mock.calls[0][0];
        // Only `processed`, which an unverified delivery never reaches.
        expect(dedupeQuery.where.status).toBe('processed');
        // And scoped to the resolved tenant, so one tenant cannot suppress another.
        expect(dedupeQuery.where.tenantId).toBe('t-1');
    });

    it('returns error when event persistence fails', async () => {
        mockRegistry.getProvider.mockReturnValueOnce(mockProviderImpl);
        mockPrisma.integrationWebhookEvent.findFirst.mockResolvedValueOnce(null);
        mockPrisma.integrationConnection.findMany.mockResolvedValueOnce([
            { id: 'c-1', tenantId: 't-1', secretEncrypted: '{"webhookSecret":"s1"}', configJson: {} },
        ]);
        mockPrisma.integrationWebhookEvent.create.mockRejectedValueOnce(new Error('db down'));

        const result = await processIncomingWebhook(makeInput());

        expect(result).toMatchObject({ status: 'error', errorMessage: 'Failed to persist event' });
    });

    it('returns ignored when no enabled connections exist for the provider', async () => {
        mockRegistry.getProvider.mockReturnValueOnce(mockProviderImpl);
        mockPrisma.integrationWebhookEvent.findFirst.mockResolvedValueOnce(null);
        mockPrisma.integrationWebhookEvent.create.mockResolvedValueOnce({ id: 'evt-1' });
        mockPrisma.integrationConnection.findMany.mockResolvedValueOnce([]);
        mockPrisma.integrationWebhookEvent.update.mockResolvedValueOnce({});

        const result = await processIncomingWebhook(makeInput());

        expect(result).toEqual({
            status: 'ignored', eventId: 'evt-1', reason: 'no_connections',
        });
        // The receipt is still durable, without anything the sender wrote.
        expect(mockPrisma.integrationWebhookEvent.create).toHaveBeenCalledWith({
            data: {
                provider: 'github',
                payloadHash: expect.stringMatching(/^[0-9a-f]{64}$/),
                payloadJson: { sizeBytes: makeInput().rawBody.length },
                status: 'ignored',
                errorMessage: 'No active connections for provider',
            },
        });
    });
});

// ──────────────────────────────────────────────────────────────────────
// Signature verification → auth_failed branches
// ──────────────────────────────────────────────────────────────────────
describe('processIncomingWebhook — signature verification', () => {
    it('returns auth_failed when no connection passes signature verification', async () => {
        mockRegistry.getProvider.mockReturnValueOnce(mockProviderImpl);
        mockPrisma.integrationWebhookEvent.findFirst.mockResolvedValueOnce(null);
        mockPrisma.integrationWebhookEvent.create.mockResolvedValueOnce({ id: 'evt-1' });
        mockPrisma.integrationConnection.findMany.mockResolvedValueOnce([
            { id: 'c-1', tenantId: 't-1', secretEncrypted: '{"webhookSecret":"s1"}', configJson: {} },
        ]);
        // Signature verification setup: extract returns truthy but
        // verify returns false.
        mockExtractSig.mockReturnValue('sig-bad');
        mockVerifyGitHub.mockReturnValue(false);
        mockPrisma.integrationWebhookEvent.update.mockResolvedValueOnce({});

        const result = await processIncomingWebhook(
            makeInput({ headers: { 'x-hub-signature-256': 'sha256=...' } }),
        );

        expect(result).toEqual({ status: 'auth_failed', eventId: 'evt-1' });
        expect(mockPrisma.integrationWebhookEvent.create).toHaveBeenCalledTimes(1);
        expect(mockPrisma.integrationWebhookEvent.create).toHaveBeenCalledWith({
            data: {
                provider: 'github',
                payloadHash: expect.stringMatching(/^[0-9a-f]{64}$/),
                payloadJson: { sizeBytes: makeInput().rawBody.length },
                status: 'error',
                errorMessage: expect.stringMatching(/signature verification failed/i),
            },
        });
    });

    it('answers a refusal the same when the hour already holds enough refused rows', async () => {
        mockRegistry.getProvider.mockReturnValueOnce(mockProviderImpl);
        mockExtractSig.mockReturnValue(null);
        mockPrisma.integrationWebhookEvent.count.mockResolvedValue(UNVERIFIED_ROWS_PER_HOUR);

        const result = await processIncomingWebhook(makeInput());

        expect(result).toEqual({ status: 'auth_failed', eventId: undefined });
        expect(mockPrisma.integrationWebhookEvent.create).not.toHaveBeenCalled();
    });

    it('answers a refusal the same when the record of it cannot be written', async () => {
        mockRegistry.getProvider.mockReturnValueOnce(mockProviderImpl);
        mockExtractSig.mockReturnValue(null);
        mockPrisma.integrationWebhookEvent.create.mockRejectedValueOnce(new Error('db down'));

        const result = await processIncomingWebhook(makeInput());

        expect(result).toEqual({ status: 'auth_failed', eventId: undefined });
    });

    it('NO-SECRET branch now REJECTS the webhook (fail closed)', async () => {
        // This test previously asserted the opposite and was named
        // "...ALLOWS the webhook to proceed (operator responsibility)".
        // It pinned the vulnerability: a connection with no configured secret
        // verified as `true`, so with an unscoped connection lookup that broke
        // on first match, ONE secretless tenant became the catch-all for any
        // forged webhook for that provider.
        //
        // Inverted deliberately. The old behaviour is not a dev-mode
        // convenience worth keeping — it is unauthenticated write access.
        mockRegistry.getProvider.mockReturnValueOnce(mockProviderImpl);
        mockPrisma.integrationWebhookEvent.findFirst.mockResolvedValueOnce(null);
        mockPrisma.integrationWebhookEvent.create.mockResolvedValueOnce({ id: 'evt-1' });
        mockPrisma.integrationConnection.findMany.mockResolvedValueOnce([
            { id: 'c-1', tenantId: 't-1', secretEncrypted: '{}', configJson: {} },
        ]);
        mockPrisma.integrationWebhookEvent.update.mockResolvedValueOnce({});
        _isWebhookProvider = false;

        const result = await processIncomingWebhook(makeInput());

        expect(result).toMatchObject({ status: 'auth_failed' });
    });

    it('resolves the tenant from IntegrationConnection (NEVER from the caller)', async () => {
        // Compliance-critical: the tenantId on the event row comes
        // from the connection lookup, not from any caller-supplied
        // value. This is the cross-tenant defense.
        mockRegistry.getProvider.mockReturnValueOnce(mockProviderImpl);
        mockPrisma.integrationWebhookEvent.findFirst.mockResolvedValueOnce(null);
        mockPrisma.integrationWebhookEvent.create.mockResolvedValueOnce({ id: 'evt-1' });
        mockPrisma.integrationConnection.findMany.mockResolvedValueOnce([
            { id: 'c-1', tenantId: 'resolved-tenant-A', secretEncrypted: '{\"webhookSecret\":\"s1\"}', configJson: {} },
        ]);
        mockPrisma.integrationWebhookEvent.update.mockResolvedValue({});

        await processIncomingWebhook(makeInput());

        // The event is created under the resolved tenant.
        expect(mockPrisma.integrationWebhookEvent.create.mock.calls[0][0].data.tenantId)
            .toBe('resolved-tenant-A');
    });
});

// ──────────────────────────────────────────────────────────────────────
// Provider-impl dispatch + automation-key fan-out
// ──────────────────────────────────────────────────────────────────────
describe('processIncomingWebhook — provider dispatch', () => {
    function setupHappyPath(opts: { triggeredKeys?: string[]; eventType?: string | null } = {}) {
        mockRegistry.getProvider.mockReturnValueOnce(mockProviderImpl);
        mockPrisma.integrationWebhookEvent.findFirst.mockResolvedValueOnce(null);
        mockPrisma.integrationWebhookEvent.create.mockResolvedValueOnce({
            id: 'evt-1',
            eventType: opts.eventType === undefined ? 'opened' : opts.eventType,
        });
        mockPrisma.integrationConnection.findMany.mockResolvedValueOnce([
            { id: 'c-1', tenantId: 't-1', secretEncrypted: '{"webhookSecret":"s1"}', configJson: {} },
        ]);
        mockExtractSig.mockReturnValue('sig-good');
        mockVerifyGitHub.mockReturnValue(true);
        mockPrisma.integrationWebhookEvent.update.mockResolvedValue({});
        _isWebhookProvider = true;
        mockProviderImpl.verifyWebhookSignature.mockReturnValue(true);
        mockProviderImpl.handleWebhook.mockResolvedValueOnce({
            status: 'ok',
            triggeredKeys: opts.triggeredKeys ?? [],
        });
    }

    it('returns auth_failed when providerImpl.verifyWebhookSignature returns false', async () => {
        mockRegistry.getProvider.mockReturnValueOnce(mockProviderImpl);
        mockPrisma.integrationWebhookEvent.findFirst.mockResolvedValueOnce(null);
        mockPrisma.integrationWebhookEvent.create.mockResolvedValueOnce({ id: 'evt-1' });
        mockPrisma.integrationConnection.findMany.mockResolvedValueOnce([
            { id: 'c-1', tenantId: 't-1', secretEncrypted: '{"webhookSecret":"s1"}', configJson: {} },
        ]);
        mockExtractSig.mockReturnValue('sig-good');
        mockVerifyGitHub.mockReturnValue(true);
        mockPrisma.integrationWebhookEvent.update.mockResolvedValue({});
        _isWebhookProvider = true;
        mockProviderImpl.verifyWebhookSignature.mockReturnValueOnce(false);

        const result = await processIncomingWebhook(makeInput());

        // Second-layer (provider-specific) verification can reject
        // even after the generic HMAC passed — providers may have
        // additional checks (timestamp window, payload shape). It runs before
        // the event is stored, so the row it leaves is a refusal's.
        expect(result).toEqual({ status: 'auth_failed', eventId: 'evt-1' });
        const { data } = mockPrisma.integrationWebhookEvent.create.mock.calls[0][0];
        expect(data.tenantId).toBeUndefined();
        expect(data.payloadJson).toEqual({ sizeBytes: makeInput().rawBody.length });
    });

    it('catches providerImpl.handleWebhook errors → status=error + propagated message', async () => {
        mockRegistry.getProvider.mockReturnValueOnce(mockProviderImpl);
        mockPrisma.integrationWebhookEvent.findFirst.mockResolvedValueOnce(null);
        mockPrisma.integrationWebhookEvent.create.mockResolvedValueOnce({ id: 'evt-1' });
        mockPrisma.integrationConnection.findMany.mockResolvedValueOnce([
            { id: 'c-1', tenantId: 't-1', secretEncrypted: '{"webhookSecret":"s1"}', configJson: {} },
        ]);
        mockExtractSig.mockReturnValue('sig-good');
        mockVerifyGitHub.mockReturnValue(true);
        mockPrisma.integrationWebhookEvent.update.mockResolvedValue({});
        _isWebhookProvider = true;
        mockProviderImpl.verifyWebhookSignature.mockReturnValue(true);
        mockProviderImpl.handleWebhook.mockRejectedValueOnce(new Error('provider exploded'));

        const result = await processIncomingWebhook(makeInput());

        expect(result).toEqual({
            status: 'error', eventId: 'evt-1', errorMessage: 'provider exploded',
        });
    });

    it('returns processed with 0 counts when handleWebhook returns no triggeredKeys', async () => {
        setupHappyPath({ triggeredKeys: [] });

        const result = await processIncomingWebhook(makeInput());

        expect(result).toMatchObject({
            status: 'processed', eventId: 'evt-1',
            executionsCreated: 0, evidenceCreated: 0,
        });
        expect(mockPrisma.integrationExecution.create).not.toHaveBeenCalled();
        expect(mockPrisma.evidence.create).not.toHaveBeenCalled();
    });

    it('creates execution + evidence per (triggeredKey × matching control)', async () => {
        // Fan-out logic: for each triggered automationKey we find
        // every control in the tenant with matching automationKey
        // and create both an execution row + an evidence row.
        setupHappyPath({ triggeredKeys: ['build-passed', 'tests-ran'] });
        mockPrisma.control.findMany
            .mockResolvedValueOnce([{ id: 'ctrl-1', name: 'Build OK' }])
            .mockResolvedValueOnce([
                { id: 'ctrl-2', name: 'Tests' },
                { id: 'ctrl-3', name: 'Tests Lint' },
            ]);
        mockPrisma.integrationExecution.create
            .mockResolvedValue({ id: 'exec-1' });
        // Evidence↔Control join: the code reads evidence.id to build the link.
        mockPrisma.evidence.create.mockResolvedValue({ id: 'ev-1' });

        const result = await processIncomingWebhook(makeInput());

        // 1 + 2 = 3 controls match across the 2 keys.
        expect(result).toMatchObject({
            status: 'processed',
            executionsCreated: 3,
            evidenceCreated: 3,
        });
        expect(mockPrisma.integrationExecution.create).toHaveBeenCalledTimes(3);
        expect(mockPrisma.evidence.create).toHaveBeenCalledTimes(3);
    });

    it('creates that evidence SUBMITTED — it does not pre-approve it', async () => {
        // Webhook-authored evidence was written `status: 'APPROVED'`, which put
        // rows into the compliance record as reviewed without any human seeing
        // them AND bypassed the evidence state machine outright:
        // EVIDENCE_TRANSITIONS permits APPROVED only from SUBMITTED, and only
        // through reviewEvidence, which also enforces segregation of duties.
        setupHappyPath({ triggeredKeys: ['build-passed'] });
        mockPrisma.control.findMany.mockResolvedValueOnce([
            { id: 'ctrl-1', name: 'Build OK' },
        ]);
        mockPrisma.integrationExecution.create.mockResolvedValue({ id: 'exec-1' });
        mockPrisma.evidence.create.mockResolvedValue({ id: 'ev-1' });

        await processIncomingWebhook(makeInput());

        const data = mockPrisma.evidence.create.mock.calls[0][0].data;
        expect(data.status).toBe('SUBMITTED');
        expect(data.status).not.toBe('APPROVED');
        // Still tenant-scoped and still linked to the control it evidences.
        expect(data.tenantId).toBe('t-1');
        expect(mockPrisma.evidenceControlLink.create).toHaveBeenCalledWith(
            expect.objectContaining({
                data: expect.objectContaining({ evidenceId: 'ev-1', controlId: 'ctrl-1' }),
            }),
        );
    });

    it("stores the sender's event type, and the triggered key, without their markup", async () => {
        // The event type is the webhook body's own `action` / `event_type`,
        // persisted unchanged; a hostile sender must not get markup into the
        // Evidence row built from it. The automation key is the provider's
        // return value and a tenant's control key, so it is sanitised too.
        setupHappyPath({
            triggeredKeys: ['github.<b>branch_protection</b>'],
            eventType: 'opened<img src=x onerror=alert(1)>',
        });
        mockPrisma.control.findMany.mockResolvedValueOnce([{ id: 'ctrl-1', name: 'Branch protection' }]);
        mockPrisma.integrationExecution.create.mockResolvedValue({ id: 'exec-1' });
        mockPrisma.evidence.create.mockResolvedValue({ id: 'ev-1' });

        await processIncomingWebhook(makeInput());

        const data = mockPrisma.evidence.create.mock.calls[0][0].data;
        expect(data.title).toBe('[github] Webhook: github.branch_protection');
        expect(data.content).toBe(
            'Automated evidence from github webhook event.\nEvent type: opened\nExecution ID: exec-1',
        );
    });

    it("says 'unknown' for an event type that is blank once sanitised", async () => {
        setupHappyPath({ triggeredKeys: ['build-passed'], eventType: '<b></b>' });
        mockPrisma.control.findMany.mockResolvedValueOnce([{ id: 'ctrl-1', name: 'Build OK' }]);
        mockPrisma.integrationExecution.create.mockResolvedValue({ id: 'exec-1' });
        mockPrisma.evidence.create.mockResolvedValue({ id: 'ev-1' });

        await processIncomingWebhook(makeInput());

        expect(mockPrisma.evidence.create.mock.calls[0][0].data.content).toBe(
            'Automated evidence from github webhook event.\nEvent type: unknown\nExecution ID: exec-1',
        );
    });

    it('returns processed (no fan-out) when isWebhookEventProvider is false', async () => {
        // Provider impl exists but doesn't support the WebhookEvent
        // interface — we still verify the signature (above) and
        // finalize the event row, just no provider-specific dispatch.
        mockRegistry.getProvider.mockReturnValueOnce(mockProviderImpl);
        mockPrisma.integrationWebhookEvent.findFirst.mockResolvedValueOnce(null);
        mockPrisma.integrationWebhookEvent.create.mockResolvedValueOnce({ id: 'evt-1' });
        mockPrisma.integrationConnection.findMany.mockResolvedValueOnce([
            { id: 'c-1', tenantId: 't-1', secretEncrypted: '{"webhookSecret":"s1"}', configJson: {} },
        ]);
        mockExtractSig.mockReturnValue('sig-good');
        mockVerifyGitHub.mockReturnValue(true);
        mockPrisma.integrationWebhookEvent.update.mockResolvedValue({});
        _isWebhookProvider = false;

        const result = await processIncomingWebhook(makeInput());

        expect(result.status).toBe('processed');
        expect(mockProviderImpl.handleWebhook).not.toHaveBeenCalled();
    });
});

// ──────────────────────────────────────────────────────────────────────
// Sync orchestrator branch + best-effort swallow
// ──────────────────────────────────────────────────────────────────────
describe('processIncomingWebhook — orchestrator dispatch', () => {
    it('dispatches to the sync orchestrator when integrationRegistry.has(provider)', async () => {
        mockRegistry.getProvider.mockReturnValueOnce(mockProviderImpl);
        mockPrisma.integrationWebhookEvent.findFirst.mockResolvedValueOnce(null);
        mockPrisma.integrationWebhookEvent.create.mockResolvedValueOnce({ id: 'evt-1', eventType: 'push' });
        mockPrisma.integrationConnection.findMany.mockResolvedValueOnce([
            { id: 'c-1', tenantId: 't-1', secretEncrypted: '{\"webhookSecret\":\"s1\"}', configJson: { repo: 'a/b' } },
        ]);
        mockPrisma.integrationWebhookEvent.update.mockResolvedValue({});
        _isWebhookProvider = false;
        mockIntegrationRegistry.has.mockReturnValue(true);
        mockIntegrationRegistry.createOrchestrator.mockReturnValue(mockOrchestrator);
        mockOrchestrator.handleWebhookEvent.mockResolvedValueOnce({
            processed: true, syncCount: 2, results: [{ action: 'created' }, { action: 'updated' }],
        });

        const result = await processIncomingWebhook(makeInput());

        expect(result.status).toBe('processed');
        expect(mockIntegrationRegistry.createOrchestrator).toHaveBeenCalledWith(
            'github',
            expect.objectContaining({
                config: expect.objectContaining({ repo: 'a/b' }),
            }),
        );
        expect(mockOrchestrator.handleWebhookEvent).toHaveBeenCalledTimes(1);
    });

    it('SWALLOWS orchestrator failure (best-effort follow-on; webhook still returns processed)', async () => {
        // The orchestrator dispatch is best-effort. The webhook's
        // primary contract (persist + verify + dispatch + create
        // evidence) has already succeeded above; a sync failure
        // shouldn't surface as a 500.
        mockRegistry.getProvider.mockReturnValueOnce(mockProviderImpl);
        mockPrisma.integrationWebhookEvent.findFirst.mockResolvedValueOnce(null);
        mockPrisma.integrationWebhookEvent.create.mockResolvedValueOnce({ id: 'evt-1' });
        mockPrisma.integrationConnection.findMany.mockResolvedValueOnce([
            { id: 'c-1', tenantId: 't-1', secretEncrypted: '{"webhookSecret":"s1"}', configJson: {} },
        ]);
        mockPrisma.integrationWebhookEvent.update.mockResolvedValue({});
        _isWebhookProvider = false;
        mockIntegrationRegistry.has.mockReturnValue(true);
        mockIntegrationRegistry.createOrchestrator.mockReturnValue(mockOrchestrator);
        mockOrchestrator.handleWebhookEvent.mockRejectedValueOnce(new Error('sync exploded'));

        const result = await processIncomingWebhook(makeInput());

        expect(result.status).toBe('processed');
    });

    it('does not call createOrchestrator if it returns null (provider has no orchestrator)', async () => {
        mockRegistry.getProvider.mockReturnValueOnce(mockProviderImpl);
        mockPrisma.integrationWebhookEvent.findFirst.mockResolvedValueOnce(null);
        mockPrisma.integrationWebhookEvent.create.mockResolvedValueOnce({ id: 'evt-1' });
        mockPrisma.integrationConnection.findMany.mockResolvedValueOnce([
            { id: 'c-1', tenantId: 't-1', secretEncrypted: '{"webhookSecret":"s1"}', configJson: {} },
        ]);
        mockPrisma.integrationWebhookEvent.update.mockResolvedValue({});
        _isWebhookProvider = false;
        mockIntegrationRegistry.has.mockReturnValue(true);
        mockIntegrationRegistry.createOrchestrator.mockReturnValue(null);

        const result = await processIncomingWebhook(makeInput());

        expect(result.status).toBe('processed');
        expect(mockOrchestrator.handleWebhookEvent).not.toHaveBeenCalled();
    });
});

// ──────────────────────────────────────────────────────────────────────
// Helper-level branches via dispatch coverage
// ──────────────────────────────────────────────────────────────────────
describe('processIncomingWebhook — helper branch coverage via dispatch', () => {
    it('decryptWebhookSecret: an unparseable secret REJECTS rather than falling back', async () => {
        // Previously named "...falls back to empty secrets": a secret that
        // could not be parsed collapsed to `{}`, which then verified as `true`
        // under the fail-open branch. So a corrupted secret was indistinguishable
        // from a correctly-signed request. It now reports `malformed` and the
        // connection is skipped.
        mockRegistry.getProvider.mockReturnValueOnce(mockProviderImpl);
        mockPrisma.integrationWebhookEvent.findFirst.mockResolvedValueOnce(null);
        mockPrisma.integrationWebhookEvent.create.mockResolvedValueOnce({ id: 'evt-1' });
        mockPrisma.integrationConnection.findMany.mockResolvedValueOnce([
            { id: 'c-1', tenantId: 't-1', secretEncrypted: 'not-json{', configJson: {} },
        ]);
        mockPrisma.integrationWebhookEvent.update.mockResolvedValueOnce({});

        const result = await processIncomingWebhook(makeInput());

        expect(result).toMatchObject({ status: 'auth_failed' });
    });

    it('getWebhookSecret: picks any of the 4 supported key-name aliases', async () => {
        // Each iteration covers one of the 4 fallback keys
        // (webhookSecret / webhook_secret / secret / signingSecret).
        // Picking `signingSecret` covers the last branch of the
        // for-of loop.
        mockRegistry.getProvider.mockReturnValueOnce(mockProviderImpl);
        mockPrisma.integrationWebhookEvent.findFirst.mockResolvedValueOnce(null);
        mockPrisma.integrationWebhookEvent.create.mockResolvedValueOnce({ id: 'evt-1' });
        mockPrisma.integrationConnection.findMany.mockResolvedValueOnce([
            { id: 'c-1', tenantId: 't-1', secretEncrypted: '{"signingSecret":"s1"}', configJson: {} },
        ]);
        mockExtractSig.mockReturnValue('sig-good');
        mockVerifyGitHub.mockReturnValue(true);
        mockPrisma.integrationWebhookEvent.update.mockResolvedValue({});
        _isWebhookProvider = false;

        const result = await processIncomingWebhook(makeInput());

        expect(result.status).toBe('processed');
    });

    it('verifyProviderSignature: generic-HMAC branch (non-github, non-gitlab provider)', async () => {
        mockRegistry.getProvider.mockReturnValueOnce(mockProviderImpl);
        mockPrisma.integrationWebhookEvent.findFirst.mockResolvedValueOnce(null);
        mockPrisma.integrationWebhookEvent.create.mockResolvedValueOnce({ id: 'evt-1' });
        mockPrisma.integrationConnection.findMany.mockResolvedValueOnce([
            { id: 'c-1', tenantId: 't-1', secretEncrypted: '{"secret":"s1"}', configJson: {} },
        ]);
        mockExtractSig.mockReturnValue('sig-good');
        mockVerifyHmac.mockReturnValue(true);
        mockPrisma.integrationWebhookEvent.update.mockResolvedValue({});
        _isWebhookProvider = false;

        const result = await processIncomingWebhook(makeInput({ provider: 'stripe' }));

        expect(result.status).toBe('processed');
        expect(mockVerifyHmac).toHaveBeenCalled();
        expect(mockVerifyGitHub).not.toHaveBeenCalled();
    });

    it('verifyProviderSignature: gitlab branch uses token comparison', async () => {
        mockRegistry.getProvider.mockReturnValueOnce(mockProviderImpl);
        mockPrisma.integrationWebhookEvent.findFirst.mockResolvedValueOnce(null);
        mockPrisma.integrationWebhookEvent.create.mockResolvedValueOnce({ id: 'evt-1' });
        mockPrisma.integrationConnection.findMany.mockResolvedValueOnce([
            { id: 'c-1', tenantId: 't-1', secretEncrypted: '{"webhookSecret":"glab-token"}', configJson: {} },
        ]);
        mockExtractSig.mockReturnValue('any');
        mockPrisma.integrationWebhookEvent.update.mockResolvedValue({});
        _isWebhookProvider = false;

        const result = await processIncomingWebhook(
            makeInput({ provider: 'gitlab', headers: { 'x-gitlab-token': 'glab-token' } }),
        );

        expect(result.status).toBe('processed');
        // GitLab branch never calls HMAC verify or GitHub verify.
        expect(mockVerifyHmac).not.toHaveBeenCalled();
        expect(mockVerifyGitHub).not.toHaveBeenCalled();
    });

    it('verifyProviderSignature: a gitlab token that differs is refused', async () => {
        mockRegistry.getProvider.mockReturnValueOnce(mockProviderImpl);
        mockPrisma.integrationWebhookEvent.create.mockResolvedValueOnce({ id: 'evt-1' });
        mockPrisma.integrationConnection.findMany.mockResolvedValueOnce([
            { id: 'c-1', tenantId: 't-1', secretEncrypted: '{"webhookSecret":"glab-token"}', configJson: {} },
        ]);
        mockExtractSig.mockReturnValue('any');

        const result = await processIncomingWebhook(
            makeInput({ provider: 'gitlab', headers: { 'x-gitlab-token': 'glab-toke' } }),
        );

        expect(result.status).toBe('auth_failed');
    });

    it('refuses a delivery with no signature before opening any connection secret', async () => {
        mockRegistry.getProvider.mockReturnValueOnce(mockProviderImpl);
        mockPrisma.integrationWebhookEvent.create.mockResolvedValueOnce({ id: 'evt-1' });
        mockPrisma.integrationConnection.findMany.mockResolvedValueOnce([
            { id: 'c-1', tenantId: 't-1', secretEncrypted: '{"webhookSecret":"s1"}', configJson: {} },
        ]);
        mockExtractSig.mockReturnValue(null);

        const result = await processIncomingWebhook(makeInput());

        expect(result.status).toBe('auth_failed');
        expect(mockPrisma.integrationConnection.findMany).not.toHaveBeenCalled();
        expect(mockDecryptField).not.toHaveBeenCalled();
    });

    it('stores only the headers that name the delivery, never one that authenticates it', async () => {
        mockRegistry.getProvider.mockReturnValueOnce(mockProviderImpl);
        mockPrisma.integrationWebhookEvent.findFirst.mockResolvedValueOnce(null);
        mockPrisma.integrationWebhookEvent.create.mockResolvedValueOnce({ id: 'evt-1' });
        mockPrisma.integrationConnection.findMany.mockResolvedValueOnce([
            { id: 'c-1', tenantId: 't-1', secretEncrypted: '{"webhookSecret":"s1"}', configJson: {} },
        ]);
        mockPrisma.integrationWebhookEvent.update.mockResolvedValue({});

        await processIncomingWebhook(makeInput({
            headers: {
                'authorization': 'Bearer secret-token',
                'x-api-key': 'mykey',
                'cookie': 'session=abc',
                'x-gitlab-token': 'glab-token',
                'x-hub-signature-256': 'sha256=aa',
                'x-inflect-signature': 'bb',
                'x-unlisted-header': 'cc',
                'content-type': 'application/json',
                'x-github-event': 'branch_protection_rule',
            },
        }));

        expect(mockPrisma.integrationWebhookEvent.create.mock.calls[0][0].data.headersJson).toEqual({
            'content-type': 'application/json',
            'x-github-event': 'branch_protection_rule',
        });
    });
});

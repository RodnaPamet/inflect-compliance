/**
 * What the integration metrics module actually EMITS.
 *
 * `tests/unit/integration-metrics.test.ts` runs the recorders against the OTel
 * noop meter, so all it can say is that they do not throw. Most callers mock
 * this module away, so nothing else sees what a recorder decides: which
 * instrument it reaches, the value it adds, and the exact label set. The label
 * set is where the decisions live here: a riskTier that is null reads
 * `unscored`, a boolean becomes the string a dashboard filters on, an outcome is
 * lower-cased before it becomes a series, and a count of zero or less adds
 * nothing rather than a zero point.
 *
 * This file installs a RECORDING meter in place of the noop one, as
 * `metrics-emission.test.ts` does for `metrics.ts`, and drives the freshness
 * gauge's scrape callback, which the noop meter never calls.
 */

interface Emission {
    instrument: string;
    value: number;
    attrs: Record<string, unknown> | undefined;
}

const adds: Emission[] = [];
const records: Emission[] = [];
type ObserveResult = { observe: (value: number, attrs?: Record<string, unknown>) => void };
type GaugeCallback = (result: ObserveResult) => void | Promise<void>;
const gaugeCallbacks = new Map<string, GaugeCallback[]>();
/**
 * One entry per instrument CONSTRUCTION, never cleared: the lazy getters cache
 * at module scope, so the invariant is one construction per instrument for the
 * whole file (checked last).
 */
const instrumentCreations: string[] = [];

jest.mock('@opentelemetry/api', () => ({
    metrics: {
        // The observable registry asks which provider a gauge bound to.
        getMeterProvider() {
            return this;
        },
        getMeter: () => ({
            createCounter: (name: string) => (instrumentCreations.push(name), {
                add: (value: number, attrs?: Record<string, unknown>) => {
                    adds.push({ instrument: name, value, attrs });
                },
            }),
            createHistogram: (name: string) => (instrumentCreations.push(name), {
                record: (value: number, attrs?: Record<string, unknown>) => {
                    records.push({ instrument: name, value, attrs });
                },
            }),
            createObservableGauge: (name: string) => ({
                addCallback: (cb: GaugeCallback) => {
                    gaugeCallbacks.set(name, [...(gaugeCallbacks.get(name) ?? []), cb]);
                },
            }),
        }),
    },
}));

import {
    recordCheckOutcome,
    startIntegrationFreshnessReporting,
    _resetIntegrationFreshnessForTesting,
    recordSyncTruncated,
    recordSyncConflict,
    recordOutboundWrite,
    recordCalendarPushOutcome,
    recordCalendarConsentRevoked,
    recordIdentityWriteOutcome,
    recordIdentityBatchRefused,
    recordIdentityWritesUnsettled,
    recordHarnessScanOutcome,
    recordAnthropicWorkspaceValidation,
    recordMicrosoftAgent365Validation,
    recordAgent365TelemetryExport,
    recordAgent365MessageReply,
    recordModuleAgentRunResult,
    recordThirdPartyAppScanOutcome,
    recordAgentRuleScanOutcome,
    recordProbeRunOutcome,
    recordAgentReviewAttribution,
    recordAgentRecertPackPreparation,
    recordAuditNarrativeCapture,
    recordAuditNarrativeDispatch,
    recordScannerFindingsTruncated,
    recordLeaverPassOutcome,
    recordJoinerPassOutcome,
    recordLegacyReconcileOutcomes,
    recordLegacyAdjudicationVerdicts,
    recordLegacyAdjudicationNonVerdicts,
    recordLegacyAdjudicationLatency,
    recordLegacyAliasSuspensions,
    recordLegacyReviewDecision,
    recordLegacyReconcileRefused,
    recordIdentityLinkReconcile,
    recordLeaverNotification,
    recordIdentityDeprovisioned,
    recordDeprovisionRefused,
    recordDeviceReport,
    recordAiGeneration,
    recordIntegrationThrottled,
    recordIntegrationHttpAttempts,
    recordConnectionAuthState,
    recordQueueRetryBypass,
    recordDispatchEnqueueFailed,
    recordSyncLock,
    recordPolicyCardEvaluation,
    recordPolicyCardRefusal,
    recordToolManifestDrift,
    recordPeerCardCheck,
    recordExternalToolCall,
    recordTenantSkillMount,
    recordTenantSkillReview,
    recordA2aMessage,
    recordAgentKillRefusal,
    recordKillSwitchDrill,
    recordAgentOwnerOrphanPass,
    recordAgentServicePrincipalDisable,
    recordAgentCredentialHygiene,
    recordHarnessEstateStaleness,
    recordSigningDirectoryCheck,
    recordAgentFingerprintPass,
    recordAgentFingerprintBaselineAccepted,
    recordWorkpaperReviewSweep,
    recordAgentBreakerVerdict,
    recordAgentBreakerTrip,
    recordAgentBreakerRefusal,
    recordAgentBreakerClose,
    recordIntegrationPassportSweep,
    recordVendorTlsFetch,
    recordKnowledgeIndexRun,
    recordKnowledgeIndexParse,
    recordAuditPackSnapshotEncryption,
    recordManagedAgentsCleanup,
    recordManagedAgentsLostDelete,
    recordManagedAgentsFailedDeleteRetry,
    recordManagedAgentsAbandonedSession,
    recordManagedAgentsWorkspaceHeader,
    recordNis2ExternalExtract,
    recordNis2ExternalUnpack,
    recordNis2ExternalEmbed,
    recordNis2ExternalEvaluation,
    recordModuleOutboxDispatch,
    recordCodeSandboxReconcile,
    recordInboundSignature,
} from '@/lib/observability/integration-metrics';

const addsTo = (instrument: string) =>
    adds.filter((e) => e.instrument === instrument).map(({ value, attrs }) => ({ value, attrs }));
const recordsTo = (instrument: string) =>
    records.filter((e) => e.instrument === instrument).map(({ value, attrs }) => ({ value, attrs }));

/** The one gauge callback registered so far for `name`, run against a fresh collector. */
async function scrape(name: string, index = 0): Promise<Array<{ value: number; attrs: unknown }>> {
    const observed: Array<{ value: number; attrs: unknown }> = [];
    const cb = gaugeCallbacks.get(name)?.[index];
    if (!cb) throw new Error(`no callback registered for ${name}`);
    await cb({ observe: (value, attrs) => observed.push({ value, attrs }) });
    return observed;
}

beforeEach(() => {
    adds.length = 0;
    records.length = 0;
});

afterEach(() => {
    jest.restoreAllMocks();
});

describe('integration checks and their freshness', () => {
    it('counts each outcome, and times it only when a duration was given', () => {
        recordCheckOutcome({ provider: 'okta', checkType: 'mfa_enforced', status: 'PASSED', durationMs: 12 });
        recordCheckOutcome({ provider: 'aws-posture', checkType: 'soc2', status: 'NOT_APPLICABLE' });

        expect(addsTo('integration.check.outcome')).toEqual([
            { value: 1, attrs: { provider: 'okta', 'check.type': 'mfa_enforced', status: 'PASSED' } },
            { value: 1, attrs: { provider: 'aws-posture', 'check.type': 'soc2', status: 'NOT_APPLICABLE' } },
        ]);
        expect(recordsTo('integration.check.duration')).toEqual([
            { value: 12, attrs: { provider: 'okta', 'check.type': 'mfa_enforced', status: 'PASSED' } },
        ]);
    });

    it('reports whole seconds since each provider last reported, and never a negative age', async () => {
        _resetIntegrationFreshnessForTesting();
        jest.spyOn(Date, 'now').mockReturnValueOnce(1_000_000).mockReturnValueOnce(2_000_000);
        recordCheckOutcome({ provider: 'okta', checkType: 'c', status: 'PASSED' });
        recordCheckOutcome({ provider: 'entra-id', checkType: 'c', status: 'FAILED' });

        startIntegrationFreshnessReporting(() => 1_090_400);
        const callbacks = gaugeCallbacks.get('integration.check.staleness_seconds') ?? [];
        // okta last reported 90.4 s earlier; entra-id's report is "in the future"
        // of this clock, which reads as just reported, not as a negative age.
        expect(await scrape('integration.check.staleness_seconds', callbacks.length - 1)).toEqual([
            { value: 90, attrs: { provider: 'okta' } },
            { value: 0, attrs: { provider: 'entra-id' } },
        ]);
    });

    it('registers the gauge once until reset, and a failing clock observes nothing rather than throwing', async () => {
        _resetIntegrationFreshnessForTesting();
        const before = gaugeCallbacks.get('integration.check.staleness_seconds')?.length ?? 0;
        recordCheckOutcome({ provider: 'okta', checkType: 'c', status: 'PASSED' });

        startIntegrationFreshnessReporting(() => {
            throw new Error('clock unavailable');
        });
        startIntegrationFreshnessReporting(() => 0);
        expect(gaugeCallbacks.get('integration.check.staleness_seconds')).toHaveLength(before + 1);

        await expect(scrape('integration.check.staleness_seconds', before)).resolves.toEqual([]);
    });

    it('forgets every provider on reset', async () => {
        recordCheckOutcome({ provider: 'okta', checkType: 'c', status: 'PASSED' });
        _resetIntegrationFreshnessForTesting();
        // No clock given: the gauge reads the wall clock.
        startIntegrationFreshnessReporting();
        const callbacks = gaugeCallbacks.get('integration.check.staleness_seconds') ?? [];
        expect(await scrape('integration.check.staleness_seconds', callbacks.length - 1)).toEqual([]);
    });
});

describe('sync, outbound writes and calendars', () => {
    it('labels each by provider and what happened', () => {
        recordSyncTruncated({ provider: 'okta' });
        recordSyncTruncated({ provider: 'workday' });
        recordSyncConflict({ provider: 'jira', direction: 'pull', resolution: 'remote_wins' });
        recordSyncConflict({ provider: 'jira', direction: 'push', resolution: 'manual' });
        recordOutboundWrite({ provider: 'jira', action: 'created' });
        recordOutboundWrite({ provider: 'jira', action: 'conflict' });
        recordCalendarPushOutcome({ provider: 'google', outcome: 'pushed' });
        recordCalendarPushOutcome({ provider: 'microsoft', outcome: 'throttled' });
        recordCalendarConsentRevoked({ provider: 'google' });
        recordCalendarConsentRevoked({ provider: 'microsoft' });

        expect(addsTo('integration.sync.truncated').map((e) => e.attrs)).toEqual([
            { provider: 'okta' },
            { provider: 'workday' },
        ]);
        expect(addsTo('integration.sync.conflict').map((e) => e.attrs)).toEqual([
            { provider: 'jira', direction: 'pull', resolution: 'remote_wins' },
            { provider: 'jira', direction: 'push', resolution: 'manual' },
        ]);
        expect(addsTo('integration.outbound.write').map((e) => e.attrs)).toEqual([
            { provider: 'jira', action: 'created' },
            { provider: 'jira', action: 'conflict' },
        ]);
        expect(addsTo('calendar.push.outcome').map((e) => e.attrs)).toEqual([
            { provider: 'google', outcome: 'pushed' },
            { provider: 'microsoft', outcome: 'throttled' },
        ]);
        expect(addsTo('calendar.consent.revoked')).toEqual([
            { value: 1, attrs: { provider: 'google' } },
            { value: 1, attrs: { provider: 'microsoft' } },
        ]);
    });
});

describe('directory writes on the joiner and leaver path', () => {
    it('counts a write by provider, action and outcome', () => {
        recordIdentityWriteOutcome({ provider: 'entra-id', action: 'disable', outcome: 'APPLIED' });
        recordIdentityWriteOutcome({ provider: 'active-directory', action: 'create', outcome: 'REFUSED' });
        expect(addsTo('identity.write.outcome')).toEqual([
            { value: 1, attrs: { provider: 'entra-id', action: 'disable', outcome: 'APPLIED' } },
            { value: 1, attrs: { provider: 'active-directory', action: 'create', outcome: 'REFUSED' } },
        ]);
    });

    it('keeps the batch size out of a refused batch\'s labels', () => {
        recordIdentityBatchRefused({ provider: 'entra-id', proposed: 40, population: 50 });
        expect(addsTo('identity.write.batch_refused')).toEqual([{ value: 1, attrs: { provider: 'entra-id' } }]);
    });

    it('adds the unsettled count under the tenant it belongs to', () => {
        recordIdentityWritesUnsettled({ tenantId: 't-1', count: 3 });
        recordIdentityWritesUnsettled({ tenantId: 't-2', count: 1 });
        expect(addsTo('identity.write.unsettled')).toEqual([
            { value: 3, attrs: { tenant_id: 't-1' } },
            { value: 1, attrs: { tenant_id: 't-2' } },
        ]);
    });
});

describe('scan and probe-run submissions', () => {
    const cases = [
        ['agent_harness.scan.outcome', recordHarnessScanOutcome],
        ['third_party_app.scan.outcome', recordThirdPartyAppScanOutcome],
        ['agent_rule.scan.outcome', recordAgentRuleScanOutcome],
    ] as const;

    it.each(cases)('%s labels an ingested scan by completeness and a refused one by its reason', (instrument, record) => {
        record({ outcome: 'ingested', complete: true, empty: false });
        record({ outcome: 'refused', reason: 'SIGNATURE' });
        expect(addsTo(instrument)).toEqual([
            { value: 1, attrs: { outcome: 'ingested', complete: 'true', empty: 'false' } },
            { value: 1, attrs: { outcome: 'refused', reason: 'SIGNATURE' } },
        ]);
    });

    it('labels a probe run by whether it concluded, stopped and which contract it named', () => {
        recordProbeRunOutcome({ outcome: 'ingested', concluded: false, stopped: true, contract: 'scanent-probes/2' });
        recordProbeRunOutcome({ outcome: 'refused', reason: 'APPROVER_NOT_REGISTERED' });
        expect(addsTo('probe.run.outcome')).toEqual([
            { value: 1, attrs: { outcome: 'ingested', concluded: 'false', stopped: 'true', contract: 'scanent-probes/2' } },
            { value: 1, attrs: { outcome: 'refused', reason: 'APPROVER_NOT_REGISTERED' } },
        ]);
    });

    it('adds the number of findings dropped at the cap, and nothing when none were', () => {
        recordScannerFindingsTruncated({ source: 'sarif', dropped: 0 });
        recordScannerFindingsTruncated({ source: 'sarif', dropped: -2 });
        recordScannerFindingsTruncated({ source: 'sarif', dropped: 7 });
        recordScannerFindingsTruncated({ source: 'trivy', dropped: 1 });
        expect(addsTo('scanner.findings.truncated')).toEqual([
            { value: 7, attrs: { source: 'sarif' } },
            { value: 1, attrs: { source: 'trivy' } },
        ]);
    });
});

describe('agent workspaces, Agent 365 and the review captures', () => {
    it('labels connection tests and exports by their outcome', () => {
        recordAnthropicWorkspaceValidation({ outcome: 'valid' });
        recordAnthropicWorkspaceValidation({ outcome: 'workspace_mismatch' });
        recordMicrosoftAgent365Validation({ outcome: 'valid' });
        recordMicrosoftAgent365Validation({ outcome: 'consent_missing' });
        recordAgent365TelemetryExport({ outcome: 'sent', reason: 'none' });
        recordAgent365TelemetryExport({ outcome: 'held', reason: 'not_active' });
        recordAgent365MessageReply({ outcome: 'HELD', kind: 'answer', reason: 'REPLIES_NOT_ACTIVE' });
        recordAgent365MessageReply({ outcome: 'SENT', kind: 'refusal', reason: 'none' });
        recordModuleAgentRunResult({ delivery: 'DELIVERED', module: 'PM', outcome: 'ANSWERED' });
        recordModuleAgentRunResult({ delivery: 'GAVE_UP', module: 'PM', outcome: 'NONE' });

        expect(addsTo('agent_workspace.validation.outcome').map((e) => e.attrs)).toEqual([
            { outcome: 'valid' },
            { outcome: 'workspace_mismatch' },
        ]);
        expect(addsTo('agent365.validation.outcome').map((e) => e.attrs)).toEqual([
            { outcome: 'valid' },
            { outcome: 'consent_missing' },
        ]);
        expect(addsTo('agent365.telemetry.export.outcome').map((e) => e.attrs)).toEqual([
            { outcome: 'sent', reason: 'none' },
            { outcome: 'held', reason: 'not_active' },
        ]);
        expect(addsTo('agent365.message.reply.outcome').map((e) => e.attrs)).toEqual([
            { outcome: 'HELD', kind: 'answer', reason: 'REPLIES_NOT_ACTIVE' },
            { outcome: 'SENT', kind: 'refusal', reason: 'none' },
        ]);
        expect(addsTo('module.agent_run.result.outcome').map((e) => e.attrs)).toEqual([
            { delivery: 'DELIVERED', module: 'PM', outcome: 'ANSWERED' },
            { delivery: 'GAVE_UP', module: 'PM', outcome: 'NONE' },
        ]);
    });

    it('lower-cases the outcome of the review attribution and both narrative counters', () => {
        recordAgentReviewAttribution({ outcome: 'STORED' });
        recordAgentReviewAttribution({ outcome: 'Unparseable' });
        recordAuditNarrativeCapture({ outcome: 'REFUSED_CODES' });
        recordAuditNarrativeCapture({ outcome: 'stored' });
        recordAuditNarrativeDispatch({ outcome: 'ENGINE_NOT_FLUE' });
        recordAuditNarrativeDispatch({ outcome: 'Started' });

        expect(addsTo('agentic.review_attribution.capture').map((e) => e.attrs)).toEqual([
            { outcome: 'stored' },
            { outcome: 'unparseable' },
        ]);
        expect(addsTo('agentic.audit_narrative.capture').map((e) => e.attrs)).toEqual([
            { outcome: 'refused_codes' },
            { outcome: 'stored' },
        ]);
        expect(addsTo('agentic.audit_narrative.dispatch').map((e) => e.attrs)).toEqual([
            { outcome: 'engine_not_flue' },
            { outcome: 'started' },
        ]);
    });

    it('labels a recertification pack by outcome and where it ran', () => {
        recordAgentRecertPackPreparation({ outcome: 'prepared', path: 'request' });
        recordAgentRecertPackPreparation({ outcome: 'queued', path: 'job' });
        expect(addsTo('agentic.recert_pack_preparation.outcome').map((e) => e.attrs)).toEqual([
            { outcome: 'prepared', path: 'request' },
            { outcome: 'queued', path: 'job' },
        ]);
    });
});

describe('leaver, joiner and legacy reconciliation', () => {
    it('labels each pass by provider and outcome', () => {
        recordLeaverPassOutcome({ provider: 'entra-id', outcome: 'completed' });
        recordLeaverPassOutcome({ provider: 'okta', outcome: 'no_fresh_links' });
        recordJoinerPassOutcome({ provider: 'entra-id', outcome: 'no_starters' });
        recordJoinerPassOutcome({ provider: 'active-directory', outcome: 'batch_over_cap' });
        recordIdentityLinkReconcile({ provider: 'okta', outcome: 'reconciled' });
        recordIdentityLinkReconcile({ provider: 'okta', outcome: 'skipped' });

        expect(addsTo('identity.leaver.pass').map((e) => e.attrs)).toEqual([
            { provider: 'entra-id', outcome: 'completed' },
            { provider: 'okta', outcome: 'no_fresh_links' },
        ]);
        expect(addsTo('identity.joiner.pass').map((e) => e.attrs)).toEqual([
            { provider: 'entra-id', outcome: 'no_starters' },
            { provider: 'active-directory', outcome: 'batch_over_cap' },
        ]);
        expect(addsTo('identity.link.reconcile').map((e) => e.attrs)).toEqual([
            { provider: 'okta', outcome: 'reconciled' },
            { provider: 'okta', outcome: 'skipped' },
        ]);
    });

    it('adds one series per outcome, verdict, reason and suspension, and nothing for an empty tally', () => {
        recordLegacyReconcileOutcomes({ provider: 'legacy-mcp', byOutcome: { LINKED: 4, UNMATCHED: 2 } });
        recordLegacyReconcileOutcomes({ provider: 'legacy-mcp', byOutcome: {} });
        recordLegacyAdjudicationVerdicts({ model: 'm', revision: 'r1', byClass: { SAME: 3, DIFFERENT: 1 } });
        recordLegacyAdjudicationVerdicts({ model: 'm', revision: 'r2', byClass: {} });
        recordLegacyAdjudicationNonVerdicts({ model: 'm', revision: 'r1', byReason: { UNSURE: 2 } });
        recordLegacyAdjudicationNonVerdicts({ model: 'm', revision: 'r1', byReason: { TIMEOUT: 1 } });
        recordLegacyAliasSuspensions({ provider: 'legacy-mcp', byReason: { RECREATED: 1, REKEYED: 2 } });
        recordLegacyAliasSuspensions({ provider: 'legacy-mcp', byReason: {} });

        expect(addsTo('legacy.reconcile.outcome')).toEqual([
            { value: 4, attrs: { provider: 'legacy-mcp', outcome: 'LINKED' } },
            { value: 2, attrs: { provider: 'legacy-mcp', outcome: 'UNMATCHED' } },
        ]);
        expect(addsTo('legacy.adjudication.verdict')).toEqual([
            { value: 3, attrs: { model: 'm', revision: 'r1', verdict: 'SAME' } },
            { value: 1, attrs: { model: 'm', revision: 'r1', verdict: 'DIFFERENT' } },
        ]);
        expect(addsTo('legacy.adjudication.non_verdict')).toEqual([
            { value: 2, attrs: { model: 'm', revision: 'r1', reason: 'UNSURE' } },
            { value: 1, attrs: { model: 'm', revision: 'r1', reason: 'TIMEOUT' } },
        ]);
        expect(addsTo('legacy.alias.suspension')).toEqual([
            { value: 1, attrs: { provider: 'legacy-mcp', reason: 'RECREATED' } },
            { value: 2, attrs: { provider: 'legacy-mcp', reason: 'REKEYED' } },
        ]);
    });

    it('records latency by model, and labels review decisions and refusals', () => {
        recordLegacyAdjudicationLatency({ model: 'm', latencyMs: 820 });
        recordLegacyAdjudicationLatency({ model: 'n', latencyMs: 15 });
        recordLegacyReviewDecision({ agreement: 'engine_leader', classification: 'EMPLOYEE', method: 'confirm' });
        recordLegacyReviewDecision({ agreement: 'deferred', classification: 'NONE', method: 'defer' });
        recordLegacyReconcileRefused({ provider: 'legacy-mcp', reason: 'ROSTER_STALE' });
        recordLegacyReconcileRefused({ provider: 'legacy-mcp', reason: 'SNAPSHOT_INCOMPLETE' });

        expect(recordsTo('legacy.adjudication.latency')).toEqual([
            { value: 820, attrs: { model: 'm' } },
            { value: 15, attrs: { model: 'n' } },
        ]);
        expect(addsTo('legacy.review.decision').map((e) => e.attrs)).toEqual([
            { agreement: 'engine_leader', classification: 'EMPLOYEE', method: 'confirm' },
            { agreement: 'deferred', classification: 'NONE', method: 'defer' },
        ]);
        expect(addsTo('legacy.reconcile.refused').map((e) => e.attrs)).toEqual([
            { provider: 'legacy-mcp', reason: 'ROSTER_STALE' },
            { provider: 'legacy-mcp', reason: 'SNAPSHOT_INCOMPLETE' },
        ]);
    });

    it('labels a leaver notification by audience and result', () => {
        recordLeaverNotification({ provider: 'okta', audience: 'IT', result: 'enqueued' });
        recordLeaverNotification({ provider: 'okta', audience: 'MANAGER', result: 'no_recipient' });
        expect(addsTo('identity.leaver.notification').map((e) => e.attrs)).toEqual([
            { provider: 'okta', audience: 'IT', result: 'enqueued' },
            { provider: 'okta', audience: 'MANAGER', result: 'no_recipient' },
        ]);
    });
});

describe('deprovisioning, devices and AI generation', () => {
    it('adds the deprovisioned count, and nothing when none were', () => {
        recordIdentityDeprovisioned({ provider: 'okta', count: 0 });
        recordIdentityDeprovisioned({ provider: 'okta', count: -1 });
        recordIdentityDeprovisioned({ provider: 'okta', count: 3 });
        recordIdentityDeprovisioned({ provider: 'google-workspace', count: 1 });
        expect(addsTo('integration.identity.deprovisioned')).toEqual([
            { value: 3, attrs: { provider: 'okta' } },
            { value: 1, attrs: { provider: 'google-workspace' } },
        ]);
    });

    it('labels a refused deprovision by the rail that refused it', () => {
        recordDeprovisionRefused({ provider: 'okta', reason: 'zero_enumeration' });
        recordDeprovisionRefused({ provider: 'okta', reason: 'share_cap' });
        expect(addsTo('integration.identity.deprovision.refused').map((e) => e.attrs)).toEqual([
            { provider: 'okta', reason: 'zero_enumeration' },
            { provider: 'okta', reason: 'share_cap' },
        ]);
    });

    it('counts a device report with no labels', () => {
        recordDeviceReport();
        recordDeviceReport();
        expect(addsTo('integration.device.report')).toEqual([
            { value: 1, attrs: undefined },
            { value: 1, attrs: undefined },
        ]);
    });

    it('records token usage only for a positive token count', () => {
        recordAiGeneration({ feature: 'questionnaire', tokens: 512 });
        recordAiGeneration({ feature: 'assistant' });
        recordAiGeneration({ feature: 'assistant', tokens: 0 });
        recordAiGeneration({ feature: 'assistant', tokens: 64 });

        expect(addsTo('ai.generation.count').map((e) => e.attrs)).toEqual([
            { feature: 'questionnaire' },
            { feature: 'assistant' },
            { feature: 'assistant' },
            { feature: 'assistant' },
        ]);
        expect(recordsTo('ai.generation.tokens')).toEqual([
            { value: 512, attrs: { feature: 'questionnaire' } },
            { value: 64, attrs: { feature: 'assistant' } },
        ]);
    });
});

describe('resilient fetch, connection state, queues and sync locks', () => {
    it('keeps the retry delay off the throttled series and records attempts by outcome', () => {
        recordIntegrationThrottled({ provider: 'okta', outcome: 'absorbed', retryAfterMs: 1200 });
        recordIntegrationThrottled({ provider: 'okta', outcome: 'deferred', retryAfterMs: null });
        recordIntegrationHttpAttempts({ provider: 'okta', attempts: 1, outcome: 'ok' });
        recordIntegrationHttpAttempts({ provider: 'okta', attempts: 4, outcome: 'throttled' });

        expect(addsTo('integration.http.throttled').map((e) => e.attrs)).toEqual([
            { provider: 'okta', outcome: 'absorbed' },
            { provider: 'okta', outcome: 'deferred' },
        ]);
        expect(recordsTo('integration.http.attempts')).toEqual([
            { value: 1, attrs: { provider: 'okta', outcome: 'ok' } },
            { value: 4, attrs: { provider: 'okta', outcome: 'throttled' } },
        ]);
    });

    it('labels auth state, retry bypasses, failed enqueues and lock outcomes', () => {
        recordConnectionAuthState({ provider: 'okta', state: 'marked' });
        recordConnectionAuthState({ provider: 'okta', state: 'recovered' });
        recordQueueRetryBypass({ jobName: 'identity-sync', reason: 'terminal' });
        recordQueueRetryBypass({ jobName: 'hris-sync', reason: 'truncated' });
        recordDispatchEnqueueFailed({ component: 'identity-sync-dispatch' });
        recordDispatchEnqueueFailed({ component: 'hris-sync-dispatch' });
        recordSyncLock({ component: 'identity-sync', outcome: 'acquired' });
        recordSyncLock({ component: 'identity-sync', outcome: 'absent' });

        expect(addsTo('integration.connection.auth_state').map((e) => e.attrs)).toEqual([
            { provider: 'okta', state: 'marked' },
            { provider: 'okta', state: 'recovered' },
        ]);
        expect(addsTo('integration.queue.retry_bypassed').map((e) => e.attrs)).toEqual([
            { job_name: 'identity-sync', reason: 'terminal' },
            { job_name: 'hris-sync', reason: 'truncated' },
        ]);
        expect(addsTo('integration.dispatch.enqueue_failed').map((e) => e.attrs)).toEqual([
            { component: 'identity-sync-dispatch' },
            { component: 'hris-sync-dispatch' },
        ]);
        expect(addsTo('integration.sync.lock').map((e) => e.attrs)).toEqual([
            { component: 'identity-sync', outcome: 'acquired' },
            { component: 'identity-sync', outcome: 'absent' },
        ]);
    });
});

describe('agent policy, tools, peers and kill switches', () => {
    it('labels a policy-card refusal with an unscored tier when the agent has none', () => {
        recordPolicyCardEvaluation({ outcome: 'allowed', surface: 'tool' });
        recordPolicyCardEvaluation({ outcome: 'no_card', surface: 'resource' });
        recordPolicyCardRefusal({ agentId: 'a-1', rule: 'max_rows', escalate: true, riskTier: 'HIGH', surface: 'tool' });
        recordPolicyCardRefusal({ agentId: 'a-2', rule: 'deny_tool', escalate: false, riskTier: null, surface: 'resource' });

        expect(addsTo('agentic.policy_card.evaluation').map((e) => e.attrs)).toEqual([
            { outcome: 'allowed', surface: 'tool' },
            { outcome: 'no_card', surface: 'resource' },
        ]);
        expect(addsTo('agentic.policy_card.refusal').map((e) => e.attrs)).toEqual([
            { agent: 'a-1', rule: 'max_rows', escalate: 'true', 'risk.tier': 'HIGH', surface: 'tool' },
            { agent: 'a-2', rule: 'deny_tool', escalate: 'false', 'risk.tier': 'unscored', surface: 'resource' },
        ]);
    });

    it('labels manifest drift, peer card checks and external tool calls', () => {
        recordToolManifestDrift({ tool: 'list_risks', status: 'ANNOTATIONS_CHANGED' });
        recordToolManifestDrift({ tool: 'list_risks', status: 'SCHEMA_CHANGED' });
        recordPeerCardCheck({ outcome: 'MATCH', context: 'admission' });
        recordPeerCardCheck({ outcome: 'CHANGED', context: 'message' });
        recordExternalToolCall({ outcome: 'DONE', write: false, businessSystem: 'unreviewed' });
        recordExternalToolCall({ outcome: 'REFUSED', write: true, businessSystem: 'true' });

        expect(addsTo('agentic.tool_manifest.drift').map((e) => e.attrs)).toEqual([
            { tool: 'list_risks', status: 'ANNOTATIONS_CHANGED' },
            { tool: 'list_risks', status: 'SCHEMA_CHANGED' },
        ]);
        expect(addsTo('agentic.peer_card.check').map((e) => e.attrs)).toEqual([
            { outcome: 'MATCH', context: 'admission' },
            { outcome: 'CHANGED', context: 'message' },
        ]);
        expect(addsTo('agentic.external_tool.call').map((e) => e.attrs)).toEqual([
            { outcome: 'DONE', write: 'false', business_system: 'unreviewed' },
            { outcome: 'REFUSED', write: 'true', business_system: 'true' },
        ]);
    });

    it('labels tenant skills, A2A messages and kill-switch refusals and drills', () => {
        recordTenantSkillMount({ outcome: 'mounted', context: 'admission' });
        recordTenantSkillMount({ outcome: 'hash_mismatch', context: 'segment' });
        recordTenantSkillReview({ action: 'approve', outcome: 'ok' });
        recordTenantSkillReview({ action: 'reject', outcome: 'self_decision' });
        recordA2aMessage({ direction: 'INBOUND', outcome: 'ACCEPTED' });
        recordA2aMessage({ direction: 'OUTBOUND', outcome: 'INDETERMINATE' });
        recordAgentKillRefusal({ scope: 'TENANT', drill: false });
        recordAgentKillRefusal({ scope: 'AGENT', drill: true });
        recordKillSwitchDrill({ outcome: 'PASSED' });
        recordKillSwitchDrill({ outcome: 'FAILED' });

        expect(addsTo('agentic.tenant_skill.mount').map((e) => e.attrs)).toEqual([
            { outcome: 'mounted', context: 'admission' },
            { outcome: 'hash_mismatch', context: 'segment' },
        ]);
        expect(addsTo('agentic.tenant_skill.review').map((e) => e.attrs)).toEqual([
            { action: 'approve', outcome: 'ok' },
            { action: 'reject', outcome: 'self_decision' },
        ]);
        expect(addsTo('agentic.a2a.message').map((e) => e.attrs)).toEqual([
            { direction: 'INBOUND', outcome: 'ACCEPTED' },
            { direction: 'OUTBOUND', outcome: 'INDETERMINATE' },
        ]);
        expect(addsTo('agentic.kill_switch.refusal').map((e) => e.attrs)).toEqual([
            { scope: 'TENANT', drill: 'false' },
            { scope: 'AGENT', drill: 'true' },
        ]);
        expect(addsTo('agentic.kill_switch.drill').map((e) => e.attrs)).toEqual([
            { outcome: 'PASSED' },
            { outcome: 'FAILED' },
        ]);
    });
});

describe('scheduled agent passes', () => {
    it('counts orphans only when the pass found some, under the rung it ran at', () => {
        recordAgentOwnerOrphanPass({ outcome: 'no_active_agents', mode: 'DRY_RUN', orphans: 0 });
        recordAgentOwnerOrphanPass({ outcome: 'contained', mode: 'AUTOMATIC', orphans: 2 });
        recordAgentOwnerOrphanPass({ outcome: 'dry_run', mode: 'DRY_RUN', orphans: 1 });

        expect(addsTo('agentic.owner_orphan_pass.outcome').map((e) => e.attrs)).toEqual([
            { outcome: 'no_active_agents', mode: 'DRY_RUN' },
            { outcome: 'contained', mode: 'AUTOMATIC' },
            { outcome: 'dry_run', mode: 'DRY_RUN' },
        ]);
        expect(addsTo('agentic.owner_orphan_pass.orphans')).toEqual([
            { value: 2, attrs: { mode: 'AUTOMATIC' } },
            { value: 1, attrs: { mode: 'DRY_RUN' } },
        ]);
    });

    it('lower-cases a service-principal disable outcome', () => {
        recordAgentServicePrincipalDisable({ outcome: 'NOT_LINKED', rung: 'DRY_RUN' });
        recordAgentServicePrincipalDisable({ outcome: 'LINK_UNCONFIRMED', rung: 'AUTOMATIC' });
        expect(addsTo('agentic.owner_orphan_pass.service_principal_disable').map((e) => e.attrs)).toEqual([
            { outcome: 'not_linked', rung: 'DRY_RUN' },
            { outcome: 'link_unconfirmed', rung: 'AUTOMATIC' },
        ]);
    });

    it('adds each credential-hygiene transition only when it moved something', () => {
        recordAgentCredentialHygiene({ outcome: 'completed', opened: 2, reopened: 0, resolved: 1 });
        recordAgentCredentialHygiene({ outcome: 'partial', opened: 0, reopened: 3, resolved: 0 });

        expect(addsTo('agentic.credential_hygiene.outcome').map((e) => e.attrs)).toEqual([
            { outcome: 'completed' },
            { outcome: 'partial' },
        ]);
        expect(addsTo('agentic.credential_hygiene.findings')).toEqual([
            { value: 2, attrs: { transition: 'opened' } },
            { value: 1, attrs: { transition: 'resolved' } },
            { value: 3, attrs: { transition: 'reopened' } },
        ]);
    });

    it('counts estates evaluated only for a pass that evaluated, and stale ones by lower-cased reason', () => {
        recordHarnessEstateStaleness({
            outcome: 'evaluated',
            evaluated: 5,
            staleByReason: { SCANNER_NOT_LIVE: 2, NO_SCAN_IN_WINDOW: 0, NO_COMPLETE_SCAN: undefined },
        });
        recordHarnessEstateStaleness({ outcome: 'no_estates', evaluated: 0, staleByReason: {} });
        recordHarnessEstateStaleness({ outcome: 'error', evaluated: 9, staleByReason: { NO_COMPLETE_SCAN: 1 } });

        expect(addsTo('agentic.harness_estate.pass').map((e) => e.attrs)).toEqual([
            { outcome: 'evaluated' },
            { outcome: 'no_estates' },
            { outcome: 'error' },
        ]);
        // An errored pass judged nothing, whatever count it carries.
        expect(addsTo('agentic.harness_estate.evaluated')).toEqual([
            { value: 5, attrs: undefined },
            { value: 0, attrs: undefined },
        ]);
        expect(addsTo('agentic.harness_estate.stale')).toEqual([
            { value: 2, attrs: { reason: 'scanner_not_live' } },
            { value: 1, attrs: { reason: 'no_complete_scan' } },
        ]);
    });

    it('counts every signing-directory pass, and each read by what it found, skipping empty ones', () => {
        recordSigningDirectoryCheck({ outcome: 'checked', byOutcome: { VALID: 4, TIMEOUT: 1, MALFORMED: 0 } });
        recordSigningDirectoryCheck({ outcome: 'error', byOutcome: { VALID: 2 } });
        recordSigningDirectoryCheck({ outcome: 'swept_nobody', byOutcome: {} });

        expect(addsTo('agentic.signing_directory.pass').map((e) => e.attrs)).toEqual([
            { outcome: 'checked' },
            { outcome: 'error' },
            { outcome: 'swept_nobody' },
        ]);
        // A run that failed part way still read what it read: the reads are the denominator.
        expect(addsTo('agentic.signing_directory.read')).toEqual([
            { value: 4, attrs: { outcome: 'valid' } },
            { value: 1, attrs: { outcome: 'timeout' } },
            { value: 2, attrs: { outcome: 'valid' } },
        ]);
    });

    it('adds fingerprint days per verdict, skipping empty ones, and counts accepted baselines', () => {
        recordAgentFingerprintPass({ outcome: 'disabled' });
        recordAgentFingerprintPass({ outcome: 'evaluated', days: { steady: 6, learning: 0, anomalous_finding: 1 } });
        recordAgentFingerprintPass({ outcome: 'evaluated', days: { latched: 2 } });
        recordAgentFingerprintBaselineAccepted();
        recordAgentFingerprintBaselineAccepted();

        expect(addsTo('agentic.agent_fingerprint.pass').map((e) => e.attrs)).toEqual([
            { outcome: 'disabled' },
            { outcome: 'evaluated' },
            { outcome: 'evaluated' },
        ]);
        expect(addsTo('agentic.agent_fingerprint.days')).toEqual([
            { value: 6, attrs: { verdict: 'steady' } },
            { value: 1, attrs: { verdict: 'anomalous_finding' } },
            { value: 2, attrs: { verdict: 'latched' } },
        ]);
        expect(addsTo('agentic.agent_fingerprint.baseline_accepted')).toHaveLength(2);
    });

    it('adds each kind of workpaper-review row only when the sweep moved some', () => {
        recordWorkpaperReviewSweep({ outcome: 'completed', drawn: 4, assigned: 3, unassigned: 1, reassigned: 0, proposalsRaised: 0 });
        recordWorkpaperReviewSweep({ outcome: 'partial', drawn: 0, assigned: 0, unassigned: 0, reassigned: 2, proposalsRaised: 1 });

        expect(addsTo('agentic.workpaper_review.sweep').map((e) => e.attrs)).toEqual([
            { outcome: 'completed' },
            { outcome: 'partial' },
        ]);
        expect(addsTo('agentic.workpaper_review.rows')).toEqual([
            { value: 3, attrs: { kind: 'drawn_assigned' } },
            { value: 1, attrs: { kind: 'unassigned' } },
            { value: 2, attrs: { kind: 'reassigned' } },
            { value: 1, attrs: { kind: 'proposal_raised' } },
        ]);
    });

    it('labels the behavioural breaker, with an unscored tier for an agent that has none', () => {
        recordAgentBreakerVerdict({ outcome: 'steady' });
        recordAgentBreakerVerdict({ outcome: 'trip' });
        recordAgentBreakerTrip({ agentId: 'a-1', signal: 'tool_rate', riskTier: 'LIMITED' });
        recordAgentBreakerTrip({ agentId: 'a-2', signal: 'guard_block', riskTier: null });
        recordAgentBreakerRefusal({ agentId: 'a-1' });
        recordAgentBreakerRefusal({ agentId: 'a-2' });
        recordAgentBreakerClose({ agentId: 'a-1', reason: 'resolved' });
        recordAgentBreakerClose({ agentId: 'a-2', reason: 'accepted_new_baseline' });

        expect(addsTo('agentic.circuit_breaker.verdict').map((e) => e.attrs)).toEqual([
            { outcome: 'steady' },
            { outcome: 'trip' },
        ]);
        expect(addsTo('agentic.circuit_breaker.trip').map((e) => e.attrs)).toEqual([
            { agent: 'a-1', signal: 'tool_rate', 'risk.tier': 'LIMITED' },
            { agent: 'a-2', signal: 'guard_block', 'risk.tier': 'unscored' },
        ]);
        expect(addsTo('agentic.circuit_breaker.refusal').map((e) => e.attrs)).toEqual([
            { agent: 'a-1' },
            { agent: 'a-2' },
        ]);
        expect(addsTo('agentic.circuit_breaker.close').map((e) => e.attrs)).toEqual([
            { agent: 'a-1', reason: 'resolved' },
            { agent: 'a-2', reason: 'accepted_new_baseline' },
        ]);
    });

    it('labels integration-passport passes and vendor TLS fetches, defaulting the reason and signature', () => {
        recordIntegrationPassportSweep({ outcome: 'EMITTED' });
        recordIntegrationPassportSweep({ outcome: 'NOT_EVIDENCED' });
        recordVendorTlsFetch({ provider: 'vendor-monitor', outcome: 'GRADED' });
        recordVendorTlsFetch({ provider: 'vendor-monitor', outcome: 'BLOCKED', reason: 'ROBOTS', signed: true });

        expect(addsTo('agentic.integration_passport.sweep').map((e) => e.attrs)).toEqual([
            { outcome: 'EMITTED' },
            { outcome: 'NOT_EVIDENCED' },
        ]);
        expect(addsTo('vendor_monitor.tls_fetch').map((e) => e.attrs)).toEqual([
            { provider: 'vendor-monitor', outcome: 'GRADED', reason: 'NONE', signed: 'false' },
            { provider: 'vendor-monitor', outcome: 'BLOCKED', reason: 'ROBOTS', signed: 'true' },
        ]);
    });
});

describe('knowledge index and audit-pack snapshot encryption', () => {
    it('never records a negative duration, and counts embedded chunks only when there were some', () => {
        recordKnowledgeIndexRun({ sourceModel: 'Policy', outcome: 'indexed', durationMs: 340, embedded: 12 });
        recordKnowledgeIndexRun({ sourceModel: 'Evidence', outcome: 'unchanged', durationMs: -5 });
        recordKnowledgeIndexRun({ sourceModel: 'Evidence', outcome: 'error', durationMs: 20, embedded: 0 });
        recordKnowledgeIndexRun({ sourceModel: 'Evidence', outcome: 'indexed', durationMs: 90, embedded: 3 });

        expect(addsTo('knowledge_index.runs').map((e) => e.attrs)).toEqual([
            { source_model: 'Policy', outcome: 'indexed' },
            { source_model: 'Evidence', outcome: 'unchanged' },
            { source_model: 'Evidence', outcome: 'error' },
            { source_model: 'Evidence', outcome: 'indexed' },
        ]);
        expect(recordsTo('knowledge_index.run.duration').map((e) => e.value)).toEqual([340, 0, 20, 90]);
        expect(addsTo('knowledge_index.chunks_embedded')).toEqual([
            { value: 12, attrs: { source_model: 'Policy' } },
            { value: 3, attrs: { source_model: 'Evidence' } },
        ]);
    });

    it('lower-cases a parse result and names a missing reason none', () => {
        recordKnowledgeIndexParse({ backend: 'docling', result: 'PARSED' });
        recordKnowledgeIndexParse({ backend: 'docling', result: 'Refused', reason: 'too_large' });
        expect(addsTo('knowledge_index.parse').map((e) => e.attrs)).toEqual([
            { backend: 'docling', result: 'parsed', reason: 'none' },
            { backend: 'docling', result: 'refused', reason: 'too_large' },
        ]);
    });

    it('lower-cases the snapshot pass outcome and counts rows only when some were encrypted', () => {
        recordAuditPackSnapshotEncryption({ outcome: 'NOTHING_TO_DO', encrypted: 0 });
        recordAuditPackSnapshotEncryption({ outcome: 'ENCRYPTED', encrypted: 8 });
        recordAuditPackSnapshotEncryption({ outcome: 'ENCRYPTED', encrypted: 2 });

        expect(addsTo('security.audit_pack_snapshot_encryption.pass').map((e) => e.attrs)).toEqual([
            { outcome: 'nothing_to_do' },
            { outcome: 'encrypted' },
            { outcome: 'encrypted' },
        ]);
        expect(addsTo('security.audit_pack_snapshot_encryption.rows')).toEqual([
            { value: 8, attrs: undefined },
            { value: 2, attrs: undefined },
        ]);
    });
});

describe('Managed Agents clean-up and workspace headers', () => {
    it('labels each clean-up series by what happened', () => {
        recordManagedAgentsCleanup({ trigger: 'PURGE', status: 'DONE', reason: 'NOTHING_RECORDED' });
        recordManagedAgentsCleanup({ trigger: 'CONNECTION_REMOVED', status: 'OPEN', reason: 'AUTH_REFUSED' });
        recordManagedAgentsLostDelete({ outcome: 'deleted' });
        recordManagedAgentsLostDelete({ outcome: 'unverified' });
        recordManagedAgentsFailedDeleteRetry({ outcome: 'deleted' });
        recordManagedAgentsFailedDeleteRetry({ outcome: 'still_failing' });
        recordManagedAgentsAbandonedSession({ outcome: 'kept' });
        recordManagedAgentsAbandonedSession({ outcome: 'deleted' });
        recordManagedAgentsWorkspaceHeader({ endpoint: 'sessions.create', answered: 'match', response: 'success' });
        recordManagedAgentsWorkspaceHeader({ endpoint: 'agents.retrieve', answered: 'missing', response: 'error' });

        expect(addsTo('agentic.managed_agents.cleanup').map((e) => e.attrs)).toEqual([
            { trigger: 'PURGE', status: 'DONE', reason: 'NOTHING_RECORDED' },
            { trigger: 'CONNECTION_REMOVED', status: 'OPEN', reason: 'AUTH_REFUSED' },
        ]);
        expect(addsTo('agentic.managed_agents.lost_delete').map((e) => e.attrs)).toEqual([
            { outcome: 'deleted' },
            { outcome: 'unverified' },
        ]);
        expect(addsTo('agentic.managed_agents.failed_delete_retry').map((e) => e.attrs)).toEqual([
            { outcome: 'deleted' },
            { outcome: 'still_failing' },
        ]);
        expect(addsTo('agentic.managed_agents.abandoned_session').map((e) => e.attrs)).toEqual([
            { outcome: 'kept' },
            { outcome: 'deleted' },
        ]);
        expect(addsTo('agentic.managed_agents.workspace_header').map((e) => e.attrs)).toEqual([
            { endpoint: 'sessions.create', answered: 'match', response: 'success' },
            { endpoint: 'agents.retrieve', answered: 'missing', response: 'error' },
        ]);
    });
});

describe('external NIS2 assessments', () => {
    it('lower-cases outcomes, names a missing reason none, and times by outcome only', () => {
        recordNis2ExternalExtract({ outcome: 'EXTRACTED', durationMs: 900 });
        recordNis2ExternalExtract({ outcome: 'REFUSED', reason: 'encrypted_pdf', durationMs: 30 });
        recordNis2ExternalUnpack({ outcome: 'UNPACKED', entries: 4, durationMs: 50 });
        recordNis2ExternalUnpack({ outcome: 'REFUSED', reason: 'zip_bomb', entries: 0, durationMs: 5 });
        recordNis2ExternalEvaluation({ outcome: 'EVALUATED', durationMs: 4000 });
        recordNis2ExternalEvaluation({ outcome: 'FAILED', reason: 'model_timeout', durationMs: 60000 });

        expect(addsTo('nis2_external.extract').map((e) => e.attrs)).toEqual([
            { outcome: 'extracted', reason: 'none' },
            { outcome: 'refused', reason: 'encrypted_pdf' },
        ]);
        expect(recordsTo('nis2_external.extract.duration')).toEqual([
            { value: 900, attrs: { outcome: 'extracted' } },
            { value: 30, attrs: { outcome: 'refused' } },
        ]);
        expect(addsTo('nis2_external.unpack').map((e) => e.attrs)).toEqual([
            { outcome: 'unpacked', reason: 'none' },
            { outcome: 'refused', reason: 'zip_bomb' },
        ]);
        expect(recordsTo('nis2_external.unpack.entries')).toEqual([
            { value: 4, attrs: { outcome: 'unpacked' } },
            { value: 0, attrs: { outcome: 'refused' } },
        ]);
        expect(recordsTo('nis2_external.unpack.duration').map((e) => e.value)).toEqual([50, 5]);
        expect(addsTo('nis2_external.evaluation').map((e) => e.attrs)).toEqual([
            { outcome: 'evaluated', reason: 'none' },
            { outcome: 'failed', reason: 'model_timeout' },
        ]);
        expect(recordsTo('nis2_external.evaluation.duration')).toEqual([
            { value: 4000, attrs: { outcome: 'evaluated' } },
            { value: 60000, attrs: { outcome: 'failed' } },
        ]);
    });

    it('adds the passages embedded, and zero rather than a negative count', () => {
        recordNis2ExternalEmbed({ outcome: 'EMBEDDED', passages: 14 });
        recordNis2ExternalEmbed({ outcome: 'FAILED', reason: 'provider', passages: -1 });
        expect(addsTo('nis2_external.embed')).toEqual([
            { value: 14, attrs: { outcome: 'embedded', reason: 'none' } },
            { value: 0, attrs: { outcome: 'failed', reason: 'provider' } },
        ]);
    });
});

describe('module outbox and code sandbox reconciliation', () => {
    it('adds one series per outcome the dispatcher pass actually had', () => {
        recordModuleOutboxDispatch({
            published: 3,
            heldBack: 0,
            deferredNewerPolicy: 1,
            deferredNewerContract: 0,
            publishFailed: 0,
            staleUnconsumed: 2,
            purged: 0,
        });
        recordModuleOutboxDispatch({
            published: 0,
            heldBack: 1,
            deferredNewerPolicy: 0,
            deferredNewerContract: 4,
            publishFailed: 1,
            staleUnconsumed: 0,
            purged: 6,
        });
        recordModuleOutboxDispatch({
            published: 0,
            heldBack: 0,
            deferredNewerPolicy: 0,
            deferredNewerContract: 0,
            publishFailed: 0,
            staleUnconsumed: 0,
            purged: 0,
        });

        expect(addsTo('modules.outbox.dispatch')).toEqual([
            { value: 3, attrs: { outcome: 'published' } },
            { value: 1, attrs: { outcome: 'deferred_newer_policy' } },
            { value: 2, attrs: { outcome: 'stale_unconsumed' } },
            { value: 1, attrs: { outcome: 'held_back' } },
            { value: 4, attrs: { outcome: 'deferred_newer_contract' } },
            { value: 1, attrs: { outcome: 'publish_failed' } },
            { value: 6, attrs: { outcome: 'purged' } },
        ]);
    });

    it('adds one lease by default, the count given otherwise, and nothing for none', () => {
        recordCodeSandboxReconcile({ outcome: 'deleted' });
        recordCodeSandboxReconcile({ outcome: 'kept' }, 3);
        recordCodeSandboxReconcile({ outcome: 'kept' }, 0);
        expect(addsTo('agentic.code_execution.sandbox_reconcile')).toEqual([
            { value: 1, attrs: { outcome: 'deleted' } },
            { value: 3, attrs: { outcome: 'kept' } },
        ]);
    });
});

describe('inbound Web Bot Auth signatures', () => {
    it('counts each claim by surface, outcome and reason, and names nobody', () => {
        recordInboundSignature({ surface: 'trust_center_page', outcome: 'verified', reason: 'none' });
        recordInboundSignature({ surface: 'trust_center_download', outcome: 'invalid', reason: 'expired' });
        expect(addsTo('web_bot_auth.inbound')).toEqual([
            { value: 1, attrs: { surface: 'trust_center_page', outcome: 'verified', reason: 'none' } },
            { value: 1, attrs: { surface: 'trust_center_download', outcome: 'invalid', reason: 'expired' } },
        ]);
    });
});

describe('instrument construction', () => {
    /**
     * The three identity-write recorders ask the meter for their counter on
     * every call (the SDK returns the same instrument for the same name), so
     * they are the only names expected more than once.
     */
    const BUILT_PER_CALL = new Set(['identity.write.outcome', 'identity.write.batch_refused', 'identity.write.unsettled']);

    it('builds every other instrument once, however many times its recorder ran', () => {
        const counts = new Map<string, number>();
        for (const name of instrumentCreations) counts.set(name, (counts.get(name) ?? 0) + 1);

        const rebuilt = [...counts].filter(([name, n]) => n > 1 && !BUILT_PER_CALL.has(name));
        expect(rebuilt).toEqual([]);
        // Every recorder above ran at least twice, so a getter that rebuilt
        // its instrument would show here; check the file reached them all.
        expect(counts.size).toBeGreaterThanOrEqual(90);
        expect(counts.get('identity.write.outcome')).toBe(2);
    });
});

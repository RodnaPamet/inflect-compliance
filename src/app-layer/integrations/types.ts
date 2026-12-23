/**
 * Integration Framework — Core Types
 *
 * Defines the contracts for the plugin-based integration system.
 * All providers implement these interfaces to participate in:
 *   - Scheduled automation checks (cron-based, routed by automationKey)
 *   - Webhook event processing (incoming events from external services)
 *   - Evidence auto-creation from check results
 *
 * ═══════════════════════════════════════════════════════════════════════
 * AUTOMATION KEY FORMAT
 * ═══════════════════════════════════════════════════════════════════════
 *
 * Format: `{provider}.{check_type}`
 *
 * Examples:
 *   github.branch_protection    — verifies branch protection rules
 *   github.repo_security        — checks security settings on repos
 *   aws.s3_encryption           — verifies S3 bucket encryption
 *   aws.iam_mfa                 — checks MFA enforcement on IAM users
 *   azure.defender_status       — checks Defender for Cloud status
 *
 * The provider prefix routes to the registered IntegrationProvider.
 * The check_type selects the specific check within that provider.
 *
 * ═══════════════════════════════════════════════════════════════════════
 * EXECUTION FLOW
 * ═══════════════════════════════════════════════════════════════════════
 *
 * Scheduled:
 *   1. Cron job finds Controls where automationKey is set
 *   2. Registry resolves automationKey prefix → IntegrationProvider
 *   3. Provider.runCheck() executes the check
 *   4. Result is persisted as IntegrationExecution
 *   5. Optionally, Provider.mapResultToEvidence() creates Evidence
 *
 * Webhook:
 *   1. Webhook receiver verifies the signature, then persists the event as
 *      IntegrationWebhookEvent
 *   2. Registry resolves provider → WebhookEventProvider
 *   3. Provider.handleWebhook() processes the event
 *   4. The checks it names (`triggeredKeys`) are started through the automation
 *      runner, so runCheck() gives the result; the delivery itself gives none
 *
 * @module integrations/types
 */
import type { RequestContext } from '../types';

// ─── automationKey Utilities ─────────────────────────────────────────

/**
 * Parsed automationKey: `{provider}.{checkType}`.
 */
export interface ParsedAutomationKey {
    provider: string;
    checkType: string;
    raw: string;
}

/**
 * Parse an automationKey string into provider + check type.
 * Returns null for invalid keys (must have at least `provider.check`).
 */
export function parseAutomationKey(key: string): ParsedAutomationKey | null {
    if (!key || typeof key !== 'string') return null;
    const dotIndex = key.indexOf('.');
    if (dotIndex <= 0 || dotIndex === key.length - 1) return null;

    return {
        provider: key.substring(0, dotIndex),
        checkType: key.substring(dotIndex + 1),
        raw: key,
    };
}

// ─── Check Input / Output ────────────────────────────────────────────

/**
 * Input to a scheduled or manual check execution.
 */
export interface CheckInput {
    /** The full automationKey (e.g. "github.branch_protection") */
    automationKey: string;
    /** Parsed provider and check type */
    parsed: ParsedAutomationKey;
    /** Tenant context */
    tenantId: string;
    /** The control this check is for (if any) */
    controlId?: string;
    /** Provider-specific connection config (decrypted) */
    connectionConfig: Record<string, unknown>;
    /**
     * The `IntegrationConnection` row this check runs for — #5476.
     *
     * OPTIONAL, and read by the three cloud-posture providers only. They derive
     * their sandbox's per-connection gateway provider name from
     * `(tenantId, connectionId)`, because one shared provider meant every
     * tenant's scan attached the same credential (#5251).
     *
     * Optional rather than required because every integration check builds a
     * `CheckInput`, including checks with no connection behind them, and this is
     * a field three of them read. Its ABSENCE is safe only because of where it
     * lands: with no connection id a posture provider passes no `providerName`
     * and `collectorExecForDeploy` refuses rather than attaching anything. A
     * builder that has a connection should pass it; one that does not gets the
     * refusal, which is the designed state.
     */
    connectionId?: string;
    /** How the check was triggered */
    triggeredBy: 'scheduled' | 'manual' | 'webhook';
    /** Optional correlation ID for batch runs */
    jobRunId?: string;
}

/**
 * Result of a check execution.
 */
export interface CheckResult {
    /**
     * Check outcome. `NOT_APPLICABLE` (H2) means the check ran cleanly but its
     * applicable population was empty (zero accounts / devices / roster /
     * assignments / parsed controls) — it must render distinctly from PASSED
     * and never close a finding or create passing evidence.
     */
    status: 'PASSED' | 'FAILED' | 'ERROR' | 'NOT_APPLICABLE';
    /** Human-readable summary */
    summary: string;
    /** Provider-specific structured result */
    details: Record<string, unknown>;
    /** Optional evidence to create */
    evidence?: EvidencePayload;
    /** Duration in ms */
    durationMs?: number;
    /** Error message if status is ERROR */
    errorMessage?: string;
}

/**
 * Payload for auto-creating Evidence from a check result.
 *
 * Every text field is composed from the provider's answer, so it may carry the
 * third party's own text. The writers store it through `integrationEvidenceText`
 * (`./evidence-text`), which sanitises it; a provider does not have to.
 */
export interface EvidencePayload {
    title: string;
    /** Prose. Stored as plain text. */
    content: string;
    /**
     * Structured detail the writer appends to `content` as pretty-printed JSON.
     * Kept apart from `content` because the writer sanitises only its string
     * VALUES: sanitising serialised JSON as text would break it.
     */
    contentJson?: Record<string, unknown>;
    type: 'DOCUMENT' | 'SCREENSHOT' | 'LOG' | 'CONFIGURATION' | 'REPORT';
    category?: string;
}

// ─── Webhook Types ───────────────────────────────────────────────────

/**
 * Incoming webhook payload with metadata.
 */
export interface WebhookPayload {
    provider: string;
    eventType?: string;
    headers: Record<string, string>;
    body: unknown;
    /**
     * The EXACT bytes as received, before parsing.
     *
     * HMAC signatures are computed over the wire body, so a verifier must hash
     * these bytes and not a re-serialisation. `JSON.stringify(JSON.parse(raw))`
     * is not byte-identical to `raw` — key order, float normalisation (`1.0` →
     * `1`) and `\uXXXX` escapes all differ — so reconstructing the body
     * produced signature failures that looked like a wrong secret.
     *
     * Optional so existing callers keep compiling; verifiers fall back to
     * re-serialising when it is absent, which is the old (lossy) behaviour.
     */
    rawBody?: string;
    receivedAt: Date;
}

/**
 * Result of processing a webhook event.
 */
export interface WebhookProcessResult {
    status: 'processed' | 'ignored' | 'error';
    /**
     * Automation keys whose checks the delivery gives a reason to run again.
     * The checks are started, never answered: a delivery is not a result.
     */
    triggeredKeys?: string[];
    errorMessage?: string;
}

// ─── Connection Config ───────────────────────────────────────────────

/**
 * Schema for validating provider connection configuration.
 */
export interface ConnectionConfigSchema {
    /** JSON Schema for the configJson field */
    configFields: ConfigField[];
    /** JSON Schema for the secret fields */
    secretFields: ConfigField[];
}

export interface ConfigField {
    key: string;
    label: string;
    // P2 — 'textarea' for multi-line secrets (service-account JSON blobs).
    type: 'string' | 'number' | 'boolean' | 'select' | 'textarea';
    required: boolean;
    description?: string;
    options?: string[]; // for 'select' type
    placeholder?: string;
}

/**
 * Connection validation result.
 */
/**
 * What the caller of a Test can do for the provider.
 *
 * `persistSecret` saves a PATCH of token fields onto the stored connection.
 * A provider whose token exchange rotates the refresh token must call it, or
 * the Test consumes the stored refresh token and leaves the connection holding
 * a dead one (#5194, #5195). Absent when there is no saved connection to write.
 */
export interface ConnectionValidationOptions {
    persistSecret?: (patch: Record<string, unknown>) => Promise<void>;
}

export interface ConnectionValidationResult {
    valid: boolean;
    error?: string;
}

// ─── Provider Interfaces ─────────────────────────────────────────────

/**
 * Base interface for all integration providers.
 * Every provider must implement this.
 */
export interface IntegrationProvider {
    /** Unique provider identifier (must match automationKey prefix) */
    readonly id: string;
    /** Human-readable provider name */
    readonly displayName: string;
    /** Provider description */
    readonly description: string;
    /** Supported automation check types */
    readonly supportedChecks: string[];
    /** Connection configuration schema */
    readonly configSchema: ConnectionConfigSchema;
    /**
     * P2 — plain-language setup guidance: what the integration needs and where
     * to get it (token scopes, service-account delegation, collector-host CLI
     * prereqs). Rendered above the connect form.
     */
    readonly setupGuide?: string;
    /**
     * Does `validateConnection` perform a REAL third-party probe (true) or only
     * check field shape (false)? Drives honest test-connection labelling so a
     * green check doesn't imply verified connectivity.
     *
     * REQUIRED, deliberately. It used to be optional, and optional meant an
     * undeclared provider read as `false` — shape-only BY SILENCE rather than
     * by decision. That defaulted the weaker, safer-sounding label onto anyone
     * who forgot, and it mislabelled in both directions: GitHub performs a real
     * authenticated `GET /repos/{owner}/{repo}` and was still presented to
     * admins as unverified, because nobody had written the line.
     *
     * A new provider must now state which it is. `false` is a legitimate
     * answer — for the internal check providers (personnel / device /
     * training) there is no external credential to probe at all — but it has
     * to be an answer.
     */
    readonly liveValidation: boolean;

    /**
     * WHAT RECORDS THAT THIS PROVIDER'S RESPONSE MAPPING MET A LIVE INSTANCE,
     * or `null` when nothing in this repo records one (#3431).
     *
     * A CLAIM ABOUT THE RECORD, NOT ABOUT THE VENDOR. `null` says no live
     * mapping run is written down here; it does not assert none happened. The
     * remedy for a wrongly-`null` provider is to name its evidence, which is
     * the behaviour this field exists to produce.
     *
     * ── WHY THIS IS NOT `liveValidation` ────────────────────────────────────
     *
     * `liveValidation` answers "is there an external credential to probe", and
     * the probe it gates is the cheapest authenticated GET a provider can make.
     * It exercises no write path and no response mapping. A provider can be
     * `liveValidation: true`, pass Test Connection in front of an operator, and
     * be wrong about every field it reads or sends.
     *
     * That is not hypothetical. The Laya connection would have tested green all
     * week while every System One request was refused `422` for a missing field
     * and the answer parser read two keys the vendor does not return (#3394,
     * #3407). Reachability and contract are independent facts, and only one of
     * them had a field.
     *
     * ── WHY IT IS WORTH A FIELD RATHER THAN A CONVENTION ────────────────────
     *
     * Three mappings written from published vendor documentation, each with a
     * green suite, each wrong on first contact with a live instance:
     *
     *     OrangeHRM (#2587)                     5 defects
     *     identity-match System One (#3407)     5 defects
     *     `laya-chooser` (#3394)                3 defects
     *
     * In every case the fixtures and the code were written from the same
     * document, so they agreed with each other and not with the endpoint.
     *
     * REQUIRED, for the reason `liveValidation` above is required: optional
     * would mean an undeclared provider reads as unverified BY SILENCE rather
     * than by decision, and silence is what this field exists to remove. `null`
     * is a legitimate answer — it is the honest one for most providers today —
     * but it has to be an answer. For a provider with no external contract at
     * all (personnel / device / training) say so in the string rather than
     * leaving `null`, because "nothing to verify" and "nothing recorded" are
     * different facts.
     */
    readonly mappingVerifiedBy: string | null;

    /**
     * Validate that a connection config is correct and credentials work.
     * Called when admin sets up or tests a connection.
     */
    validateConnection(
        config: Record<string, unknown>,
        secrets: Record<string, unknown>,
        opts?: ConnectionValidationOptions,
    ): Promise<ConnectionValidationResult>;
}

/**
 * Provider that supports scheduled automation checks.
 * Controls with matching automationKey will route here.
 */
export interface ScheduledCheckProvider extends IntegrationProvider {
    /**
     * Execute a check and return the result.
     * The framework handles persistence and evidence creation.
     */
    runCheck(input: CheckInput): Promise<CheckResult>;

    /**
     * Map a check result to an Evidence payload.
     * If the check produced evidence, this transforms it.
     */
    mapResultToEvidence(
        input: CheckInput,
        result: CheckResult
    ): EvidencePayload | null;
}

/**
 * Provider that can process incoming webhook events.
 */
export interface WebhookEventProvider extends IntegrationProvider {
    /**
     * Verify webhook signature/authenticity.
     * Returns true if the webhook is valid.
     */
    verifyWebhookSignature(
        payload: WebhookPayload,
        secret: string
    ): boolean;

    /**
     * Process a verified webhook event.
     * May trigger checks or directly create evidence.
     */
    handleWebhook(
        ctx: RequestContext,
        payload: WebhookPayload,
        connectionConfig: Record<string, unknown>
    ): Promise<WebhookProcessResult>;
}

// ─── Type Guards ─────────────────────────────────────────────────────

export function isScheduledCheckProvider(
    provider: IntegrationProvider
): provider is ScheduledCheckProvider {
    return 'runCheck' in provider && typeof (provider as ScheduledCheckProvider).runCheck === 'function';
}

export function isWebhookEventProvider(
    provider: IntegrationProvider
): provider is WebhookEventProvider {
    return 'handleWebhook' in provider && typeof (provider as WebhookEventProvider).handleWebhook === 'function';
}

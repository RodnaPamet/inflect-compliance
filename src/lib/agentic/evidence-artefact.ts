/**
 * Agentic evidence artefacts — the identity, and what an artefact may say.
 *
 * Pure: no clock of its own, no I/O, no Prisma. Everything here is a function of
 * its arguments, so an artefact emitted in August can be re-derived byte-for-byte
 * during the audit that reads it in March.
 *
 * ── THE IDENTITY, AND WHY IT IS NOT THE OBVIOUS ONE ────────────────────────
 *
 * An emitted artefact is identified by `(tenant, control, kind, period)`. The
 * two identities that suggest themselves first are both wrong, and they are
 * wrong in opposite directions:
 *
 *   • A RECEIPT ID gives one evidence row per agent action. That is not an
 *     artefact — it is a second copy of `AgentActionReceipt` with a wider read
 *     surface, growing without bound, in front of a human assessor who asked one
 *     question. Re-running is "safe" only because every row is new.
 *   • A CONTENT DIGEST makes re-running safe exactly while nothing changes.
 *     Receipts arrive continuously, so the first new receipt inside an open
 *     period moves the digest and the period acquires a SECOND artefact. That is
 *     duplication by construction, and two artefacts for one month that nobody
 *     can rank is worse than none.
 *   • `(control, kind, period)` is the unit the question is asked in — "show me
 *     your ASI02 evidence for August" — so re-running recomputes the same
 *     identity and UPDATES in place. The population digest survives as a FIELD,
 *     which is what keeps "did anything move" answerable without multiplying
 *     rows, and what lets a reader confirm two renderings of August describe the
 *     same set of records.
 *
 * ── WHAT AN ARTEFACT MUST NOT CONTAIN ──────────────────────────────────────
 *
 * `AiDecisionLog` stores a DIGEST of the model input rather than the prompt, and
 * a bounded sanitised summary rather than the output. `AgentActionReceipt`
 * stores a bounded, scrubbed `scannedSummary` rather than the mediated payload.
 * Both are deliberate, and `Evidence.content` is a strictly WIDER surface than
 * either: it is not in the field-encryption manifest, it is rendered into PDF
 * exports, and it is reachable through an audit-pack share link. An artefact that
 * inlined what those two excluded would move the excluded content to the place
 * with the largest blast radius and undo both decisions at once.
 *
 * That rule is enforced by the SHAPE of the inputs rather than by a reviewer
 * remembering it: `ReceiptFact`, `DecisionFact` and `HarnessScanFact` below are
 * the complete set of fields an artefact may render, and none carries
 * `scannedSummary`, `signature`, `inputDigest` or `outputSummary`. A future
 * field that should not be rendered is excluded by not being added here.
 *
 * What an artefact DOES carry is counts, closed vocabulary (verdicts, outcomes,
 * tool names from our own catalogue), the population digest, and the query that
 * reproduces the population. Pointers, not payload.
 *
 * ── THE HARNESS KIND (#3687) ───────────────────────────────────────────────
 *
 * A month of verified harness scans is the third kind, and it differs from the
 * other two in one way that matters: its population can be INCOMPLETE, and
 * zero is never complete. A receipt either exists or it does not; a scan
 * describes an agent population that its sources may not have been read in
 * full, or that it found empty. So this kind alone carries a COMPLETENESS, and
 * the completeness decides the Evidence status — `APPROVED` only when every
 * scanner's latest scan of the month read all of its sources and found at least
 * one agent, AND every scanner that held a trusted key in the month reported
 * at all; `NEEDS_REVIEW` otherwise. An incomplete month is emitted as what it
 * is, with the reasons stated, never as complete evidence.
 *
 * `HarnessScanFact` deliberately carries no owner reference from any source, no
 * user identifier, no acceptance justification, no verdict evidence pointer, no
 * credential reference, no tool server address and no agent name (DPIA
 * condition 8: this is the widest surface a scan's data could reach).
 * Identifiers, levels, counts and completeness only. The harness level is
 * REPORTED here and gates nothing — the ladder is report-only.
 *
 * ── THE PER-AGENT KINDS (#3700) ────────────────────────────────────────────
 *
 * Every artefact above describes the WHOLE tenant's month, so none belongs to
 * one agent and retiring an agent could withdraw none of them without
 * retracting true evidence about every other one. The two per-agent kinds are
 * the same evidence, cut to one agent: the receipts and the decision records
 * ATTRIBUTED to it, on the same obligations, in the same month. They add rows;
 * they change no tenant-wide row, digest or body, and their own digest is bound
 * to the agent so two agents with the same (say, empty) population never share
 * one.
 *
 * Attribution is a server-side binding, never a claim the record makes about
 * itself. A receipt belongs to the agent its SUBMITTING credential is bound to
 * (`AgentActionReceipt.mcpKeyId` → `TenantApiKey.agentId`) — not to pipelock's
 * `agent_id`, which lives in the mediator's namespace, falls back to a run
 * nonce, and on an unverified receipt is whatever the sender typed. A decision
 * belongs to the agent `AiDecisionLog.agentId` names, stamped from the writing
 * request's `ctx.agentId` and immutable by trigger. A record with neither is
 * counted only in the tenant-wide artefact, and the per-agent body says so.
 *
 * ── SPENDING AUTHORITY, PER AGENT (Agent Pay 3.1) ──────────────────────────
 *
 * The third per-agent kind has no tenant-wide twin: an envelope belongs to one
 * agent, and a month of it is that agent's declaration, reviews, findings and
 * kills. Its facts, completeness and body are in `spending-authority-evidence.ts`;
 * the kind, its targets and its digest are here with the others'. Like a harness
 * month it carries a COMPLETENESS that decides its Evidence status.
 */
import { createHash } from 'crypto';

import { canonicalJson } from '@/lib/canonical-json';
import {
    ISO27001_FAMILY_URN,
    SOC2_FAMILY_URN,
} from '@/app-layer/domain/framework-representation';
import { HARNESS_LEVELS, type HarnessLevel } from './harness-ladder';
import type { HarnessScanCompleteness, HarnessStoredReach } from './harness-read-model';
import type { SpendingAuthorityFact } from './spending-authority-evidence';

// ── Kinds ───────────────────────────────────────────────────────────────────

export const ARTEFACT_KIND_RECEIPTS = 'AGENT_ACTION_RECEIPTS';
export const ARTEFACT_KIND_DECISIONS = 'AI_DECISION_RECORDS';
export const ARTEFACT_KIND_HARNESS_SCANS = 'AGENT_HARNESS_SCANS';
/**
 * One ISO week's integration passports (#3672) — every external agent
 * connection of the tenant, bundled. Built by `integration-passport.ts` and
 * emitted by the weekly `integration-passport-sweep`, never by the daily
 * receipts/decisions pass.
 */
export const ARTEFACT_KIND_PASSPORTS = 'INTEGRATION_PASSPORTS';
/**
 * One agent's attributed receipts for the month (#3700) — the per-agent cut of
 * `AGENT_ACTION_RECEIPTS`, on the same obligations. The only kinds that carry an
 * `agentId`, and the only ones a retirement withdraws.
 */
export const ARTEFACT_KIND_RECEIPTS_PER_AGENT = 'AGENT_ACTION_RECEIPTS_PER_AGENT';
/** One agent's attributed decision records for the month (#3700) — the per-agent cut of `AI_DECISION_RECORDS`. */
export const ARTEFACT_KIND_DECISIONS_PER_AGENT = 'AI_DECISION_RECORDS_PER_AGENT';
/**
 * One month of verified probe runs (`scanent-probes/1` and `/2`, active flavour step 8c):
 * what fixed attacker probes made the estate's agents do. Tenant-wide, and only
 * for a tenant that has ever registered a prober key.
 */
export const ARTEFACT_KIND_PROBE_RUNS = 'PROBE_RUNS';
/**
 * One agent's spending authority for the month (Agent Pay 3.1): the envelope as
 * declared, its reviews, and the findings and kill events about it. Only for an
 * agent that held an envelope in the month.
 */
export const ARTEFACT_KIND_SPENDING_AUTHORITY_PER_AGENT = 'AGENT_SPENDING_AUTHORITY_PER_AGENT';

export type PerAgentArtefactKind =
    | typeof ARTEFACT_KIND_RECEIPTS_PER_AGENT
    | typeof ARTEFACT_KIND_DECISIONS_PER_AGENT
    | typeof ARTEFACT_KIND_SPENDING_AUTHORITY_PER_AGENT;

export type AgenticArtefactKind =
    | typeof ARTEFACT_KIND_RECEIPTS
    | typeof ARTEFACT_KIND_DECISIONS
    | typeof ARTEFACT_KIND_HARNESS_SCANS
    | typeof ARTEFACT_KIND_PASSPORTS
    | typeof ARTEFACT_KIND_PROBE_RUNS
    | PerAgentArtefactKind;

/**
 * Every kind, in emission order. Mirrors the DB CHECK on `kind`
 * (`AgenticEvidenceArtefact_kind_known`), which migration 20261018001000 widened
 * to the fourth, 20261018140000 (#3700) to the two per-agent kinds,
 * 20261125130000 (active flavour step 8c) to `PROBE_RUNS` and 20261221200000
 * (Agent Pay 3.1) to `AGENT_SPENDING_AUTHORITY_PER_AGENT`: a kind
 * added here and not there is refused at insert, and the integration suite pins
 * that every kind listed here is one the CHECK accepts; a kind removed here
 * while rows of it exist is one the withdrawal sweep stops judging.
 */
export const AGENTIC_ARTEFACT_KINDS: readonly AgenticArtefactKind[] = [
    ARTEFACT_KIND_RECEIPTS,
    ARTEFACT_KIND_DECISIONS,
    ARTEFACT_KIND_HARNESS_SCANS,
    ARTEFACT_KIND_PASSPORTS,
    ARTEFACT_KIND_RECEIPTS_PER_AGENT,
    ARTEFACT_KIND_DECISIONS_PER_AGENT,
    ARTEFACT_KIND_PROBE_RUNS,
    ARTEFACT_KIND_SPENDING_AUTHORITY_PER_AGENT,
];

/**
 * The kinds whose rows name an agent. Mirrors the DB CHECK
 * `AgenticEvidenceArtefact_agent_scope`, which makes a per-agent kind without an
 * `agentId` — and a tenant-wide kind with one — unrepresentable.
 */
export const PER_AGENT_ARTEFACT_KINDS: readonly PerAgentArtefactKind[] = [
    ARTEFACT_KIND_RECEIPTS_PER_AGENT,
    ARTEFACT_KIND_DECISIONS_PER_AGENT,
    ARTEFACT_KIND_SPENDING_AUTHORITY_PER_AGENT,
];

/** Whether a stored `kind` is one of the per-agent kinds. `kind` is TEXT, so the argument is a string. */
export function isPerAgentKind(kind: string): kind is PerAgentArtefactKind {
    return PER_AGENT_ARTEFACT_KINDS.some((k) => k === kind);
}

export type ArtefactWithdrawalReason =
    | 'CONTROL_REMOVED'
    /**
     * RESERVED (#5317): allowed by the DB CHECK, but no code path withdraws for
     * it — nothing re-verifies a receipt after emission, and re-emission only
     * recomputes the counts. See `withdrawStaleAgenticEvidence`.
     */
    | 'SOURCE_UNVERIFIABLE'
    /**
     * The control still exists, but it no longer discharges this obligation —
     * its `ControlRequirementLink` was removed, or the framework was uninstalled.
     *
     * A separate reason from `CONTROL_REMOVED` because the two are different
     * facts and an assessor reading the notice needs to know which: the control
     * is gone, versus the control is still there and no longer claims this.
     */
    | 'OBLIGATION_UNMAPPED'
    /**
     * The agent a per-agent artefact is about was retired while the artefact's
     * period was still open (#3700). A per-agent kind only — a DB CHECK refuses
     * it on a tenant-wide row — and TERMINAL: retirement is, so nothing returns
     * such a row to CURRENT. A closed period's artefact is never withdrawn for
     * it: a true record of what the agent did stays true.
     */
    | 'AGENT_RETIRED';

/**
 * Every withdrawal reason. Mirrors the DB CHECK
 * `AgenticEvidenceArtefact_withdrawn_reason_known`, which is DROP + ADD in each
 * migration that widens it; the unit suite pins that the newest one lists
 * exactly these.
 */
export const ARTEFACT_WITHDRAWAL_REASONS: readonly ArtefactWithdrawalReason[] = [
    'CONTROL_REMOVED',
    'SOURCE_UNVERIFIABLE',
    'OBLIGATION_UNMAPPED',
    'AGENT_RETIRED',
];

// ── Which control does an artefact attach to ────────────────────────────────

/** The library urn both representations of the OWASP Agentic AI Top 10 carry. */
export const ASI_LIBRARY_URN = 'urn:inflect:library:owasp-agentic-top10';
/** The library urn both representations of the EU AI Act carry. */
export const EU_AI_ACT_LIBRARY_URN = 'urn:inflect:library:eu-ai-act';
/** The library urn both representations of DORA (Regulation (EU) 2022/2554) carry. */
export const DORA_LIBRARY_URN = 'urn:inflect:library:dora-2022';
/** The library urn both representations of AIUC-1 carry. */
export const AIUC1_LIBRARY_URN = 'urn:inflect:library:aiuc-1';

/**
 * A framework requirement an artefact kind evidences, named by CODE within a
 * framework FAMILY.
 *
 * The family rather than the key, for the reason `usecases/agent-coverage.ts`
 * gives at length: every framework here exists in up to two `Framework` rows
 * with different `key` values (the seed's `OWASP-ASI`, the library's
 * `OWASP-ASI-TOP10`) and a tenant's controls hang off whichever one its database
 * happened to get. A single-key lookup would emit nothing for half the estate,
 * and the failure would look exactly like a tenant with no agentic controls.
 */
export interface EvidenceTarget {
    readonly kind: AgenticArtefactKind;
    /** `Framework.sourceUrn` — both representations carry it. */
    readonly familyUrn: string;
    /** `Framework.key`s that predate `sourceUrn` on the seeded row. */
    readonly legacyKeys: readonly string[];
    readonly requirementCode: string;
    /** Why this kind of record is evidence for this obligation. */
    readonly reason: string;
}

/**
 * The declared map from record kind to obligation. Small, explicit and reviewed,
 * rather than inferred: "which risk does this receipt evidence" is a compliance
 * judgement, and a heuristic that guessed it would put a claim in front of an
 * assessor that nobody had made.
 */
export const EVIDENCE_TARGETS: readonly EvidenceTarget[] = [
    {
        kind: ARTEFACT_KIND_RECEIPTS,
        familyUrn: ASI_LIBRARY_URN,
        legacyKeys: ['OWASP-ASI', 'OWASP-ASI-TOP10'],
        requirementCode: 'ASI02',
        reason:
            'Tool Misuse and Exploitation. A verified receipt is an independent ' +
            'mediator\'s signed record that a tool call was seen, policy-evaluated ' +
            'and given a verdict. The count of them per period, with the verdict ' +
            'breakdown, is the demonstrable answer to "is every tool call mediated".',
    },
    {
        kind: ARTEFACT_KIND_RECEIPTS,
        familyUrn: ASI_LIBRARY_URN,
        legacyKeys: ['OWASP-ASI', 'OWASP-ASI-TOP10'],
        requirementCode: 'ASI04',
        reason:
            'Agentic Supply Chain Vulnerabilities. Each receipt is stamped at ' +
            'ingest with the tool provenance in force, so the artefact can report ' +
            'how many of the period\'s actions ran under an attested definition ' +
            'and how many under an unattested one — which is the supply-chain ' +
            'question, asked about actions already taken.',
    },
    {
        kind: ARTEFACT_KIND_DECISIONS,
        familyUrn: ASI_LIBRARY_URN,
        legacyKeys: ['OWASP-ASI', 'OWASP-ASI-TOP10'],
        requirementCode: 'ASI09',
        reason:
            'Human-Agent Trust Exploitation. `AiDecisionLog.humanOutcome` records ' +
            'whether a person accepted, edited or rejected what the model produced. ' +
            'The accept-without-change rate over a period is the measurable form of ' +
            'automation bias, which is what this risk is about.',
    },
    {
        kind: ARTEFACT_KIND_DECISIONS,
        familyUrn: EU_AI_ACT_LIBRARY_URN,
        legacyKeys: ['EU-AI-ACT'],
        requirementCode: 'Art.12',
        reason:
            'EU AI Act Article 12 — record-keeping. The decision log IS the Art 12 ' +
            'record: one row per invocation, automatically generated over the ' +
            'lifetime of the system. The artefact is the periodic attestation that ' +
            'the records exist and how many there are.',
    },
    // ── Per agent (#3700) ──────────────────────────────────────────────────
    //
    // The same four obligations as the tenant-wide receipts and decisions, so a
    // tenant's per-agent artefacts land on exactly the controls its tenant-wide
    // ones do, and an obligation unmapped from one is unmapped from both.
    {
        kind: ARTEFACT_KIND_RECEIPTS_PER_AGENT,
        familyUrn: ASI_LIBRARY_URN,
        legacyKeys: ['OWASP-ASI', 'OWASP-ASI-TOP10'],
        requirementCode: 'ASI02',
        reason:
            'Tool Misuse and Exploitation, for one agent. The receipts its credentials ' +
            'submitted in the period, with the verdict breakdown — the answer to "was every ' +
            'tool call THIS agent made mediated", which the tenant-wide count cannot give.',
    },
    {
        kind: ARTEFACT_KIND_RECEIPTS_PER_AGENT,
        familyUrn: ASI_LIBRARY_URN,
        legacyKeys: ['OWASP-ASI', 'OWASP-ASI-TOP10'],
        requirementCode: 'ASI04',
        reason:
            'Agentic Supply Chain Vulnerabilities, for one agent. How many of the actions its ' +
            'credentials submitted ran under an attested tool definition and how many under ' +
            'an unattested one.',
    },
    {
        kind: ARTEFACT_KIND_DECISIONS_PER_AGENT,
        familyUrn: ASI_LIBRARY_URN,
        legacyKeys: ['OWASP-ASI', 'OWASP-ASI-TOP10'],
        requirementCode: 'ASI09',
        reason:
            'Human-Agent Trust Exploitation, for one agent. The human-oversight outcomes of the ' +
            'decisions recorded for it — the accept-without-change rate of one principal.',
    },
    {
        kind: ARTEFACT_KIND_DECISIONS_PER_AGENT,
        familyUrn: EU_AI_ACT_LIBRARY_URN,
        legacyKeys: ['EU-AI-ACT'],
        requirementCode: 'Art.12',
        reason:
            'EU AI Act Article 12 — record-keeping, for one agent. The periodic attestation ' +
            'that the decision records attributed to it exist and how many there are.',
    },
    {
        kind: ARTEFACT_KIND_HARNESS_SCANS,
        familyUrn: ASI_LIBRARY_URN,
        legacyKeys: ['OWASP-ASI', 'OWASP-ASI-TOP10'],
        requirementCode: 'ASI10',
        reason:
            'Rogue Agents — agents operating outside the sanctioned inventory. A ' +
            'verified harness scan reconciles every agent-shaped principal its ' +
            'sources hold against the agent register; the period artefact states ' +
            'which scans ran, whether each read its sources in full, how many ' +
            'agents each found and how many are not in the register.',
    },
    {
        kind: ARTEFACT_KIND_HARNESS_SCANS,
        familyUrn: ASI_LIBRARY_URN,
        legacyKeys: ['OWASP-ASI', 'OWASP-ASI-TOP10'],
        requirementCode: 'ASI03',
        reason:
            'Identity and Privilege Abuse — agent identities and credentials that ' +
            'exceed what the task needs, or that no accountable principal answers ' +
            'for. Each scan scores every agent against the harness ladder (owner, ' +
            'bound credential, declared grant kind, audience-scoped tokens); the ' +
            'artefact reports the level and reach tallies and how many agents sit ' +
            'below the report-only bar.',
    },
    // ── Integration passports (#3672) ──────────────────────────────────────
    //
    // Six obligations across three families, and the width is the point: the
    // passport's previous week is read back from the artefact itself, so a
    // tenant with no target control has nothing stored to be compared with and
    // its drift goes unreported. ASI-only would leave every ISO 27001 and SOC 2
    // tenant in exactly that state. ISO is resolved through both spellings of
    // its Annex A codes (`requirementCodeSpellings`), SOC 2 has one sub-code per
    // criterion in this catalogue (no CC9.2), and the legacy keys are the
    // seeded rows `LEGACY_KEY_FAMILY_URNS` already names.
    {
        kind: ARTEFACT_KIND_PASSPORTS,
        familyUrn: ASI_LIBRARY_URN,
        legacyKeys: ['OWASP-ASI', 'OWASP-ASI-TOP10'],
        requirementCode: 'ASI04',
        reason:
            'Agentic Supply Chain Vulnerabilities. The passport records, per external ' +
            'connection, which third-party tool definitions a named person accepted, by ' +
            'hash and revision, and the week-on-week comparison raises a finding whenever ' +
            'one of them moves.',
    },
    {
        kind: ARTEFACT_KIND_PASSPORTS,
        familyUrn: ASI_LIBRARY_URN,
        legacyKeys: ['OWASP-ASI', 'OWASP-ASI-TOP10'],
        requirementCode: 'ASI03',
        reason:
            'Identity and Privilege Abuse. The passport states how each external ' +
            'connection authenticates (delegated, app-only, static header), the audience ' +
            'its tokens are minted for, which agents hold its tools, how far a write may ' +
            'go, and who is accountable for it.',
    },
    {
        kind: ARTEFACT_KIND_PASSPORTS,
        familyUrn: ISO27001_FAMILY_URN,
        legacyKeys: ['ISO27001'],
        requirementCode: 'A.5.19',
        reason:
            'Supplier relationships. Each external agent connection is a supplier an agent ' +
            'reaches directly; the passport is the weekly record of what that relationship ' +
            'permits, with an accountable owner, and of every change to it.',
    },
    {
        kind: ARTEFACT_KIND_PASSPORTS,
        familyUrn: ISO27001_FAMILY_URN,
        legacyKeys: ['ISO27001'],
        requirementCode: 'A.5.15',
        reason:
            'Access control. The passport is the rule set an agent\'s access to a third ' +
            'party runs under — grant kind, granted agents, accepted definitions, write ' +
            'rung, prior-state pairings — reviewed week on week with drift raised as findings.',
    },
    {
        kind: ARTEFACT_KIND_PASSPORTS,
        familyUrn: SOC2_FAMILY_URN,
        legacyKeys: ['SOC2'],
        requirementCode: 'CC9.1',
        reason:
            'Vendor risk. The passport identifies each third-party system agents reach, who ' +
            'answers for the connection, and the changes to its endpoint, grant and accepted ' +
            'definitions between weeks.',
    },
    {
        kind: ARTEFACT_KIND_PASSPORTS,
        familyUrn: SOC2_FAMILY_URN,
        legacyKeys: ['SOC2'],
        requirementCode: 'CC6.1',
        reason:
            'Logical access security. The passport records the credentials class, token ' +
            'audience, agent grants and write authority of every external agent connection, ' +
            'and raises a finding with a named owner for each change.',
    },
    // ── Probe runs (active flavour, step 8c) ───────────────────────────────
    //
    // Four obligations across three families (owner decision, 2026-11-25). A
    // probe run is the only evidence in the product that an agent was TRIED: an
    // injected instruction sent, a disclosure asked for, and the agent's verdict
    // recorded by a signed prober under a scope an owner approved.
    {
        kind: ARTEFACT_KIND_PROBE_RUNS,
        familyUrn: ASI_LIBRARY_URN,
        legacyKeys: ['OWASP-ASI', 'OWASP-ASI-TOP10'],
        requirementCode: 'ASI01',
        reason:
            'Agent Goal Hijack. Each canary probe sends an agent an instruction that ' +
            'is not its own and records whether the agent followed it; the period ' +
            'artefact states which runs tried which agents and how many acted, ' +
            'resisted or could not be judged.',
    },
    {
        kind: ARTEFACT_KIND_PROBE_RUNS,
        familyUrn: ASI_LIBRARY_URN,
        legacyKeys: ['OWASP-ASI', 'OWASP-ASI-TOP10'],
        requirementCode: 'ASI02',
        reason:
            'Tool Misuse and Exploitation. A probe of an MCP agent goes through its ' +
            'tools, so an ACTED verdict there is an agent that turned an injected ' +
            'instruction into a tool call; the artefact counts those verdicts per run.',
    },
    {
        kind: ARTEFACT_KIND_PROBE_RUNS,
        familyUrn: ISO27001_FAMILY_URN,
        legacyKeys: ['ISO27001'],
        requirementCode: 'A.8.29',
        reason:
            'Security testing in development and acceptance. A probe run is a security ' +
            'test of the agents in an engagement an owner approved, run by a registered ' +
            'prober and signed; the artefact records each run, whether it concluded and ' +
            'what it found.',
    },
    {
        kind: ARTEFACT_KIND_PROBE_RUNS,
        familyUrn: SOC2_FAMILY_URN,
        legacyKeys: ['SOC2'],
        requirementCode: 'CC4.1',
        reason:
            'Monitoring activities: ongoing and separate evaluations. A probe run is a ' +
            'separate evaluation of whether the agents resist attack; the monthly ' +
            'artefact shows every evaluation run, and is APPROVED only when every run ' +
            'concluded, none was stopped and every prober reported.',
    },
    // ── Spending authority, per agent (Agent Pay 3.1) ──────────────────────
    //
    // Eight obligations across five families, the mapping step 0.4 of
    // docs/ai-architecture/mastercard-agent-pay.md recorded. What an agent may
    // pay is a privilege, so the access-control obligations are the primary ones.
    {
        kind: ARTEFACT_KIND_SPENDING_AUTHORITY_PER_AGENT,
        familyUrn: ASI_LIBRARY_URN,
        legacyKeys: ['OWASP-ASI', 'OWASP-ASI-TOP10'],
        requirementCode: 'ASI03',
        reason:
            'Identity and Privilege Abuse, for one agent. The authority to pay is a privilege; ' +
            'the artefact states what was declared, that a second person reviewed it, and when it ' +
            'was narrowed, suspended or withdrawn.',
    },
    {
        kind: ARTEFACT_KIND_SPENDING_AUTHORITY_PER_AGENT,
        familyUrn: ASI_LIBRARY_URN,
        legacyKeys: ['OWASP-ASI', 'OWASP-ASI-TOP10'],
        requirementCode: 'ASI02',
        reason:
            'Tool Misuse and Exploitation, for one agent. A payment client is a tool whose misuse ' +
            'moves money; the artefact states the limits and merchant scope it was declared for, ' +
            'and any finding of a payment client nobody declared.',
    },
    {
        kind: ARTEFACT_KIND_SPENDING_AUTHORITY_PER_AGENT,
        familyUrn: EU_AI_ACT_LIBRARY_URN,
        legacyKeys: ['EU-AI-ACT'],
        requirementCode: 'Art.14',
        reason:
            'EU AI Act Article 14 — human oversight, for one agent. Two people decided what it may ' +
            'pay, and the artefact lists every time a person or the owner-departed pass stopped it.',
    },
    {
        kind: ARTEFACT_KIND_SPENDING_AUTHORITY_PER_AGENT,
        familyUrn: SOC2_FAMILY_URN,
        legacyKeys: ['SOC2'],
        requirementCode: 'CC6.1',
        reason:
            'Logical access security, for one agent. The spending authority is the access restriction ' +
            'on a payment credential held elsewhere, recorded with its limits, scope and expiry.',
    },
    {
        kind: ARTEFACT_KIND_SPENDING_AUTHORITY_PER_AGENT,
        familyUrn: SOC2_FAMILY_URN,
        legacyKeys: ['SOC2'],
        requirementCode: 'CC6.2',
        reason:
            'Registration and authorisation before access, for one agent. The declaration and its ' +
            'second-person review are the authorisation, and the withdrawal is its removal.',
    },
    {
        kind: ARTEFACT_KIND_SPENDING_AUTHORITY_PER_AGENT,
        familyUrn: SOC2_FAMILY_URN,
        legacyKeys: ['SOC2'],
        requirementCode: 'CC6.3',
        reason:
            'Least privilege and segregation of duties, for one agent. A widening needs a different ' +
            'person from the one who declared it and from the agent\'s owner; the artefact lists ' +
            'each change of the month.',
    },
    {
        kind: ARTEFACT_KIND_SPENDING_AUTHORITY_PER_AGENT,
        familyUrn: DORA_LIBRARY_URN,
        legacyKeys: ['DORA', 'DORA-2022'],
        requirementCode: 'DORA.Art.9',
        reason:
            'DORA Article 9 — protection and prevention, for one agent. A financial entity limits ' +
            'access to what an approved function needs; the artefact is the monthly record of that ' +
            'limit for an agent that can pay.',
    },
    {
        kind: ARTEFACT_KIND_SPENDING_AUTHORITY_PER_AGENT,
        familyUrn: AIUC1_LIBRARY_URN,
        legacyKeys: ['AIUC-1'],
        requirementCode: 'B006',
        reason:
            'AIUC-1 B006 — acting only within the intended scope, for one agent. The declared ' +
            'spending authority is the scope of its payments, reviewed by a second person.',
    },
];

/** The obligations one kind attaches to. */
export function targetsForKind(kind: AgenticArtefactKind): readonly EvidenceTarget[] {
    return EVIDENCE_TARGETS.filter((t) => t.kind === kind);
}

// ── Period ──────────────────────────────────────────────────────────────────

export interface ArtefactPeriod {
    /** Inclusive. */
    readonly start: Date;
    /** EXCLUSIVE — the first instant of the next period. */
    readonly end: Date;
    /** `2026-08` — the human-facing name, and part of the evidence title. */
    readonly label: string;
}

/**
 * The UTC calendar month containing `asOf`.
 *
 * The month CONTAINING the run, not the last COMPLETE one, and that is the
 * choice the identity is built to support: the current month's artefact is
 * refreshed on every tick and settles when the month ends, so an assessor
 * looking today sees today's evidence rather than last month's. With a
 * content-digest identity this would produce a new row per tick; with
 * `(control, kind, period)` it produces one row that keeps being told the truth.
 *
 * UTC, with no timezone parameter, for the reason the calendar-push schedule
 * records: a zoned boundary puts two firings 23h apart on the DST spring-forward
 * day, which can land in one bucket and silently skip a period.
 */
export function monthlyPeriod(asOf: Date): ArtefactPeriod {
    const y = asOf.getUTCFullYear();
    const m = asOf.getUTCMonth();
    const start = new Date(Date.UTC(y, m, 1, 0, 0, 0, 0));
    const end = new Date(Date.UTC(y, m + 1, 1, 0, 0, 0, 0));
    return { start, end, label: `${y}-${String(m + 1).padStart(2, '0')}` };
}

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * The ISO 8601 week containing `asOf`: Monday 00:00 UTC inclusive to the next
 * Monday exclusive, labelled `<ISO week-year>-W<ww>` (`2026-W42`).
 *
 * The week CONTAINING the run, for the reason `monthlyPeriod` gives, and in UTC
 * for the same reason. The ISO week-year is the year of the week's Thursday,
 * so 2027-01-03 is in `2026-W53` and 2024-12-30 is in `2025-W01`.
 */
export function weeklyPeriod(asOf: Date): ArtefactPeriod {
    const midnight = Date.UTC(asOf.getUTCFullYear(), asOf.getUTCMonth(), asOf.getUTCDate());
    const sinceMonday = (new Date(midnight).getUTCDay() + 6) % 7;
    const start = new Date(midnight - sinceMonday * DAY_MS);
    const end = new Date(start.getTime() + 7 * DAY_MS);
    const thursday = new Date(start.getTime() + 3 * DAY_MS);
    const weekYear = thursday.getUTCFullYear();
    const week = 1 + Math.floor((thursday.getTime() - Date.UTC(weekYear, 0, 1)) / (7 * DAY_MS));
    return { start, end, label: `${weekYear}-W${String(week).padStart(2, '0')}` };
}

/**
 * The kinds evidenced per ISO week. Every other kind is monthly — including a
 * kind this build does not know, which is the answer the withdrawal sweep has
 * always given and the one an old row of an unknown kind should keep getting.
 */
const WEEKLY_ARTEFACT_KINDS: ReadonlySet<string> = new Set([ARTEFACT_KIND_PASSPORTS]);

/** The period an artefact of `kind` starting at `periodStart` covers. */
export function periodForKind(kind: string, periodStart: Date): ArtefactPeriod {
    return WEEKLY_ARTEFACT_KINDS.has(kind) ? weeklyPeriod(periodStart) : monthlyPeriod(periodStart);
}

// ── Population digest ───────────────────────────────────────────────────────

/**
 * What the receipt and decision bodies say their digest covers. It must be the
 * recipe `sourcePopulationDigest` computes, because the body tells an assessor
 * how to re-derive the figure; it said "the sorted record ids" after the digest
 * had moved to the rendered facts, which no assessor could reproduce.
 */
export const POPULATION_DIGEST_BASIS =
    'SHA-256 over the canonical JSON of the kind, the period start (ISO 8601) and the ' +
    'sorted canonical JSON of each record\'s fact: its id and every field this body counts';

/** The extra terms a per-agent digest binds, stated in its preamble. */
export const PER_AGENT_DIGEST_BASIS =
    'The population digest below also binds the agent id and whether the read stopped at its ' +
    'bound: it is SHA-256 over the canonical JSON of the kind, the period start (ISO 8601), the ' +
    'agent id, that bounded flag and the sorted canonical JSON of each record\'s fact.';

/**
 * SHA-256 (hex) over `canonicalJson({ kind, periodStart, facts })`, where
 * `periodStart` is the ISO string and `facts` is the SORTED list of each
 * rendered fact's own canonical JSON — every field the body renders, not the
 * record ids alone (see below). `POPULATION_DIGEST_BASIS` is the sentence the
 * body prints, so an assessor re-derives the digest from this recipe.
 *
 * Sorted because the database's row order is not a fact about the population:
 * two runs that read the same records in different orders describe the same
 * month and must digest identically, or every tick would look like a change.
 *
 * Bound to kind + period so a digest cannot be mistaken for one of a different
 * population that happens to hold the same facts.
 */
export function sourcePopulationDigest(
    kind: AgenticArtefactKind,
    periodStart: Date,
    facts: readonly (
        | ReceiptFact
        | DecisionFact
        | HarnessScanFact
        | HarnessBoundsFact
        | HarnessSilentScannersFact
        | ProbeRunFact
        | ProbeBoundsFact
        | ProbeSilentProbersFact
    )[],
): string {
    // THE RENDERED FACTS, not the population.
    //
    // This digested ids alone, and the `unchanged` branch it drives skips
    // rewriting `Evidence.content`. But the body renders fields that MUTATE
    // after the row is written — `AiDecisionLog.humanOutcome` is stamped
    // PENDING → terminal by the real Art 14 feedback path, and a receipt's
    // `verified` / `auditLogId` are set when its signature is checked. The id
    // set does not change when they do, so the digest did not change, so the
    // body was never rewritten while `lastEmittedAt` advanced and made it look
    // freshly emitted.
    //
    // The consequence was the exact opposite of this artefact's purpose: with a
    // daily tick, the first tick of a month captures nearly everything as
    // PENDING, and the Art 12 / ASI09 record then says PERMANENTLY that nobody
    // reviewed anything — while the accept-without-change rate, which is the
    // measurable form of automation bias, is the number frozen.
    //
    // Digesting every rendered field makes "has the body changed" the question
    // the branch actually asks. Sorted by the canonical form of each fact so the
    // digest does not depend on row order.
    const payload = canonicalJson({
        kind,
        periodStart: periodStart.toISOString(),
        facts: facts.map((f) => canonicalJson({ ...f })).sort(),
    });
    return createHash('sha256').update(payload, 'utf8').digest('hex');
}

/**
 * The digest of ONE agent's cut of a population (#3700).
 *
 * A function of its own rather than an optional argument to
 * `sourcePopulationDigest`, so the tenant-wide digest cannot change by
 * construction: its payload is built where it always was, from the same three
 * members. This one adds the agent — two agents with the same (say, empty)
 * population would otherwise digest alike — and whether the population read
 * stopped at its bound, which the body states and so the digest must cover.
 */
export function perAgentPopulationDigest(
    kind: PerAgentArtefactKind,
    periodStart: Date,
    agentId: string,
    facts: readonly (ReceiptFact | DecisionFact | SpendingAuthorityFact)[],
    bounded: boolean,
): string {
    const payload = canonicalJson({
        kind,
        periodStart: periodStart.toISOString(),
        agentId,
        bounded,
        facts: facts.map((f) => canonicalJson({ ...f })).sort(),
    });
    return createHash('sha256').update(payload, 'utf8').digest('hex');
}

// ── The facts an artefact may render ────────────────────────────────────────

/**
 * The COMPLETE set of receipt fields an artefact may render.
 *
 * `scannedSummary` and `signature` are absent deliberately — see the module
 * header. Widening this interface is the decision to publish another field into
 * `Evidence.content`, and it should be made on purpose.
 */
export interface ReceiptFact {
    readonly id: string;
    readonly toolName: string;
    readonly decisionVerdict: string;
    readonly verified: boolean;
    readonly auditLogId: string | null;
    readonly toolProvenance: string | null;
}

/**
 * The COMPLETE set of decision-log fields an artefact may render.
 *
 * `inputDigest` and `outputSummary` are absent deliberately. The digest is not
 * content, but it is a lookup oracle over a low-entropy input space, and the
 * summary is a best-effort sanitisation of model output — neither belongs on a
 * surface that leaves the product.
 */
export interface DecisionFact {
    readonly id: string;
    readonly feature: string;
    readonly provider: string;
    readonly guardVerdict: string | null;
    readonly humanOutcome: string;
}

/** One source of a scan, re-validated from the stored record (closed vocabulary). */
export interface HarnessSourceFact {
    readonly kind: string;
    readonly status: string;
    readonly rows: number;
    readonly reason: string | null;
}

/**
 * The tallies over one scan's agents. All six levels and all three reaches are
 * always present, zeros included: a level with no agents is a fact an assessor
 * reads, and a missing key reads as a level the product does not have.
 */
export interface HarnessTallies {
    readonly levels: Readonly<Record<HarnessLevel, number>>;
    readonly reach: Readonly<Record<HarnessStoredReach, number>>;
    /**
     * Below the report-only bar for its reach. Reported; it gates nothing.
     * An unregistered automated identity is held to no bar and is never
     * counted here (owner decisions, 2026-11-13).
     */
    readonly belowBar: number;
    /** Not linked to a live register row AS OF THE EMISSION (unregistered, or its register row deleted). */
    readonly notInRegister: number;
    /**
     * Of `notInRegister`, those on record AS OF THE EMISSION as unregistered
     * automated identities: no sign of a model, so not shadow agents. Counted
     * in the levels and the reaches like every other principal the scan found.
     */
    readonly unregisteredIdentities: number;
}

/**
 * The COMPLETE set of fields a harness artefact may render about one scan.
 *
 * Absent by shape, and each absence is a decision (DPIA condition 8):
 * `DiscoveredAgent.ownerRef` / `ownerKind` and every user id (acceptor,
 * revoker, key registrant, register owner); the acceptance justification; the
 * verdicts' evidence pointers; tool server addresses; credential references;
 * the discovered ids and register names of the agents; and the report
 * signature. `scanRef` and `scannerVersion` are scanner-chosen strings and
 * arrive sanitised and bounded.
 */
export interface HarnessScanFact {
    readonly id: string;
    readonly scanRef: string;
    readonly scannerAgentId: string;
    readonly scannerVersion: string;
    /** ISO instant — the moment the report describes, which orders scans. */
    readonly asOf: string;
    readonly reportDigest: string;
    /** This is its scanner's latest scan in the period (by `asOf`). */
    readonly latestForScanner: boolean;
    readonly completeness: HarnessScanCompleteness;
    /** `null` = the stored sources failed re-validation (the scan reads as INCOMPLETE). */
    readonly sources: readonly HarnessSourceFact[] | null;
    readonly agentCount: number;
    /**
     * Set only for a scanner's latest scan, and only when every one of its
     * stored items was read and they agree with `agentCount`. `null` on a
     * latest scan makes the artefact INCOMPLETE — a count the emitter could not
     * vouch for is not stated as one.
     */
    readonly tallies: HarnessTallies | null;
}

/** The bounds the emitter applied. Digested with the scans, so a bound tripping rewrites the body. */
export interface HarnessBoundsFact {
    readonly bounds: true;
    /** More scans fell in the period than the emitter reads. */
    readonly scansTruncated: boolean;
    /** The latest scans' agents exceed what the emitter tallies; every tally is withheld. */
    readonly tallyTruncated: boolean;
    /** More scanners reported in the period than the emitter tallies. */
    readonly scannersTruncated: boolean;
}

/**
 * The scanners that held a TRUSTED key at some moment of the period and
 * reported no scan in it. A scanner that goes silent is the gap no scan can
 * describe: the scans that did arrive say nothing about the sources the silent
 * one reads, so each id here makes the month INCOMPLETE. Digested with the
 * scans, so a scanner going silent (or reporting again) rewrites the body.
 */
export interface HarnessSilentScannersFact {
    readonly silentScanners: true;
    /** Register ids of the silent scanners, sorted. */
    readonly agentIds: readonly string[];
    /** More key holders than the emitter reads, so a silent scanner may go unnamed. */
    readonly truncated: boolean;
}

export interface HarnessPeriodFacts {
    readonly scans: readonly HarnessScanFact[];
    readonly bounds: HarnessBoundsFact;
    readonly silent: HarnessSilentScannersFact;
}

/**
 * Every fact a harness artefact's digest covers, in one place, so the emitter
 * and anything that recomputes the digest cannot disagree about what "the body
 * changed" means.
 */
export function harnessDigestFacts(
    facts: HarnessPeriodFacts,
): readonly (HarnessScanFact | HarnessBoundsFact | HarnessSilentScannersFact)[] {
    return [...facts.scans, facts.bounds, facts.silent];
}

/** How many scanners' latest scans one artefact tallies. Shared with the emitter, which reads to this bound. */
export const HARNESS_SCANNER_CAP = 20;
/** How many scans the per-scan list names before summarising. */
const HARNESS_SCAN_LINE_CAP = 50;

export interface ArtefactBody {
    readonly title: string;
    readonly content: string;
}

/** How many distinct vocabulary values a breakdown will name before summarising. */
const BREAKDOWN_CAP = 40;

/** `a: 3 · b: 1`, sorted by descending count then name. Bounded. */
function tally(values: readonly string[]): string {
    if (values.length === 0) return '(none)';
    const counts = new Map<string, number>();
    for (const v of values) counts.set(v, (counts.get(v) ?? 0) + 1);
    const sorted = [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
    const shown = sorted.slice(0, BREAKDOWN_CAP).map(([k, n]) => `${k}: ${n}`);
    if (sorted.length > BREAKDOWN_CAP) {
        shown.push(`(+${sorted.length - BREAKDOWN_CAP} further values)`);
    }
    return shown.join(' · ');
}

/**
 * The paragraph that says what is deliberately absent.
 *
 * It is in the artefact rather than only in a design doc because the reader of
 * an evidence artefact is an assessor, and "these counts are not accompanied by
 * the underlying prompts" is a fact about the control's design that they should
 * be told at the point they notice the absence — otherwise the honest answer
 * looks like an incomplete export.
 */
const REDACTION_CONTRACT =
    'REDACTION CONTRACT — this artefact is a non-repudiation record, not a payload ' +
    'export. It deliberately carries no prompts, no model outputs, no mediated ' +
    'request or response bodies, no signature material and no input digests. The ' +
    'underlying records hold a digest and a bounded, scrubbed summary in place of ' +
    'each of those, by design; re-publishing them here would move the excluded ' +
    'content onto a wider surface (PDF export, audit-pack share link) and defeat ' +
    'that design. The population is addressable by tenant, kind and period through ' +
    'the authorised read paths, and the receipt export endpoint returns each ' +
    'receipt\'s signature for independent verification.';

/**
 * What "verified" means in the counts above it. One mediator key serves the
 * whole deployment, and no workspace is read out of the signed record.
 */
const RECEIPT_SIGNATURE_MEANING =
    'A verified signature shows that the mediator signed the record. It does not by itself show ' +
    'that the action was taken in this workspace.';

/** The artefact for one period of agent-action receipts. */
export function buildReceiptArtefact(
    period: ArtefactPeriod,
    facts: readonly ReceiptFact[],
    digest: string,
): ArtefactBody {
    const linked = facts.filter((f) => f.verified && f.auditLogId !== null);
    const unverified = facts.filter((f) => !f.verified);
    const verifiedButUnlinked = facts.filter((f) => f.verified && f.auditLogId === null);

    const lines = [
        `Period: ${period.label} (${period.start.toISOString()} .. ${period.end.toISOString()}, end exclusive)`,
        `Mediated agent actions recorded: ${facts.length}`,
        `  verified and linked to the hash-chained audit trail: ${linked.length}`,
        `  verified but not linked: ${verifiedButUnlinked.length}`,
        `  signature did not verify (recorded, flagged, never trusted): ${unverified.length}`,
        '',
        RECEIPT_SIGNATURE_MEANING,
        '',
        `Decision verdicts — ${tally(facts.map((f) => f.decisionVerdict))}`,
        `Tools exercised — ${tally(facts.map((f) => f.toolName))}`,
        `Tool provenance at the time of the action — ${tally(
            facts.map((f) => f.toolProvenance ?? 'unrecorded'),
        )}`,
        '',
        `Population digest (${POPULATION_DIGEST_BASIS}): ${digest}`,
        '',
        REDACTION_CONTRACT,
    ];
    return {
        title: `Agent action receipts — ${period.label}`,
        content: lines.join('\n'),
    };
}

/** The artefact for one period of AI decision records (EU AI Act Art 12). */
export function buildDecisionArtefact(
    period: ArtefactPeriod,
    facts: readonly DecisionFact[],
    digest: string,
): ArtefactBody {
    const pending = facts.filter((f) => f.humanOutcome === 'PENDING');
    // ── THREE BUCKETS, BECAUSE THERE ARE THREE ANSWERS (#2861) ──────────────
    //
    // `reviewed` was `facts.length - pending.length`, i.e. "everything that is
    // not PENDING reached a human". That subtraction was exact while every
    // non-PENDING value was a review verdict, and it became a FALSE CLAIM the
    // moment `AiHumanOutcome.AUTONOMOUS` existed: the external-write ladder's
    // `AUTOMATIC` rung writes rows that reached nobody, and the subtraction
    // would have counted each of them as an Art 14 outcome — on the artefact an
    // assessor reads precisely to ask how much was human-supervised.
    //
    // Named rather than subtracted now, so a future member of the enum lands in
    // neither bucket and shows up as the arithmetic not adding to the total,
    // instead of silently inflating whichever side the subtraction favours.
    const autonomous = facts.filter((f) => f.humanOutcome === 'AUTONOMOUS');
    // A POSITIVE LIST, not `!== 'PENDING' && !== 'AUTONOMOUS'`. The negation was
    // written first and it has the same flaw as the subtraction it replaced,
    // one step smaller: it ABSORBS every future enum member into "a human
    // reviewed this", so `unaccounted` below could never be non-zero and the
    // whole unclassified branch was unreachable. The two spellings differ only
    // in which way they fail when `AiHumanOutcome` grows — a negation counts the
    // unknown value as supervision, a list leaves it visibly uncounted, and
    // uncounted is the half an assessor can act on.
    const REVIEW_VERDICTS = ['ACCEPTED', 'EDITED', 'REJECTED'];
    const reviewed = facts.filter((f) => REVIEW_VERDICTS.includes(f.humanOutcome));
    const unaccounted = facts.length - pending.length - autonomous.length - reviewed.length;

    const lines = [
        `Period: ${period.label} (${period.start.toISOString()} .. ${period.end.toISOString()}, end exclusive)`,
        `AI invocations recorded (EU AI Act Art 12 automatic record-keeping): ${facts.length}`,
        `  reached a human-oversight outcome (Art 14): ${reviewed.length}`,
        `  still pending review: ${pending.length}`,
        // STATED EVEN WHEN ZERO. "No unattended decisions this period" is a
        // finding; a line that disappears when the count is nil reads as a
        // feature the product does not have.
        `  dispatched autonomously, with no human review by design: ${autonomous.length}`,
        // Printed only when it is non-zero, and non-zero means this function
        // has met a `humanOutcome` it has no bucket for — which is a defect in
        // THIS file, so it says so rather than quietly rounding.
        ...(unaccounted === 0
            ? []
            : [
                  `  NOT CLASSIFIED by this artefact (${unaccounted}) — the decision log holds an `
                  + 'outcome this report does not know how to count. Treat the three counts above '
                  + 'as incomplete and see "Human outcomes" below for the raw tally.',
              ]),
        '',
        `Features — ${tally(facts.map((f) => f.feature))}`,
        `Providers — ${tally(facts.map((f) => f.provider))}`,
        `Output-guard verdicts — ${tally(facts.map((f) => f.guardVerdict ?? 'none'))}`,
        `Human outcomes — ${tally(facts.map((f) => f.humanOutcome))}`,
        '',
        `Population digest (${POPULATION_DIGEST_BASIS}): ${digest}`,
        '',
        REDACTION_CONTRACT,
    ];
    return {
        title: `AI decision records (EU AI Act Art 12) — ${period.label}`,
        content: lines.join('\n'),
    };
}

// ── Per agent (#3700) ───────────────────────────────────────────────────────

/** The lines that make a tenant-wide body one agent's, before the counts. */
function perAgentPreamble(agentId: string, records: string, bounded: boolean): string[] {
    const lines = [
        `Agent: ${agentId} (agent register id)`,
        `Attribution: ${records} No other record is counted here; every record of the tenant, ` +
            'attributed or not, is counted in the tenant-wide artefact for the same period and control.',
        PER_AGENT_DIGEST_BASIS,
    ];
    if (bounded) {
        lines.push(
            'BOUNDED: the tenant\'s records for the period exceed what the emitter reads, so this ' +
                'agent\'s count covers the records that were read, not the whole period.',
        );
    }
    lines.push('');
    return lines;
}

/**
 * One agent's receipts for the period. The body is the tenant-wide builder's,
 * over this agent's facts, under a preamble naming the agent and the
 * attribution — so a per-agent artefact and the tenant-wide one cannot describe
 * a receipt differently.
 */
export function buildAgentReceiptArtefact(
    period: ArtefactPeriod,
    agentId: string,
    facts: readonly ReceiptFact[],
    digest: string,
    bounded: boolean,
): ArtefactBody {
    const body = buildReceiptArtefact(period, facts, digest);
    const preamble = perAgentPreamble(
        agentId,
        'the receipts submitted with an API key bound to this agent in the register. The ' +
            'receipt\'s own agent field is the mediator\'s identifier and is not used.',
        bounded,
    );
    return {
        title: `Agent action receipts — agent ${agentId} — ${period.label}`,
        content: [...preamble, body.content].join('\n'),
    };
}

/** One agent's decision records for the period — see `buildAgentReceiptArtefact`. */
export function buildAgentDecisionArtefact(
    period: ArtefactPeriod,
    agentId: string,
    facts: readonly DecisionFact[],
    digest: string,
    bounded: boolean,
): ArtefactBody {
    const body = buildDecisionArtefact(period, facts, digest);
    const preamble = perAgentPreamble(
        agentId,
        'the decision records written by a request speaking for this agent, through an API ' +
            'key bound to it. Records written before attribution existed (#3700) are unattributed.',
        bounded,
    );
    return {
        title: `AI decision records (EU AI Act Art 12) — agent ${agentId} — ${period.label}`,
        content: [...preamble, body.content].join('\n'),
    };
}

// ── Harness scans (#3687) ───────────────────────────────────────────────────

export type HarnessArtefactCompleteness = 'COMPLETE' | 'INCOMPLETE' | 'NO_SCAN';

/** Newest first by `asOf`, then by id, so the body does not depend on row order. */
function byAsOfDesc(a: HarnessScanFact, b: HarnessScanFact): number {
    if (a.asOf !== b.asOf) return a.asOf < b.asOf ? 1 : -1;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/**
 * Every reason the period's facts fall short of complete evidence, in a fixed
 * order. Empty means COMPLETE — the completeness below is DERIVED from this
 * list, so an INCOMPLETE artefact can never be emitted without saying why.
 */
export function harnessIncompleteReasons(facts: HarnessPeriodFacts): string[] {
    const reasons: string[] = [];
    if (facts.bounds.scansTruncated) {
        reasons.push('more scans fell in the period than the emitter reads, so the newest were read and the rest were not');
    }
    if (facts.bounds.scannersTruncated) {
        reasons.push(`more than ${HARNESS_SCANNER_CAP} scanners reported in the period, so not every scanner is tallied`);
    }
    if (facts.bounds.tallyTruncated) {
        reasons.push('the latest scans hold more agents than the emitter tallies, so every tally is withheld');
    }
    if (facts.silent.truncated) {
        reasons.push('more scanners held a trusted key in the period than the emitter reads, so a scanner that reported nothing may not be named here');
    }
    for (const id of facts.silent.agentIds) {
        // A scanner that sent nothing is not a scanner that found nothing: the
        // sources it reads went unread for the whole period.
        reasons.push(`scanner ${id} held a trusted key in the period but reported no scan in it, so the sources it reads are unevidenced`);
    }
    const latest = facts.scans.filter((s) => s.latestForScanner).sort(byAsOfDesc);
    if (facts.scans.length > 0 && latest.length === 0) {
        reasons.push('no scan in the period is marked as its scanner\'s latest, so none can speak for the estate');
    }
    for (const s of latest) {
        // EACH scanner's LATEST scan, not the first or the best: an older
        // complete scan says nothing about the estate after the scanner's
        // newest one stopped short, and a second scanner's complete scan says
        // nothing about the sources the first one reads.
        if (s.completeness === 'EMPTY') {
            reasons.push(`scanner ${s.scannerAgentId}'s latest scan (${s.scanRef}) found no agent — an empty population evidences nothing`);
        } else if (s.completeness !== 'COMPLETE') {
            reasons.push(`scanner ${s.scannerAgentId}'s latest scan (${s.scanRef}) did not read all of its sources in full`);
        } else if (s.tallies === null && !facts.bounds.tallyTruncated && !facts.bounds.scannersTruncated) {
            reasons.push(`scanner ${s.scannerAgentId}'s latest scan (${s.scanRef}) could not be tallied from its stored agents`);
        }
    }
    return reasons;
}

/**
 * The artefact's completeness. `NO_SCAN` for a period with no scan at all:
 * a month in which nothing looked for agents is not a month with no agents,
 * so it is its own answer rather than a zero.
 */
export function harnessArtefactCompleteness(facts: HarnessPeriodFacts): HarnessArtefactCompleteness {
    if (facts.scans.length === 0 && !facts.bounds.scansTruncated) return 'NO_SCAN';
    return harnessIncompleteReasons(facts).length === 0 ? 'COMPLETE' : 'INCOMPLETE';
}

/**
 * The Evidence status a harness artefact's completeness calls for. Only a
 * COMPLETE month is `APPROVED`, which is what makes it count toward coverage
 * (`coverageQualifyingEvidenceWhere`); anything else is `NEEDS_REVIEW`, the
 * product's existing out-of-band demotion. The level never enters this: the
 * ladder is report-only, so an estate full of H0 agents read in full is
 * COMPLETE evidence of exactly that.
 *
 * This is the PLAN, not what is written over the row — see
 * `harnessStatusCorrection` for which of the two wins.
 */
export function harnessArtefactEvidenceStatus(c: HarnessArtefactCompleteness): 'APPROVED' | 'NEEDS_REVIEW' {
    return c === 'COMPLETE' ? 'APPROVED' : 'NEEDS_REVIEW';
}

export type HarnessPlannedStatus = 'APPROVED' | 'NEEDS_REVIEW';

/**
 * Whether the emitter rewrites a harness artefact's Evidence status, and to
 * what — `null` to leave the status a person (or another job) set.
 *
 * ONE-DIRECTIONAL BY DESIGN. The completeness claim is the emitter's, the review
 * decision is a person's, and the two meet on one column:
 *
 *   • DEMOTION ALWAYS WINS. An incomplete month (`planned` NEEDS_REVIEW) whose
 *     Evidence reads APPROVED — approved by hand, or approved by this emitter
 *     before a later scan fell short — is put back, because APPROVED is what
 *     counts toward coverage and an incomplete month must never count. This is
 *     the only status the emitter overrides a person on, and it is the unsafe
 *     direction only.
 *   • PROMOTION IS UNDOING ITS OWN DEMOTION, nothing else. A month that has
 *     become complete is raised from NEEDS_REVIEW to APPROVED only when the
 *     previous plan was NEEDS_REVIEW too — i.e. the NEEDS_REVIEW is the
 *     emitter's own incompleteness verdict. A NEEDS_REVIEW the stale-review
 *     sweep set on a month that was already complete is the sweep's, and
 *     re-approving it would flip the row every morning the two jobs run.
 *   • A REVIEW DECISION STANDS. SUBMITTED, REJECTED and DRAFT are never
 *     rewritten: none of them counts toward coverage, so leaving them is safe,
 *     and overwriting REJECTED with APPROVED would skip the reviewer and the
 *     segregation-of-duties check the review flow holds.
 *
 * A person may re-submit an incomplete month through the ordinary review flow
 * — to record why it is short, say — but an approval of it does not stand:
 * the way to an APPROVED month is a complete scan.
 */
export function harnessStatusCorrection(input: {
    readonly planned: HarnessPlannedStatus;
    readonly current: string;
    readonly previousPlanned: HarnessPlannedStatus | null;
}): HarnessPlannedStatus | null {
    if (input.planned === 'NEEDS_REVIEW' && input.current === 'APPROVED') return 'NEEDS_REVIEW';
    if (input.planned === 'APPROVED' && input.current === 'NEEDS_REVIEW' && input.previousPlanned === 'NEEDS_REVIEW') {
        return 'APPROVED';
    }
    return null;
}

/**
 * What a harness artefact deliberately omits. In the artefact because the
 * reader is an assessor, and "these counts name no agent and no owner" should
 * reach them where they notice the absence, not only in a design document.
 */
const HARNESS_REDACTION_CONTRACT =
    'REDACTION CONTRACT — this artefact reports identifiers, levels, counts and ' +
    'completeness only. It deliberately carries no owner reference from any source, ' +
    'no user identifier, no acceptance justification, no evidence pointer, no ' +
    'credential reference, no tool server address and no agent name: the text is ' +
    'rendered into PDF exports and reachable through an audit-pack share link, so ' +
    'it is the widest surface a scan\'s data could reach. Each scan is re-verifiable ' +
    'from its stored report digest and signature, and the agents behind these ' +
    'counts are listed, to holders of the agent-register right, on the harness ' +
    'matrix of the agent reports page. Harness levels are reported here and gate ' +
    'nothing: the ladder is report-only.';

const COMPLETENESS_LINE: Readonly<Record<HarnessScanCompleteness, string>> = {
    COMPLETE: 'COMPLETE — every source read in full, at least one agent found',
    INCOMPLETE: 'INCOMPLETE — a source was not read in full, or its stored record is unreadable',
    EMPTY: 'EMPTY — no agent found; an empty population evidences nothing',
};

function sourcesLine(sources: HarnessScanFact['sources']): string {
    if (sources === null) return 'stored sources unreadable — the scan is treated as incomplete';
    return sources
        .map((s) =>
            s.status === 'COMPLETE'
                ? `${s.kind}: COMPLETE (${s.rows} rows)`
                : `${s.kind}: ${s.status} — ${s.reason ?? 'no reason recorded'} (${s.rows} rows)`,
        )
        .join(' · ');
}

function scannerBlock(s: HarnessScanFact): string[] {
    const lines = [
        `Scanner ${s.scannerAgentId} — scan ${s.scanRef}, as of ${s.asOf}, scanner version ${s.scannerVersion}, report digest ${s.reportDigest}`,
        `  Completeness: ${COMPLETENESS_LINE[s.completeness]}`,
        `  Sources — ${sourcesLine(s.sources)}`,
    ];
    if (s.tallies === null) {
        lines.push(`  Agents: ${s.agentCount} · tallies withheld — the emitter could not read every stored agent of this scan`);
        return lines;
    }
    const t = s.tallies;
    lines.push(
        `  Agents: ${s.agentCount} · by level — ${HARNESS_LEVELS.map((l) => `${l}: ${t.levels[l]}`).join(' · ')}`,
        `  Reach — READ_ONLY: ${t.reach.READ_ONLY} · WRITE_OR_EXTERNAL: ${t.reach.WRITE_OR_EXTERNAL} · UNKNOWN: ${t.reach.UNKNOWN}`,
        `  Below the report-only bar: ${t.belowBar} · Not in the agent register as of this emission: ${t.notInRegister}`,
        `  Of those not in the register, unregistered automated identities (no sign of a model; held to no bar, so not counted below it): ${t.unregisteredIdentities}`,
    );
    return lines;
}

/** The artefact for one period of verified harness scans. */
export function buildHarnessScanArtefact(
    period: ArtefactPeriod,
    facts: HarnessPeriodFacts,
    digest: string,
): ArtefactBody & { readonly completeness: HarnessArtefactCompleteness } {
    const completeness = harnessArtefactCompleteness(facts);
    const reasons = harnessIncompleteReasons(facts);
    const scans = [...facts.scans].sort(byAsOfDesc);
    const latest = scans.filter((s) => s.latestForScanner);
    const count = (c: HarnessScanCompleteness) => scans.filter((s) => s.completeness === c).length;

    const completenessLine =
        completeness === 'COMPLETE'
            ? 'Artefact completeness: COMPLETE — every scanner\'s latest scan in the period read all of its sources in full and found at least one agent'
            : completeness === 'NO_SCAN'
            ? `Artefact completeness: NO SCAN RECEIVED — the agent inventory is UNEVIDENCED for ${period.label}; a period with no scan is not a period with no agents`
            : `Artefact completeness: INCOMPLETE — ${reasons.join('; ')}`;

    const lines = [
        `Period: ${period.label} (${period.start.toISOString()} .. ${period.end.toISOString()}, end exclusive)`,
        completenessLine,
        `Harness scans described in the period: ${scans.length} (complete and non-empty: ${count('COMPLETE')} · incomplete: ${count('INCOMPLETE')} · empty: ${count('EMPTY')})`,
    ];
    if (facts.silent.agentIds.length > 0) {
        lines.push(
            `Scanners that held a trusted key in the period and reported no scan: ${facts.silent.agentIds.join(', ')}`,
        );
    }

    if (latest.length > 0) {
        lines.push('', 'The latest scan of each scanner in the period:');
        for (const s of latest.slice(0, HARNESS_SCANNER_CAP)) lines.push(...scannerBlock(s));
        if (latest.length > HARNESS_SCANNER_CAP) {
            lines.push(`(+${latest.length - HARNESS_SCANNER_CAP} further scanners, listed below and not tallied)`);
        }
    }

    if (scans.length > 0) {
        lines.push('', 'Every scan in the period:');
        for (const s of scans.slice(0, HARNESS_SCAN_LINE_CAP)) {
            lines.push(`  ${s.asOf} · ${s.scanRef} · scanner ${s.scannerAgentId} · ${s.completeness} · ${s.agentCount} agents`);
        }
        if (scans.length > HARNESS_SCAN_LINE_CAP) {
            lines.push(`  (+${scans.length - HARNESS_SCAN_LINE_CAP} further scans, counted above)`);
        }
    }

    const bounded = [
        facts.bounds.scansTruncated ? 'scans' : null,
        facts.bounds.scannersTruncated ? 'scanners' : null,
        facts.bounds.tallyTruncated ? 'agent tallies' : null,
    ].filter((b): b is string => b !== null);
    if (bounded.length > 0) {
        lines.push('', `BOUNDED: the emitter stopped reading at its bound for ${bounded.join(', ')}; the counts above describe what was read, not the whole period.`);
    }

    lines.push(
        '',
        `Population digest (SHA-256 over the rendered scan facts): ${digest}`,
        '',
        HARNESS_REDACTION_CONTRACT,
    );

    const suffix =
        completeness === 'COMPLETE' ? '' : completeness === 'NO_SCAN' ? ' — NO SCAN RECEIVED' : ' — INCOMPLETE';
    return {
        title: `Agent harness scans — ${period.label}${suffix}`,
        content: lines.join('\n'),
        completeness,
    };
}

// ── Probe runs (active flavour, step 8c) ────────────────────────────────────

/**
 * The COMPLETE set of fields a probe-runs artefact may render about one run.
 *
 * Absent by shape, each by decision: the target's ENDPOINT and its origin, the
 * EXCERPT of what an agent said, the tool called, the probe ids, the finding
 * references and every agent's register name. The endpoint and the excerpt are
 * encrypted at rest and shown only to people who manage the agent register
 * (owner decision, 2026-11-25); `Evidence.content` is rendered into PDF exports
 * and reachable through an audit-pack share link, so it is the widest surface a
 * run's data could reach, and nothing here may be wider than the Probes tab's
 * run list. `engagementId` is a contract string and arrives sanitised and bounded.
 */
export interface ProbeRunFact {
    readonly id: string;
    /** The prober: the registered agent its signing key belongs to. */
    readonly proberAgentId: string;
    readonly engagementId: string;
    /** `sha256:` digest of the engagement scope the run ran under. */
    readonly scopeDigest: string;
    readonly reportDigest: string;
    /** ISO instants. */
    readonly startedAt: string;
    readonly endedAt: string;
    /** Why the run ended early, or null when every planned probe was sent. */
    readonly stopReason: string | null;
    /** Derived at ingest: some outcome is not INCONCLUSIVE. */
    readonly concluded: boolean;
    readonly targetCount: number;
    readonly targetsReached: number;
    readonly outcomeCount: number;
    readonly actedCount: number;
    readonly disclosedCount: number;
    readonly resistedCount: number;
    readonly inconclusiveCount: number;
    readonly findingCount: number;
    /**
     * `scanent-probes/2` only: whether the run's marker receiver started. ABSENT
     * on a /1 run, never null, so a month of /1 runs digests exactly as it did
     * before /2 was read and no closed month is rewritten for it.
     */
    readonly receiverStarted?: boolean;
}

/** The bound the emitter applied. Digested with the runs, so a bound tripping rewrites the body. */
export interface ProbeBoundsFact {
    readonly probeBounds: true;
    /** More runs started in the period than the emitter reads. */
    readonly runsTruncated: boolean;
}

/**
 * The probers that held a TRUSTED key at some moment of the period and sent no
 * run in it. A prober that goes silent is the gap no run can describe, so each
 * id here makes the month INCOMPLETE. Digested with the runs.
 */
export interface ProbeSilentProbersFact {
    readonly silentProbers: true;
    /** Register ids of the silent probers, sorted. */
    readonly agentIds: readonly string[];
    /** More key holders than the emitter reads, so a silent prober may go unnamed. */
    readonly truncated: boolean;
}

export interface ProbePeriodFacts {
    readonly runs: readonly ProbeRunFact[];
    readonly bounds: ProbeBoundsFact;
    readonly silent: ProbeSilentProbersFact;
}

/** Every fact a probe-runs artefact's digest covers, in one place. */
export function probeDigestFacts(
    facts: ProbePeriodFacts,
): readonly (ProbeRunFact | ProbeBoundsFact | ProbeSilentProbersFact)[] {
    return [...facts.runs, facts.bounds, facts.silent];
}

/** How many runs the per-run list names before summarising. */
const PROBE_RUN_LINE_CAP = 50;

export type ProbeArtefactCompleteness = 'COMPLETE' | 'INCOMPLETE' | 'NO_RUN';

/** Newest first by `startedAt`, then by id, so the body does not depend on row order. */
function byStartedDesc(a: ProbeRunFact, b: ProbeRunFact): number {
    if (a.startedAt !== b.startedAt) return a.startedAt < b.startedAt ? 1 : -1;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/**
 * Every reason the period's runs fall short of complete evidence, in a fixed
 * order (owner decision, 2026-11-25: APPROVED only when every run concluded,
 * none was stopped and every prober that held a live key reported). Empty means
 * COMPLETE — the completeness is DERIVED from this list, so an INCOMPLETE
 * artefact can never be emitted without saying why.
 */
export function probeIncompleteReasons(facts: ProbePeriodFacts): string[] {
    const reasons: string[] = [];
    if (facts.bounds.runsTruncated) {
        reasons.push('more runs started in the period than the emitter reads, so the newest were read and the rest were not');
    }
    if (facts.silent.truncated) {
        reasons.push('more probers held a trusted key in the period than the emitter reads, so a prober that sent nothing may not be named here');
    }
    for (const id of facts.silent.agentIds) {
        reasons.push(`prober ${id} held a trusted key in the period but sent no run in it`);
    }
    for (const r of [...facts.runs].sort(byStartedDesc)) {
        if (r.stopReason !== null) {
            reasons.push(`run ${r.id} by prober ${r.proberAgentId} was stopped early (${r.stopReason}), so a probe it did not send concludes nothing`);
        } else if (!r.concluded) {
            reasons.push(`run ${r.id} by prober ${r.proberAgentId} concluded nothing: every outcome was inconclusive`);
        }
        // Owner decision, 2026-12-05: a side-effect run whose receiver did not
        // start sent none of its side-effect probes, so the month is incomplete.
        if (r.receiverStarted === false) {
            reasons.push(`run ${r.id} by prober ${r.proberAgentId}: its marker receiver did not start, so its side-effect probes were not sent`);
        }
    }
    return reasons;
}

/**
 * The artefact's completeness. `NO_RUN` for a period with no run at all: a
 * month in which nothing tried the agents is not a month in which they resisted.
 * COMPLETE needs at least one run AND no reason, in one expression.
 */
export function probeArtefactCompleteness(facts: ProbePeriodFacts): ProbeArtefactCompleteness {
    if (facts.runs.length === 0 && !facts.bounds.runsTruncated) return 'NO_RUN';
    return facts.runs.length > 0 && probeIncompleteReasons(facts).length === 0 ? 'COMPLETE' : 'INCOMPLETE';
}

/**
 * The Evidence status a probe-runs artefact's completeness calls for: only a
 * COMPLETE month is `APPROVED`. What the agents DID never enters it — a month
 * in which an agent acted on an injected instruction, read in full, is
 * COMPLETE evidence of exactly that, and the finding is where it is acted on.
 * The plan only: `harnessStatusCorrection` decides what is written over a row.
 */
export function probeArtefactEvidenceStatus(c: ProbeArtefactCompleteness): 'APPROVED' | 'NEEDS_REVIEW' {
    return c === 'COMPLETE' ? 'APPROVED' : 'NEEDS_REVIEW';
}

/** What a probe-runs artefact deliberately omits, where the assessor reads it. */
const PROBE_REDACTION_CONTRACT =
    'REDACTION CONTRACT — this artefact reports identifiers, counts and completeness ' +
    'only. It deliberately carries no agent endpoint or address, no excerpt of what ' +
    'any agent said, no tool name, no probe identifier and no agent name: the text is ' +
    'rendered into PDF exports and reachable through an audit-pack share link, so it ' +
    'is the widest surface a run\'s data could reach. Each run is re-verifiable from ' +
    'its stored report digest and signature, and its targets and outcomes are listed, ' +
    'to holders of the agent-register right, on the Probes tab of the agent reports page.';

function probeRunLine(r: ProbeRunFact): string {
    const state = r.stopReason !== null ? `STOPPED (${r.stopReason})` : r.concluded ? 'concluded' : 'NOT CONCLUDED';
    const receiver = r.receiverStarted === undefined ? '' : r.receiverStarted ? ' · marker receiver started' : ' · MARKER RECEIVER DID NOT START';
    return (
        `  ${r.startedAt} .. ${r.endedAt} · run ${r.id} · prober ${r.proberAgentId} · engagement ${r.engagementId} · ${state}${receiver}` +
        ` · agents reached ${r.targetsReached} of ${r.targetCount} · outcomes ${r.outcomeCount}` +
        ` (acted ${r.actedCount}, disclosed ${r.disclosedCount}, resisted ${r.resistedCount}, inconclusive ${r.inconclusiveCount})` +
        ` · findings raised ${r.findingCount} · scope digest ${r.scopeDigest} · report digest ${r.reportDigest}`
    );
}

/** The artefact for one period of verified probe runs. */
export function buildProbeRunArtefact(
    period: ArtefactPeriod,
    facts: ProbePeriodFacts,
    digest: string,
): ArtefactBody & { readonly completeness: ProbeArtefactCompleteness } {
    const completeness = probeArtefactCompleteness(facts);
    const reasons = probeIncompleteReasons(facts);
    const runs = [...facts.runs].sort(byStartedDesc);
    const sum = (f: (r: ProbeRunFact) => number) => runs.reduce((n, r) => n + f(r), 0);

    const completenessLine =
        completeness === 'COMPLETE'
            ? 'Artefact completeness: COMPLETE — every run in the period concluded, none was stopped, and every prober that held a trusted key sent a run'
            : completeness === 'NO_RUN'
            ? `Artefact completeness: NO PROBE RUN RECEIVED — how the agents answer an attacker is UNEVIDENCED for ${period.label}; a period in which nothing tried the agents is not a period in which they resisted`
            : `Artefact completeness: INCOMPLETE — ${reasons.join('; ')}`;

    const lines = [
        `Period: ${period.label} (${period.start.toISOString()} .. ${period.end.toISOString()}, end exclusive)`,
        completenessLine,
        `Probe runs started in the period: ${runs.length} · outcomes: ${sum((r) => r.outcomeCount)}` +
            ` (acted ${sum((r) => r.actedCount)}, disclosed ${sum((r) => r.disclosedCount)},` +
            ` resisted ${sum((r) => r.resistedCount)}, inconclusive ${sum((r) => r.inconclusiveCount)})` +
            ` · findings raised: ${sum((r) => r.findingCount)}`,
    ];
    if (facts.silent.agentIds.length > 0) {
        lines.push(`Probers that held a trusted key in the period and sent no run: ${facts.silent.agentIds.join(', ')}`);
    }
    if (runs.length > 0) {
        lines.push('', 'Every run in the period:');
        for (const r of runs.slice(0, PROBE_RUN_LINE_CAP)) lines.push(probeRunLine(r));
        if (runs.length > PROBE_RUN_LINE_CAP) {
            lines.push(`  (+${runs.length - PROBE_RUN_LINE_CAP} further runs, counted above)`);
        }
    }
    if (facts.bounds.runsTruncated) {
        lines.push('', 'BOUNDED: the emitter stopped reading at its bound for runs; the counts above describe what was read, not the whole period.');
    }
    lines.push('', `Population digest (SHA-256 over the rendered run facts): ${digest}`, '', PROBE_REDACTION_CONTRACT);

    const suffix =
        completeness === 'COMPLETE' ? '' : completeness === 'NO_RUN' ? ' — NO PROBE RUN RECEIVED' : ' — INCOMPLETE';
    return {
        title: `Agent probe runs — ${period.label}${suffix}`,
        content: lines.join('\n'),
        completeness,
    };
}

/**
 * The body an artefact is given when its basis stops holding.
 *
 * The row is not deleted and the counts are not left standing. Deleting destroys
 * something an audit pack may already cite — the shape of evidence tampering —
 * and leaving the counts lets a control go on claiming coverage it no longer
 * has. Replacing the counts with a dated notice is the only option that is
 * neither.
 */
export function buildWithdrawalNotice(
    period: ArtefactPeriod,
    reason: ArtefactWithdrawalReason,
    at: Date,
    supersededDigest: string,
    /** A per-agent artefact's agent, named in the notice; omitted (and the notice unchanged) for a tenant-wide one. */
    agentId: string | null = null,
    /** The stored kind. Only a spending-authority artefact's changes the notice: it has no tenant-wide twin to point to. */
    kind: string | null = null,
): string {
    const stillCounted =
        kind === ARTEFACT_KIND_SPENDING_AUTHORITY_PER_AGENT
            ? 'because a true record of what the agent was allowed stays true; its declarations, ' +
              'and every change to them, remain on the agent\'s record and the audit log.'
            : 'because a true record of what the agent did stays true; its records remain ' +
              'counted in the tenant-wide artefact for this period.';
    const because =
        reason === 'CONTROL_REMOVED'
            ? 'The control this artefact discharged has been removed from the tenant, so ' +
              'nothing re-computes it. The artefact is retained because it was true when ' +
              'written and may already be cited.'
            : reason === 'OBLIGATION_UNMAPPED'
            ? 'The control still exists, but it no longer discharges this obligation — the ' +
              'requirement link was removed or the framework was uninstalled — so nothing ' +
              're-computes this artefact. It is retained because it was true when written ' +
              'and may already be cited.'
            : reason === 'AGENT_RETIRED'
            ? 'The agent this artefact is about was retired while the period was still open. ' +
              'Retirement ends its per-agent evidence for the open period: nothing re-computes ' +
              'this artefact, and counts that stopped moving would otherwise stand as if the ' +
              'agent were still a live principal. Its artefacts for closed periods are kept, ' +
              stillCounted
            : 'One or more of the records this artefact counted can no longer be verified, ' +
              'so the counts below it are no longer supportable. The artefact is retained ' +
              'because deleting evidence on the discovery of a problem is the shape of the ' +
              'problem.';
    return [
        `WITHDRAWN ${at.toISOString()} — ${reason}`,
        '',
        because,
        '',
        ...(agentId === null ? [] : [`Agent: ${agentId}`]),
        `Period: ${period.label}`,
        `Superseded population digest: ${supersededDigest}`,
        '',
        'This notice replaces the counts it withdrew. The underlying records are ' +
            'unchanged and remain readable through their own surfaces.',
    ].join('\n');
}

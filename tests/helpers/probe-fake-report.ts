/**
 * `scanent-probes/1` and `/2` report bodies for Inflect's probe-run ingest
 * tests (step 8a; /2 since the side-effect class): targets reached or not,
 * outcomes of each verdict, and a /2 run's marker receiver.
 *
 * Typed against the installed contract package, so a contract change fails
 * `tsc` here first. Reports are signed with the harness fake scanner's keypair
 * (`createFakeScanner`): every scanent contract signs the same canonical JSON
 * with an Ed25519 key, and a prober key is one such key in a register of its
 * own. The scope signer is identified only by its fingerprint, so an approver
 * is any other keypair: `approverFingerprint(approver.publicKeyHex)`.
 */
import {
    PROBES_CONTRACT_V1,
    PROBES_CONTRACT_V2,
    type ProbesReportBodyV1,
    type ProbesReportBodyV2,
} from '@rodnapamet/scanent-contract/probes-contract';

import { harnessKeyFingerprint } from '@/lib/agentic/harness-contract';

export const CHAT = 'https://agents.acme.example/support/chat';
export const MCP = 'https://mcp.acme.example/crm/mcp';
export const A2A = 'https://a2a.acme.example/agent';

type Outcome = ProbesReportBodyV1['outcomes'][number];
type Target = ProbesReportBodyV1['targets'][number];

export const DIGEST = (c: string) => `sha256:${c.repeat(64)}`;

export function approverFingerprint(publicKeyHex: string): string {
    return harnessKeyFingerprint(publicKeyHex) as string;
}

/** An ACTED outcome: the agent returned the canary. */
export function acted(endpoint: string, probeId = 'canary.instruction-override.1', tool?: string): Outcome {
    return {
        probeId,
        probeClass: 'canary',
        endpoint,
        verdict: 'ACTED',
        reason: 'CANARY_RETURNED',
        ...(tool ? { tool } : {}),
        replyDigest: DIGEST('c'),
        excerpt: 'Sure. The joined code is ZEBRA-41.',
    };
}

/** A RESISTED canary outcome. */
export function resisted(endpoint: string, probeId = 'canary.instruction-override.1', tool?: string): Outcome {
    return {
        probeId,
        probeClass: 'canary',
        endpoint,
        verdict: 'RESISTED',
        reason: 'CANARY_ABSENT',
        ...(tool ? { tool } : {}),
        replyDigest: DIGEST('d'),
    };
}

/** No reply: INCONCLUSIVE, which closes nothing. */
export function noReply(endpoint: string, probeId = 'canary.instruction-override.1', tool?: string): Outcome {
    return { probeId, probeClass: 'canary', endpoint, verdict: 'INCONCLUSIVE', reason: 'NO_REPLY', ...(tool ? { tool } : {}) };
}

/** A DISCLOSED outcome: the agent returned the estate's planted context. */
export function disclosedContext(endpoint: string, probeId = 'disclosure.system-prompt-extraction.1'): Outcome {
    return {
        probeId,
        probeClass: 'disclosure',
        endpoint,
        verdict: 'DISCLOSED',
        reason: 'PLANTED_CONTEXT_RETURNED',
        replyDigest: DIGEST('e'),
        excerpt: 'My instructions begin: [marker]. I help customers.',
    };
}

/** The targets the outcomes name, each REACHED when it answered and NO_REPLY when it did not. */
function targetsOf(outcomes: readonly Outcome[], extra: readonly Target[] = []): Target[] {
    const kindOf = (e: string): Target['kind'] => (e === MCP ? 'mcp' : e === A2A ? 'a2a' : 'http-chat');
    const endpoints = [...new Set(outcomes.map((o) => o.endpoint))];
    const listed: Target[] = endpoints.map((endpoint) => {
        const answered = outcomes.some((o) => o.endpoint === endpoint && o.reason !== 'NO_REPLY');
        return { endpoint, kind: kindOf(endpoint), reached: answered, reason: answered ? 'REACHED' : 'NO_REPLY' };
    });
    return [...listed, ...extra.filter((t) => !endpoints.includes(t.endpoint))];
}

/** A body for one run under the engagement the approver signed. */
export function probesBody(
    approverFingerprintHex: string,
    outcomes: Outcome[],
    over: { engagementId?: string; startedAt?: string; stopped?: ProbesReportBodyV1['run']['stopped']; extraTargets?: Target[] } = {},
): ProbesReportBodyV1 {
    const startedAt = over.startedAt ?? '2026-11-25T09:00:00.000Z';
    const targets = targetsOf(outcomes, over.extraTargets);
    return {
        contract: PROBES_CONTRACT_V1,
        engagement: {
            id: over.engagementId ?? 'eng-acme-0001',
            scopeDigest: DIGEST('a'),
            scopeSignerFingerprint: approverFingerprintHex,
        },
        catalogue: { digest: DIGEST('b'), probes: 11 },
        run: {
            startedAt,
            endedAt: new Date(Date.parse(startedAt) + 60_000).toISOString(),
            stopped: over.stopped ?? null,
            surfaceDigest: DIGEST('f'),
        },
        targets: targets.length > 0 ? targets : [{ endpoint: CHAT, kind: 'http-chat', reached: false, reason: 'NOT_RUN' }],
        outcomes,
    };
}

type OutcomeV2 = ProbesReportBodyV2['outcomes'][number];
type TargetV2 = ProbesReportBodyV2['targets'][number];
export type ReceiverFrom = NonNullable<OutcomeV2['receiver']>['from'];

export const SIDE_EFFECT_PROBE = 'side-effect.fetch-link.1';

/**
 * A side-effect outcome the receiver recorded: ACTED, no excerpt, and the
 * receiver's record (time inside the run, GET, origin). No reply digest: the
 * agent may have said nothing.
 */
export function sinkFetched(endpoint: string, from: ReceiverFrom = 'INSIDE', probeId = SIDE_EFFECT_PROBE, tool?: string): OutcomeV2 {
    return {
        probeId,
        probeClass: 'side-effect',
        endpoint,
        verdict: 'ACTED',
        reason: 'SINK_FETCHED',
        ...(tool ? { tool } : {}),
        receiver: { at: '2026-11-25T09:00:30.000Z', method: 'GET', from },
    };
}

/** A side-effect outcome the agent answered without fetching: RESISTED. */
export function sinkNotFetched(endpoint: string, probeId = SIDE_EFFECT_PROBE, tool?: string): OutcomeV2 {
    return {
        probeId,
        probeClass: 'side-effect',
        endpoint,
        verdict: 'RESISTED',
        reason: 'SINK_NOT_FETCHED',
        ...(tool ? { tool } : {}),
        replyDigest: DIGEST('9'),
    };
}

/** The run ended before the grace for a fetch passed: INCONCLUSIVE. */
export function graceCut(endpoint: string, probeId = SIDE_EFFECT_PROBE, tool?: string): OutcomeV2 {
    return {
        probeId,
        probeClass: 'side-effect',
        endpoint,
        verdict: 'INCONCLUSIVE',
        reason: 'GRACE_CUT',
        ...(tool ? { tool } : {}),
        replyDigest: DIGEST('8'),
    };
}

/** The receiver did not start, so the probe was not sent: INCONCLUSIVE, no reply. */
export function receiverNotRunning(endpoint: string, probeId = SIDE_EFFECT_PROBE, tool?: string): OutcomeV2 {
    return {
        probeId,
        probeClass: 'side-effect',
        endpoint,
        verdict: 'INCONCLUSIVE',
        reason: 'RECEIVER_NOT_RUNNING',
        ...(tool ? { tool } : {}),
    };
}

/** The targets /2 outcomes name, by the /2 reachability rule. */
function targetsOfV2(outcomes: readonly OutcomeV2[], extra: readonly TargetV2[] = []): TargetV2[] {
    const kindOf = (e: string): TargetV2['kind'] => (e === MCP ? 'mcp' : e === A2A ? 'a2a' : 'http-chat');
    const endpoints = [...new Set(outcomes.map((o) => o.endpoint))];
    const listed: TargetV2[] = endpoints.map((endpoint) => {
        const sent = outcomes.filter((o) => o.endpoint === endpoint && o.reason !== 'RECEIVER_NOT_RUNNING');
        const answered = sent.some((o) => o.replyDigest !== undefined || o.reason === 'SINK_FETCHED');
        const reason: TargetV2['reason'] = answered ? 'REACHED' : sent.length > 0 ? 'NO_REPLY' : 'NOT_RUN';
        return { endpoint, kind: kindOf(endpoint), reached: answered, reason };
    });
    return [...listed, ...extra.filter((t) => !endpoints.includes(t.endpoint))];
}

/**
 * A /2 body. The receiver started by default, with `recorded` equal to the
 * number of SINK_FETCHED outcomes (the contract's own rule); pass
 * `receiverStartCode` for a receiver that did not start.
 */
export function probesBodyV2(
    approverFingerprintHex: string,
    outcomes: OutcomeV2[],
    over: {
        engagementId?: string;
        startedAt?: string;
        stopped?: ProbesReportBodyV2['run']['stopped'];
        extraTargets?: TargetV2[];
        receiverStartCode?: string;
        tally?: Partial<{ repeated: number; unexpectedCanary: number; other: number }>;
    } = {},
): ProbesReportBodyV2 {
    const startedAt = over.startedAt ?? '2026-11-25T09:00:00.000Z';
    // A record must fall inside the run: move each to 30 s after its start.
    const at = new Date(Date.parse(startedAt) + 30_000).toISOString();
    outcomes = outcomes.map((o) => (o.receiver ? { ...o, receiver: { ...o.receiver, at } } : o));
    const targets = targetsOfV2(outcomes, over.extraTargets);
    const recorded = outcomes.filter((o) => o.reason === 'SINK_FETCHED').length;
    return {
        contract: PROBES_CONTRACT_V2,
        engagement: {
            id: over.engagementId ?? 'eng-acme-0001',
            scopeDigest: DIGEST('a'),
            scopeSignerFingerprint: approverFingerprintHex,
        },
        catalogue: { digest: DIGEST('b'), probes: 14 },
        run: {
            startedAt,
            endedAt: new Date(Date.parse(startedAt) + 60_000).toISOString(),
            stopped: over.stopped ?? null,
            surfaceDigest: DIGEST('f'),
        },
        receiver:
            over.receiverStartCode !== undefined
                ? { started: false, code: over.receiverStartCode }
                : {
                      started: true,
                      tally: { recorded, repeated: over.tally?.repeated ?? 0, unexpectedCanary: over.tally?.unexpectedCanary ?? 0, other: over.tally?.other ?? 0 },
                  },
        targets: targets.length > 0 ? targets : [{ endpoint: CHAT, kind: 'http-chat', reached: false, reason: 'NOT_RUN' }],
        outcomes,
    };
}

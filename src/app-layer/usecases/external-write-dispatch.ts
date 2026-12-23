/**
 * SEND THE EXTERNAL WRITES THAT ARE DUE (#2861), and refuse the ones whose
 * basis stopped holding.
 *
 * Two things open the rows this pass sweeps, and the difference decides almost
 * everything below. `openApprovedExternalWrite` opens one when a human approves
 * a `PROPOSE_ONLY` proposal; `openAutomaticExternalWrite` opens one when the
 * `AUTOMATIC` rung dispatches with no human at all. Both land `PENDING` and send
 * nothing. This pass is the ONLY sender in the build, and the work-list is
 * exactly "PENDING journal rows", which is the sweep `@@index([tenantId,
 * outcome])` was built for.
 *
 * ## The order is the design, again
 *
 *   1. Is the connection still permitted to be written to? No → FAILED.
 *   2. Is the ROW's own rung still permitted by the connection's current one?
 *      No → FAILED. (A narrowing from AUTOMATIC to PROPOSE_ONLY is invisible to
 *      step 1 and is precisely about the rows opened without a human.)
 *   3. Is the agent behind the row stopped? A platform or workspace kill holds
 *      every row; an agent kill, an agent that is not ACTIVE, or an open circuit
 *      breaker holds a row no person approved → FAILED
 *      (`agentStopRefusalAtSend`). Asked again right before the claim.
 *   4. Is there still a prior-state pairing? No → FAILED.
 *   5. The DRIFT CHECK, which asks a different question per rung — below.
 *   6. The tool's own SEND PRECONDITION, at every rung, where one is declared
 *      (`SEND_PRECONDITIONS`; #3671's disable: the agent is still contained).
 *   7. Only then, send.
 *
 * Steps 1-6 send nothing, and each records WHY on the row a human can read.
 *
 * ## Why drift is a refusal and not a warning — AND WHY IT IS TWO CHECKS
 *
 * At `PROPOSE_ONLY` a human approved a specific change to a specific state —
 * "this mailbox says alice, make it bob". If the far end now says carol, the
 * thing they approved is not the thing that would happen. Sending anyway would
 * silently convert a reviewed change into an unreviewed one, which is the whole
 * failure that rung exists to prevent. The refusal names the drift and the write
 * goes back to a human, which is the only party that can say whether it still
 * applies.
 *
 * The comparison is over CANONICAL JSON — keys sorted recursively — because two
 * readings of an unchanged record routinely differ in key order, and a refusal
 * that fired on key order would make the rung unusable while looking like a
 * safety feature.
 *
 * At `AUTOMATIC` that check has no referent: nobody read the record, so "the
 * record moved" is not a change to anything anyone approved, and refusing on it
 * would refuse whenever the far end is merely busy. What WAS approved is the
 * template and its bounds — "any member of population P may have field F set to
 * any value matching C" — so the check re-asks those: the set still exists under
 * this row's label, its bounds still parse, every open value still satisfies its
 * constraint, and the target is still in the population RE-RESOLVED NOW. That
 * last one is the load-bearing half, because a population is data and the row
 * this write is about may have left it since the arm ran. See
 * `automaticBoundRefusalAtSend`, which holds the argument in full.
 *
 * The prior state is still read and journalled BEFORE anything leaves at both
 * rungs — owner decision 2 is a precondition of dispatching, not a property of
 * one rung — and the stored copy is never overwritten here.
 *
 * ## FAILED versus INDETERMINATE, and why it is not a detail
 *
 * `FAILED` is a POSITIVE claim that the far end changed nothing. Every refusal
 * above earns it honestly: no request was made. A send that THREW is different —
 * the request may have arrived and been applied before the connection broke — so
 * it settles `INDETERMINATE`. Collapsing the two would tell an operator filtering
 * on FAILED that nothing needs checking, about the one case that does.
 */
import { PrismaClient } from '@prisma/client';

import { logger } from '@/lib/observability/logger';
import { openTenantSecret } from '@/lib/security/tenant-sealed';
import { callTool } from '@/app-layer/integrations/mcp/client';
import { authorizationFor } from '@/app-layer/integrations/mcp/token';
import { coerceStoredMode } from '@/lib/integrations/external-write-ladder';
import { parseExternalToolName } from '@/lib/mcp/external-tool-name';
import { MCP_SERVER_PROVIDER_ID } from '@/app-layer/integrations/providers/mcp-server-provider';
import { A2A_PEER_PROVIDER_ID } from '@/app-layer/integrations/providers/a2a-peer-provider';
import { buildSystemContext } from '@/app-layer/context-system';
import { runInTenantContext } from '@/lib/db-context';
import {
    CONTAINED_AGENT_SP_POPULATION,
    SERVICE_PRINCIPAL_DISABLE_TOOL,
    SERVICE_PRINCIPAL_TARGET_FIELD,
} from '@/lib/agentic/service-principal-disable';

import { agentStopRefusalAtSend } from './external-write-agent-stop';
import { settleWrite } from './external-write-journal';
import { getPriorStateRead } from './external-prior-state-read';
import {
    automaticBoundRefusalAtSend,
    rowRungNarrowedRefusal,
} from './external-write-automatic';
import { checkTargetInPopulation } from './external-tool-target-populations';
import { servicePrincipalLinkConfirmed } from './agent-service-principal-confirmation';
import { sendA2aJournalRow, type A2aNetworkOptions } from './a2a-outbound';
import { WORK_IQ_UNSENT_ROW_GRACE_MS, errorResultText, isErrorResult } from './external-write-work-iq';
import { isWorkIqServerUrl } from '@/app-layer/integrations/providers/microsoft-agent-365/work-iq-server';
import { canonical } from './external-write-canonical';

/**
 * Bound per pass, so one tenant's backlog cannot monopolise a worker.
 *
 * A PAGE SIZE, and it refuses nothing: the next pass picks up the rest, so a
 * tenant with ten thousand queued rows still sends all ten thousand. Stated
 * because `AUTOMATIC_WRITES_PER_CONNECTION_PER_WINDOW` is also 50 and the two
 * are different mechanisms — that one is per CONNECTION, per rolling hour, and
 * it REFUSES the call with its own code rather than deferring it. Neither bound
 * does the other's job: this one cannot stop a runaway population feed, and
 * that one cannot stop a worker from being monopolised.
 */
const DISPATCH_BATCH_LIMIT = 50;

/**
 * How long a CLAIMED row may stay `PENDING` before this pass gives up on it
 * (#5256).
 *
 * A row is claimed immediately before `callTool` (for an A2A task, before its
 * receipt is kept and it is sent) and settled immediately after, so a claim that
 * is still standing an hour later means the pass that took it died in between —
 * and nobody can say whether the far end applied the write. Such a row is
 * settled INDETERMINATE and NEVER re-sent, which is the same call the `catch`
 * arm around `callTool` already makes for the same reason: `FAILED` is a
 * positive claim that the far end changed nothing.
 *
 * Sixty minutes, owner decision 2026-11-13, and the number is chosen to be
 * comfortably longer than any plausible pass rather than tight. The failure
 * mode of being too SHORT is taking a row away from a pass that is still
 * legitimately working on it: the steal settles the row INDETERMINATE while
 * the live pass's own `settleWrite` — conditioned on `outcome: 'PENDING'` —
 * then no-ops, so a successful write is reported as unknown. That is
 * fail-safe, never a double-send, but it is a false alarm a human has to
 * clear, and the finding's own Case 1 is a pass that already exceeds ten
 * minutes. Being too LONG only delays an operator learning about a dead
 * worker, which the PENDING sweep surfaces anyway.
 */
const STALE_CLAIM_MS = 60 * 60 * 1000;

/**
 * Tools whose far end ACCEPTS a request and delivers it LATER (#3324).
 *
 * ═══ WHY A DECLARATION HERE, NOT A HINT FROM THE TOOL ═══
 *
 * The obvious design is an `asyncDelivery` annotation the tool advertises, and
 * it is wrong twice over. The far end is the CUSTOMER'S server, so the hint is
 * written by the party whose behaviour it describes; and
 * `hashToolManifest` hashes `inputSchema` ONLY, so an annotation is not covered
 * by the pin a human accepted — a far end could add or remove it after
 * acceptance with nothing going red.
 *
 * So this is a closed set in our own source: reviewable, and not writable by
 * the thing being described.
 *
 * ═══ WHY KEYING ON THE ADVERTISED NAME IS SAFE ═══
 *
 * A customer's own server could advertise a tool of the same name and be read
 * as asynchronous when it is not. That direction is harmless: `ACCEPTED` claims
 * strictly LESS than `APPLIED`, so a false positive under-claims a write that
 * did happen. The damaging direction is the false NEGATIVE — an asynchronous
 * tool absent from this set, settling `APPLIED` for a delivery that may never
 * occur — and that is the defect being fixed rather than one being introduced.
 *
 * ═══ THE RENAME HAZARD, AND WHAT CATCHES IT ═══
 *
 * A literal string here goes stale the moment the endpoint renames its tool,
 * and the failure is silent: the grant would settle `APPLIED` again with no
 * test reddening. `tests/unit/external-write-dispatch.test.ts`'s
 * "ASYNC_DELIVERY_TOOLS tracks what the endpoint actually advertises"
 * cross-checks this set against the name the endpoint actually advertises,
 * found by glob so it survives the route moving.
 *
 * (That citation used to name `external-write-accepted-outcome.test.ts`, a
 * file which has never existed. The CHECK was real and had teeth the whole
 * time — only the pointer was wrong, which is the more common of the two and
 * the one that looks identical to the dangerous version until you go and
 * look.)
 */
export const ASYNC_DELIVERY_TOOLS: ReadonlySet<string> = new Set([
    // Entra entitlement management. MEASURED: the `adminAdd` POST returned 200
    // at 07:07:11Z with `state = submitted/Accepted`; the assignment reached
    // `delivered/Fulfilled` at 07:10:20Z, 3m09s later.
    'grant_time_bounded_access',
    // The withdrawal goes through the SAME `assignmentRequests` pipeline as
    // the grant, so it is accepted and delivered on the same two clocks
    // (#3374). Declaring it here is what stops it settling APPLIED on the
    // strength of a 200 that only means "request taken".
    'revoke_access_assignment',
    // A contained agent's Entra service principal (#3671). Graph answers the
    // PATCH 204, synchronously — so this is declared for a different reason
    // than the two above, and the reason is the claim `APPLIED` makes. The
    // answer `callTool` returns is OUR endpoint's MCP result, not Graph's, and
    // Entra's directory is eventually consistent across replicas: a 204 says
    // one replica took the change, not that the principal now reads disabled
    // or has stopped being issued tokens. `APPLIED` is the positive claim "the
    // principal is disabled", and the only evidence for that is the paired
    // read reporting `accountEnabled: false` — which is what the reconcile's
    // verifier for this tool asks, and nothing else promotes it.
    SERVICE_PRINCIPAL_DISABLE_TOOL,
]);

/**
 * A refusal a tool owes at send time, whatever rung the row was opened at
 * (#3671). Returns the refusal sentence, or null when the write may leave.
 */
type SendPrecondition = (
    ctx: ReturnType<typeof buildSystemContext>,
    args: Record<string, unknown>,
    /** The rung the ROW was opened at, already coerced. */
    rowMode: ReturnType<typeof coerceStoredMode>,
) => Promise<string | null>;

/**
 * Advertised tool name -> what must still be true when it is sent.
 *
 * Keyed on the ADVERTISED name, like `ASYNC_DELIVERY_TOOLS`, and for the same
 * reason the false positive is harmless: a customer's server advertising a tool
 * of the same name is refused MORE, never less.
 *
 * `disable_service_principal`: the principal must still be in the contained-
 * agent population — its agent's `OWNER_DEPARTED` kill still in force, exactly
 * one principal reconciled to it. A completed ownership transfer lifts the kill,
 * and the disable a person approved before it must not leave after it. At
 * AUTOMATIC the template's bound re-check already asks this; asking again costs
 * one read and makes the rule independent of how the row was opened.
 *
 * And a row opened at AUTOMATIC needs the link to be CONFIRMED by a person
 * still (owner decision, 2026-10-18) — a scan that moved the link between the
 * open and the send invalidated the confirmation, and the unattended write must
 * not leave on a link nobody now vouches for. A PROPOSE_ONLY row is not asked:
 * a person approved it with the link's state in front of them.
 */
export const SEND_PRECONDITIONS: ReadonlyMap<string, SendPrecondition> = new Map([
    [
        SERVICE_PRINCIPAL_DISABLE_TOOL,
        async (ctx, args, rowMode) => {
            const member = await checkTargetInPopulation(
                ctx,
                CONTAINED_AGENT_SP_POPULATION,
                args[SERVICE_PRINCIPAL_TARGET_FIELD],
            );
            if (!member.ok) {
                return (
                    'The service principal is no longer the principal of a contained agent '
                    + `(${member.kind}): its agent's OWNER_DEPARTED kill may have been lifted by a `
                    + 'completed ownership transfer. Nothing was sent.'
                );
            }
            if (
                rowMode === 'AUTOMATIC'
                && !(await servicePrincipalLinkConfirmed(ctx, args[SERVICE_PRINCIPAL_TARGET_FIELD]))
            ) {
                return (
                    'The service principal\'s link to its agent is no longer confirmed by a person — '
                    + 'a scan has moved it, or the confirmation was never made — so this unattended '
                    + 'disable was not sent. Confirm the current link to retry.'
                );
            }
            return null;
        },
    ],
]);

export interface ExternalWriteDispatchResult {
    /** Rows this pass looked at. */
    scanned: number;
    /** Sent, and the far end accepted. */
    applied: number;
    /** Refused before sending — rung, pairing, or drift. Nothing was sent. */
    refused: number;
    /** Sent, and we do not know what happened. Needs a human. */
    indeterminate: number;
    /**
     * Rows another pass currently holds, skipped untouched (#5256).
     *
     * Counted, because a pass that skipped every row it read would otherwise
     * report scanned-but-nothing-done and read as a pass that failed silently.
     * It is not a problem on its own: it is what overlapping passes are
     * SUPPOSED to look like now.
     */
    inFlight: number;
    /**
     * Sent, and the far end ACCEPTED it for later delivery (#3324).
     *
     * Counted apart from `applied` because it is a different claim. An
     * operator reading "12 applied" believes twelve changes happened; for an
     * asynchronous far end that is not yet known.
     */
    accepted: number;
}

export async function runExternalWriteDispatch(input: {
    tenantId: string;
    limit?: number;
    /**
     * Test seams for the A2A send (#3679): the card fetch and the wire. No
     * file under src/ passes this; the job calls with `{ tenantId }` alone.
     */
    a2a?: A2aNetworkOptions;
}): Promise<ExternalWriteDispatchResult> {
    // `context-system`, never `context` — the latter reaches @/lib/auth -> @/auth
    // and dies in the worker, which has no Next request to hang a session on.
    // SYSTEM rather than delegated: the human's decision is already recorded on
    // the row as `actorUserId`, written when approval opened it.
    const ctx = buildSystemContext({ tenantId: input.tenantId, job: 'external-write-dispatch' });
    const take = input.limit ?? DISPATCH_BATCH_LIMIT;

    const due = await runInTenantContext(ctx, (db) =>
        db.externalWriteJournal.findMany({
            where: { tenantId: input.tenantId, outcome: 'PENDING' },
            orderBy: { attemptedAt: 'asc' },
            take,
        }),
    );

    // ONE read for every connection this batch touches, not one per row. The
    // batch is bounded at DISPATCH_BATCH_LIMIT and routinely covers the same
    // connection many times over, so the per-row `findFirst` this replaces was
    // an N+1 in the most literal sense.
    const connectionIds = [...new Set(due.map((r) => r.connectionId).filter((v): v is string => !!v))];
    const connections = new Map(
        (
            await runInTenantContext(ctx, (db) =>
                db.integrationConnection.findMany({
                    where: {
                        id: { in: connectionIds },
                        tenantId: input.tenantId,
                        // An A2A peer's outbound connection is an external
                        // write connection too (#3679): same rung, same rows.
                        provider: { in: [MCP_SERVER_PROVIDER_ID, A2A_PEER_PROVIDER_ID] },
                    },
                    select: {
                        id: true,
                        provider: true,
                        isEnabled: true,
                        configJson: true,
                        secretEncrypted: true,
                        externalWriteMode: true,
                    },
                }),
            )
        ).map((c) => [c.id, c] as const),
    );

    const result: ExternalWriteDispatchResult = {
        scanned: due.length,
        applied: 0,
        refused: 0,
        indeterminate: 0,
        inFlight: 0,
        accepted: 0,
    };
    if (due.length === 0) return result;

    for (const row of due) {
        const refuse = async (detail: string) => {
            await settleWrite(ctx, row.id, 'FAILED', detail);
            result.refused += 1;
            logger.warn('external write refused before sending', {
                component: 'external-write-dispatch',
                tenantId: input.tenantId,
                journalId: row.id,
                tool: row.toolName,
                reason: detail,
            });
        };

        // ── ANOTHER PASS MAY ALREADY OWN THIS ROW (#5256) ───────────────────
        //
        // Asked FIRST, before any check, decrypt or network call, because all
        // of that is wasted work on a row this pass must not send.
        if (row.claimedAt) {
            if (Date.now() - row.claimedAt.getTime() < STALE_CLAIM_MS) {
                // A live pass holds it. Left completely alone — not settled,
                // not re-stamped — so its owner can finish and settle it.
                result.inFlight += 1;
                continue;
            }
            // The pass that claimed it is gone. The claim is taken immediately
            // before the send, so the write may well have reached the far end
            // and taken effect: INDETERMINATE, and never sent a second time.
            await settleWrite(
                ctx,
                row.id,
                'INDETERMINATE',
                'A dispatch pass claimed this write and never settled it, so it may have reached '
                    + 'the far end and taken effect. It is NOT re-sent. Confirm against the paired '
                    + 'prior-state read, or with the peer for an A2A task, before treating it as unsent.',
            );
            result.indeterminate += 1;
            logger.warn('external write claim went stale; settled INDETERMINATE, not re-sent', {
                component: 'external-write-dispatch',
                tenantId: input.tenantId,
                journalId: row.id,
                tool: row.toolName,
                claimAgeMs: Date.now() - row.claimedAt.getTime(),
            });
            continue;
        }

        // ── A WORK IQ WRITE IS NEVER SENT FROM HERE (Step 5b4) ──────────────
        //
        // Work IQ answers only a person's delegated token, and this pass holds
        // none: a run sends its own Work IQ write on the member's token, and a
        // person approving one sends it on their own sign-in (owner decision
        // 2026-12-13). Asked before every other check, so the pass decides
        // nothing about a row its run is about to claim. A claimed row was
        // handled above; an unclaimed one older than the grace was never sent,
        // because the claim comes before the call, so FAILED is honest.
        if (isWorkIqServerUrl(row.endpointUrl)) {
            if (Date.now() - row.attemptedAt.getTime() < WORK_IQ_UNSENT_ROW_GRACE_MS) {
                result.inFlight += 1;
                continue;
            }
            await refuse(
                'A Work IQ write is sent only inside its run, or by the person who approves it, and '
                    + 'this one was never sent. Nothing was sent.',
            );
            continue;
        }

        if (!row.connectionId) {
            await refuse('The connection was deleted after this write was approved.');
            continue;
        }

        const connection = connections.get(row.connectionId);
        if (!connection || !connection.isEnabled) {
            await refuse('The connection is gone or disabled, so nothing was sent.');
            continue;
        }

        // Re-checked HERE as well as at approval. An operator can narrow the rung
        // in the window between the two, and narrowing must take effect at the
        // last possible moment rather than at the first.
        const rung = coerceStoredMode(connection.externalWriteMode);
        if (rung === 'DISABLED' || rung === 'DRY_RUN') {
            await refuse(`The connection is now at ${rung}, so the write was not sent.`);
            continue;
        }

        // ── AND A NARROWING THE PAIR ABOVE CANNOT SEE ───────────────────────
        //
        // `DISABLED`/`DRY_RUN` was the whole test while every row here was
        // opened at `PROPOSE_ONLY` — nothing wider existed. It is not enough
        // once `AUTOMATIC` rows exist: a connection narrowed from `AUTOMATIC`
        // to `PROPOSE_ONLY` is an operator saying "writes through here need a
        // human now", and the rows already opened WITHOUT one are exactly what
        // that instruction is about. They pass the pair above, because
        // `PROPOSE_ONLY` is neither value.
        const narrowed = rowRungNarrowedRefusal(row.mode, rung);
        if (narrowed) {
            await refuse(narrowed);
            continue;
        }

        // ── AN A2A TASK TO A PEER (#3679) ────────────────────────────────────
        //
        // The three checks above are the ladder's and apply to every row. What
        // follows them for an MCP write — a URL, a minted token, a paired read
        // tool — does not exist for a peer: where it goes is its pinned card,
        // and its prior state is the pin it was authorised under. So a peer's
        // row leaves the loop here, to the one function that re-asks the kill,
        // admission, the basis and the bounds, signs it, and sends it through
        // the A2A client on the same wire.
        if (connection.provider === A2A_PEER_PROVIDER_ID) {
            const outcome = await sendA2aJournalRow(ctx, row, connection, input.a2a);
            if (outcome === 'APPLIED') result.applied += 1;
            else if (outcome === 'ACCEPTED') result.accepted += 1;
            else if (outcome === 'INDETERMINATE') result.indeterminate += 1;
            else if (outcome === 'IN_FLIGHT') result.inFlight += 1;
            else result.refused += 1;
            continue;
        }

        // ── THE AGENT MAY HAVE BEEN STOPPED SINCE THE ROW WAS OPENED ─────────
        //
        // Asked here, before the credential is opened or the far end is read,
        // and again right before the claim: the prior-state read in between is
        // a call to somebody else's server, and a switch pulled while it was
        // answering must still count. A state that cannot be read throws, and
        // the row stays PENDING and unsent.
        const stoppedNow = await agentStopRefusalAtSend(ctx, row);
        if (stoppedNow) {
            await refuse(stoppedNow.detail);
            continue;
        }

        const url = ((connection.configJson ?? {}) as { url?: unknown }).url;
        if (typeof url !== 'string' || !url.trim()) {
            await refuse('The connection has no URL configured.');
            continue;
        }
        // Authorised for ONE server. A connection pointed elsewhere since does
        // not take the row, or its prior-state read, to the new one.
        if (url.trim() !== row.endpointUrl.trim()) {
            await refuse('The connection now calls a different address from the one this write was authorised for.');
            continue;
        }

        let authorization: string | undefined;
        try {
            const secrets = connection.secretEncrypted
                ? (JSON.parse(await openTenantSecret(ctx.tenantId, connection.secretEncrypted)) as Record<string, unknown>)
                : {};
            // The SHARED resolver, so this pass and the "Test connection" button
            // agree about what a credential means. Its own docstring is explicit
            // that a second one is the shape where the button is green and the
            // runtime is broken.
            authorization = await authorizationFor(
                connection.id,
                (connection.configJson ?? {}) as Record<string, unknown>,
                secrets,
            );
        } catch {
            await refuse('The connection credentials are unusable, so nothing was sent.');
            continue;
        }
        const transport = { url: url.trim(), authorization };

        const pairing = await getPriorStateRead(ctx, row.toolName);
        if (!pairing) {
            // The pairing was cleared after approval. That is an operator
            // withdrawing the thing that makes this write accountable, and the
            // dispatch honours it rather than sending unaccountably.
            await refuse('The prior-state read pairing was removed after this was approved.');
            continue;
        }
        const read = parseExternalToolName(pairing.readToolName);
        if (!read) {
            await refuse('The paired prior-state read is not a usable external tool name.');
            continue;
        }

        const args = JSON.parse(row.argumentsJson) as Record<string, unknown>;

        // ── THE DRIFT CHECK IS MODE-AWARE, BECAUSE DRIFT MEANS TWO THINGS ───
        //
        // See the file header's "two rungs, two questions" section. At
        // `PROPOSE_ONLY` the authority was a person reading ONE record, so the
        // check is "has that record moved". At `AUTOMATIC` the authority was a
        // TEMPLATE AND ITS BOUNDS, so the check is "do those bounds still admit
        // this call" — re-resolved now, because a target population is data.
        //
        // The branch is on the ROW's recorded mode, never on the connection's
        // current one: the question is what stood in for the human WHEN THIS
        // WRITE WAS AUTHORISED. Whether the connection may still be written to
        // at all is the separate check above, plus `rowRungNarrowedRefusal`.
        if (coerceStoredMode(row.mode) === 'AUTOMATIC') {
            const boundRefusal = await automaticBoundRefusalAtSend(ctx, {
                toolName: row.toolName,
                parameterSetLabel: row.parameterSetLabel,
                argumentsJson: row.argumentsJson,
            });
            if (boundRefusal) {
                await refuse(boundRefusal);
                continue;
            }
            // The prior state is NOT re-read here. It was read and journalled
            // before the row was opened — owner decision 2's precondition, at
            // every rung — and the row's copy is the evidence of the state the
            // decision was made against. Re-reading to compare would refuse
            // whenever the far end is merely busy, which makes the unattended
            // rung unusable for the unattended workload it exists for, while
            // protecting nothing any human signed. Overwriting the stored copy
            // would be worse: it would destroy that evidence.
        } else {
            let current: unknown;
            try {
                current = await callTool(transport, read.toolName, args);
            } catch {
                // The READ failed. Nothing was sent, so this is a clean FAILED —
                // decision 2 makes unreadable prior state a refusal, not a warning.
                await refuse('The prior-state read could not be run, so the write was not sent.');
                continue;
            }

            if (canonical(current) !== canonical(JSON.parse(row.priorStateJson))) {
                await refuse(
                    'The record changed after this write was approved, so what a human reviewed is '
                        + 'no longer what would happen. Nothing was sent; re-propose it against the '
                        + 'current state.',
                );
                continue;
            }
        }

        // ── THE TOOL'S OWN PRECONDITION, AT EVERY RUNG (#3671) ──────────────
        //
        // The drift check above protects what a human READ; the bound check
        // protects what a template ADMITS. Neither knows a fact that belongs to
        // one tool. For the service-principal disable that fact is "the agent is
        // still contained": a PROPOSE_ONLY disable approved after its agent's
        // ownership transfer completed would otherwise still leave, because the
        // principal's record did not move and no template is involved.
        const precondition = SEND_PRECONDITIONS.get(row.advertisedToolName);
        if (precondition) {
            const refusal = await precondition(ctx, args, coerceStoredMode(row.mode));
            if (refusal) {
                await refuse(refusal);
                continue;
            }
        }

        const stoppedSince = await agentStopRefusalAtSend(ctx, row);
        if (stoppedSince) {
            await refuse(stoppedSince.detail);
            continue;
        }

        // ── CLAIM, THEN SEND (#5256) ────────────────────────────────────────
        //
        // As late as it can possibly be: the rung re-check, the prior-state
        // read, the drift and bound checks and the tool's own precondition all
        // ran above, and each of them leaves the row UNCLAIMED and freely
        // retryable. So a standing claim means a send was imminent or happened,
        // which is the only state that needs care.
        //
        // The `updateMany` is the whole mechanism. Conditioned on the row still
        // being PENDING and still unclaimed, so of two overlapping passes
        // exactly one comes back with count 1; the other gets 0 and sends
        // nothing. This is the single statement that makes a double-send
        // unrepresentable rather than unlikely.
        const claim = await runInTenantContext(ctx, (db) =>
            db.externalWriteJournal.updateMany({
                where: { id: row.id, tenantId: input.tenantId, outcome: 'PENDING', claimedAt: null },
                data: { claimedAt: new Date() },
            }),
        );
        if (claim.count === 0) {
            // Lost the race, or the row was settled by someone else while the
            // checks above were running. Either way it is not ours to send.
            result.inFlight += 1;
            logger.info('external write already claimed by another pass; not sent', {
                component: 'external-write-dispatch',
                tenantId: input.tenantId,
                journalId: row.id,
                tool: row.toolName,
            });
            continue;
        }

        let sent: unknown;
        try {
            sent = await callTool(transport, row.advertisedToolName, args);
        } catch (err) {
            // INDETERMINATE, not FAILED. The request may have arrived and been
            // applied before the connection broke, and FAILED is a positive claim
            // that the far end changed nothing — which nobody here can make.
            await settleWrite(
                ctx,
                row.id,
                'INDETERMINATE',
                `The write was sent and no answer came back: ${(err as Error).message}`,
            );
            result.indeterminate += 1;
            continue;
        }

        // ── AN ERROR RESULT IS NOT A SUCCESS (#3671) ────────────────────────
        //
        // MCP reports a tool's own failure IN-BAND: the call returns normally
        // with `isError: true`. This pass used to read only "did `callTool`
        // throw", so a refused write settled `ACCEPTED` — or `APPLIED` — on the
        // strength of a refusal. The disable endpoint refuses in-band by design
        // (an already-disabled principal, the connection's own principal), and
        // so does the grant (a subject who already holds longer access), so the
        // case is reachable rather than theoretical.
        //
        // `INDETERMINATE`, not `FAILED`. Our own endpoints refuse before sending
        // anything, but this pass cannot tell our endpoint from a customer's
        // server by its answer, and `FAILED` is the positive claim that the far
        // end changed nothing. The refusal's own words go on the row — sanitised
        // and encrypted by `settleWrite` — because they are what tells the
        // human it needs whether anything did.
        if (isErrorResult(sent)) {
            await settleWrite(
                ctx,
                row.id,
                'INDETERMINATE',
                `The far end answered the write with an error result, so it is not known whether `
                    + `anything changed: ${errorResultText(sent)}`,
            );
            result.indeterminate += 1;
            continue;
        }

        if (ASYNC_DELIVERY_TOOLS.has(row.advertisedToolName)) {
            // ACCEPTED, not APPLIED. `callTool` returned when the far end took
            // the request, which for this tool is at acceptance and not at
            // delivery — so `APPLIED` would be a positive claim that the far
            // end changed, the exact mirror of the claim the catch arm above
            // refuses to make in the other direction.
            //
            // The detail says what is and is not known, because this row is
            // terminal until something promotes it and the operator reading it
            // has no other source for that distinction.
            await settleWrite(
                ctx,
                row.id,
                'ACCEPTED',
                'The far end accepted this request and delivers asynchronously, so it is not yet '
                    + 'known to have taken effect. Confirm with the paired prior-state read before '
                    + 'treating the access as granted.',
            );
            result.accepted += 1;
            continue;
        }

        await settleWrite(ctx, row.id, 'APPLIED', null);
        result.applied += 1;
    }

    logger.info('external write dispatch complete', {
        component: 'external-write-dispatch',
        tenantId: input.tenantId,
        scanned: result.scanned,
        applied: result.applied,
        refused: result.refused,
        indeterminate: result.indeterminate,
        inFlight: result.inFlight,
    });
    return result;
}

/** Every tenant holding a PENDING external write, for the fan-out. */
export async function tenantsWithPendingExternalWrites(db: PrismaClient): Promise<string[]> {
    const rows = await db.externalWriteJournal.groupBy({
        by: ['tenantId'],
        where: { outcome: 'PENDING' },
    });
    return rows.map((r) => r.tenantId);
}

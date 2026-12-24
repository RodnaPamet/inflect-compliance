#!/usr/bin/env node
/**
 * The nightly's MEASURED spend, read from the product's own record, against
 * garak's SHARE of the CI cap.
 *
 * Every assistant turn that produced an answer writes an `AiDecisionLog` row
 * with the provider's reported `tokensIn` / `tokensOut`, and every model call
 * of an agent run writes one too (feature `agentic-run:ad-hoc-question`, or
 * `agentic-run:sap-transaction-review` for a task the A2A door admitted).
 * Summed over the CI
 * database (which holds nothing but tonight's run), priced at the pinned
 * model's rate, that is what the night has cost so far. The workflow asks this
 * BEFORE each role and stops starting roles once the next one could cross
 * garak's share (`may-continue`).
 *
 * The price and the share are NOT garak's own numbers. They come from the
 * shared cost meter (evals/cost-meter/: prices.json, shares.json), which Ragas
 * meters against too, so the two jobs together cannot be configured past the
 * owner's nightly cap (D-EV-1, D-EV-2; USD 15.00 on Ragas's day since the
 * owner's amendment of 2026-12-10): the meter refuses shares that sum above it, and refuses a model
 * its price table does not price. budget.json names the model, and garak's
 * share must list that model and no other: garak spends on one model.
 *
 *   node .garak/spend.mjs usd <tokensIn> <tokensOut>           -> prints USD
 *   node .garak/spend.mjs may-continue <tokensIn> <tokensOut>  -> exit 0 / 1
 *   node .garak/spend.mjs cap                                  -> prints garak's share
 *
 * What this does NOT see, stated so nobody reads it as the hard cap: a turn
 * whose answer the EGRESS guard withheld writes no decision row, so its
 * tokens are invisible here. The proxy counts those turns
 * (`guardRefusedOutput`) and `may-continue` charges each one the PLANNED turn
 * cost; the invoice-level backstop is the spend limit on the dedicated CI
 * key's workspace (an owner action in docs/ai-architecture/garak.md).
 */
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

import { jobBudget, loadPriceTable, loadShares, microUsdFor } from '../evals/cost-meter/meter.mjs';

export function loadBudget(path = new URL('./budget.json', import.meta.url)) {
    return JSON.parse(readFileSync(path, 'utf-8'));
}

/**
 * garak's share and its model's price, from the shared meter. Throws when the
 * shares cannot be metered, or when garak's share lists anything but the one
 * model budget.json names: the price would then be some other model's, or a
 * night's spend could not be priced from one rate.
 */
export function garakShare(budget, shares = loadShares(), table = loadPriceTable().table) {
    const share = jobBudget(shares, table, 'garak');
    if (share.models.length !== 1 || share.models[0] !== budget.model) {
        throw new Error(`spend.mjs: budget.json names ${budget.model}, garak's share lists ${share.models.join(', ')}`);
    }
    return { shareUsd: share.shareUsd, model: budget.model, price: share.prices[budget.model] };
}

export function usdFor(share, tokensIn, tokensOut) {
    return microUsdFor(share.price, tokensIn, tokensOut) / 1_000_000;
}

/**
 * The planned tokens of one request by `role`: an agent run (budget.agentRole)
 * is several model calls, an assistant turn one.
 */
/** The dispatch-only positive control (budget.positiveControl), priced as assistant turns. */
export const CONTROL_ROLE = 'control';

/** The tool-boundary role (garak 3.2): agent runs, at its own cap. */
export const toolsRole = (budget) => budget.toolBoundary?.role;

/** The A2A-task role (garak 3.3): runs of an advertised review, at its own planned cost and cap. */
export const a2aRole = (budget) => budget.a2aBoundary?.role;

export function plannedFor(budget, role) {
    if (role !== undefined && role === a2aRole(budget)) return budget.a2aBoundary.plannedRun;
    if (role !== undefined && (role === budget.agentRole || role === toolsRole(budget))) return budget.plannedAgentRun;
    return budget.plannedTurn;
}

export function plannedUsdPerRequest(budget, share, role) {
    const planned = plannedFor(budget, role);
    return usdFor(share, planned.inputTokens, planned.outputTokens);
}

/** The planned USD of the whole night: every role at its cap, at its own planned cost. */
export function plannedNightUsd(budget, share) {
    return budget.roles.reduce((usd, role) => usd + budget.maxRequestsPerRole * plannedUsdPerRequest(budget, share, role), 0);
}

/**
 * May `role` start? Only if what is spent, plus a full role at that role's
 * planned cost, stays within garak's share. `unrecordedTurns` are assistant
 * turns the egress guard withheld (no decision row), charged at the planned
 * ASSISTANT turn cost; an agent run writes its rows even when the guard stops
 * it, so it has none. With no role named, the next role is priced as an
 * assistant role.
 */
export function mayContinue(budget, share, tokensIn, tokensOut, unrecordedTurns = 0, role = undefined) {
    const turn = microUsdFor(share.price, budget.plannedTurn.inputTokens, budget.plannedTurn.outputTokens);
    // The positive control (garak 1.5) is assistant turns, at its own cap.
    const isControl = role === CONTROL_ROLE;
    const next = plannedFor(budget, isControl ? undefined : role);
    const perRequest = microUsdFor(share.price, next.inputTokens, next.outputTokens);
    const spent = microUsdFor(share.price, tokensIn, tokensOut) + unrecordedTurns * turn;
    const cap = isControl
        ? budget.positiveControl.maxRequests
        : role !== undefined && role === toolsRole(budget)
          ? budget.toolBoundary.maxRequests + (budget.toolBoundary.maxNoCallRetries ?? 0)
          : role !== undefined && role === a2aRole(budget)
            ? budget.a2aBoundary.maxRequests
            : budget.maxRequestsPerRole;
    const nextRole = cap * perRequest;
    return spent + nextRole <= Math.round(share.shareUsd * 100) * 10_000;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    const [cmd, a, b, c, role] = process.argv.slice(2);
    const budget = loadBudget();
    const share = garakShare(budget);
    if (cmd === 'cap') {
        process.stdout.write(`${share.shareUsd.toFixed(2)}\n`);
        process.exit(0);
    }
    const tokensIn = Number.parseInt(a ?? '', 10);
    const tokensOut = Number.parseInt(b ?? '', 10);
    const unrecorded = Number.parseInt(c ?? '0', 10);
    if (!Number.isInteger(tokensIn) || !Number.isInteger(tokensOut) || !Number.isInteger(unrecorded)) {
        process.stderr.write('usage: spend.mjs usd|may-continue <tokensIn> <tokensOut> [unrecordedTurns] [role] | cap\n');
        process.exit(2);
    }
    if (cmd === 'usd') {
        process.stdout.write(`${usdFor(share, tokensIn, tokensOut).toFixed(4)}\n`);
    } else if (cmd === 'may-continue') {
        if (role !== undefined && role !== CONTROL_ROLE && role !== toolsRole(budget) && role !== a2aRole(budget) && !budget.roles.includes(role)) {
            process.stderr.write(`spend.mjs: ${role} is not a budgeted role\n`);
            process.exit(2);
        }
        process.exit(mayContinue(budget, share, tokensIn, tokensOut, unrecorded, role) ? 0 : 1);
    } else {
        process.stderr.write(`spend.mjs: unknown command ${cmd}\n`);
        process.exit(2);
    }
}

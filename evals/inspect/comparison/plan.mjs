#!/usr/bin/env node
/**
 * What the model comparison run reads from its plan (`plan.json`), before any
 * dependency is installed. `src/lib/ai/evals/model-comparison.ts` holds the
 * plan's schema and its consistency rules, checked in Jest; this file only
 * reads it.
 *
 *   node plan.mjs approve            exit 1 unless the owner's cap is recorded
 *   node plan.mjs matrix             the candidates, as a JSON array of ids
 *   node plan.mjs budget <revision>  that candidate's product pass, in the
 *                                    shape of evals/inspect/budget.json
 *
 * A candidate the plan does not name is refused, so a typed id never reaches
 * the application as a model to call.
 */
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

export const PLAN_PATH = new URL('./plan.json', import.meta.url);
export const loadPlan = (path = PLAN_PATH) => JSON.parse(readFileSync(path, 'utf8'));

/** Why the plan may not spend, or null when the owner's cap covers it. */
export function spendRefusal(plan) {
    const caps = plan.candidates.reduce((sum, c) => sum + c.productCapUsd + c.standardCapUsd, 0);
    if (typeof plan.approvedCapUsd !== 'number') return `the plan holds no approved cap (approvedCapUsd); it could spend up to USD ${caps.toFixed(2)}`;
    if (caps > plan.approvedCapUsd + 1e-9) return `the caps sum to USD ${caps.toFixed(2)}, above the approved USD ${plan.approvedCapUsd.toFixed(2)}`;
    return null;
}

export function candidateOf(plan, revision) {
    const c = plan.candidates.find((x) => x.revision === revision);
    if (!c) throw new Error(`"${revision}" is not a candidate of the plan`);
    return c;
}

/** `candidate`'s product pass as the harness's budget file states one. */
export function productBudget(plan, revision) {
    const c = candidateOf(plan, revision);
    return {
        nightlyCapUsd: c.productCapUsd,
        model: c.revision,
        ...c.price,
        epochs: plan.product.epochs,
        plannedEnginePass: plan.product.plannedEnginePass,
    };
}

/** The cost meter's share and price table for `revision`'s standard evaluations. */
export function standardShare(plan, revision) {
    const c = candidateOf(plan, revision);
    const models = [c, plan.judge];
    return {
        shares: { nightlyCapUsd: c.standardCapUsd, shares: { comparison: { usd: c.standardCapUsd, models: models.map((m) => m.revision) } } },
        table: { version: plan.pricesAsOf, models: Object.fromEntries(models.map((m) => [m.revision, { provider: m.provider, ...m.price }])) },
    };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    const [verb, revision] = process.argv.slice(2);
    const plan = loadPlan();
    const refusal = spendRefusal(plan);
    if (verb === 'matrix') process.stdout.write(`${JSON.stringify(plan.candidates.map((c) => c.revision))}\n`);
    else if (verb === 'approve' || verb === 'budget') {
        if (refusal) {
            process.stderr.write(`model comparison refused: ${refusal}\n`);
            process.exit(1);
        }
        if (verb === 'budget') process.stdout.write(`${JSON.stringify(productBudget(plan, revision), null, 4)}\n`);
    } else {
        process.stderr.write('usage: plan.mjs approve | matrix | budget <revision>\n');
        process.exit(2);
    }
}

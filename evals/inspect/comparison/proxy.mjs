#!/usr/bin/env node
/**
 * The metering proxy for one candidate's standard evaluations: the shared cost
 * meter (`evals/cost-meter/`), under the comparison plan's cap and prices
 * instead of the weekly shares. It holds the API key; the evaluation container
 * is given a placeholder and this address. It serves two models, the candidate
 * and the judge, and refuses a call the cap cannot hold.
 *
 *   COMPARISON_CANDIDATE=<revision> ANTHROPIC_API_KEY=… node proxy.mjs
 */
import { createProxy } from '../../cost-meter/anthropic-proxy.mjs';
import { priceTableHash } from '../../cost-meter/meter.mjs';
import { loadPlan, spendRefusal, standardShare } from './plan.mjs';

const plan = loadPlan();
const refusal = spendRefusal(plan);
if (refusal) {
    process.stderr.write(`model comparison refused: ${refusal}\n`);
    process.exit(1);
}
const { shares, table } = standardShare(plan, process.env.COMPARISON_CANDIDATE ?? '');
const port = Number(process.env.COST_METER_PORT ?? 8787);
const { server, state } = createProxy({
    job: 'comparison',
    apiKey: process.env.ANTHROPIC_API_KEY,
    workspaceId: process.env.ANTHROPIC_WORKSPACE_ID ?? '',
    maxOutputTokens: plan.standard.maxOutputTokens,
    shares,
    priceTable: { table, hash: priceTableHash(Buffer.from(JSON.stringify(table))) },
});
server.listen(port, '127.0.0.1', () => {
    const s = state();
    process.stderr.write(`model-comparison proxy: 127.0.0.1:${port}, models ${s.models.join(', ')}, cap USD ${s.shareUsd}\n`);
});
const stop = () => server.close(() => process.exit(0));
process.on('SIGTERM', stop);
process.on('SIGINT', stop);

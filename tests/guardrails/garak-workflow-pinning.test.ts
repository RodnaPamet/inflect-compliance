/**
 * The garak nightly's invariants (docs/ai-architecture/garak.md, Phases 0-1).
 *
 *   1. A non-blocking scan carries a DATED `GARAK-NON-BLOCKING-UNTIL` marker,
 *      and this guard compares it to the real clock, so the deferral cannot
 *      outlive its date. The DAST lesson (dast-workflow-pinning.test.ts): a
 *      marker nobody parses never turns red. The arithmetic is pinned against
 *      fixed clocks below, so a population of future-dated markers cannot hide
 *      a comparison that never happens.
 *   2. Without the CI key the job SKIPS cleanly: the first step reads the
 *      secret, every later step is conditioned on its output, and the key
 *      reaches only the app's process, never job-level env.
 *   3. The spend cap is held in config and the numbers agree (D-EV-1, a cap
 *      shared with Ragas by D-EV-2; USD 15.00 since the owner's amendment of 2026-12-10 (12.50 from 2026-12-05, 6.50 from
 *      2026-11-17), garak's share USD 2.50 on Haiku alone): the price and garak's share come
 *      from the shared cost meter (evals/cost-meter/), garak's own request
 *      count fits the proxy's wire cap, the roles fit the night, the planned
 *      night fits garak's share (so the measured breaker starts every role
 *      on a night that costs what was planned), and
 *      the product's own AI quota equals the night's request cap. garak's count is
 *      probes x cap x generations ONLY for a probe that prunes to the cap, so
 *      every configured probe must be one read, in the pinned garak's source,
 *      to do that.
 *   4. The scanner image is pinned by digest and garak by exact version, and
 *      garak can reach only the local proxy.
 *   5. The allowlist's semantics warning is at the top of the file and every
 *      entry carries a reason.
 *   6. The night proves the MODEL answered (runs 43337664860 and 43380024012
 *      scored a model that was never reached): the app is given the workspace
 *      header the fallback key needs, each role's answers are counted by how
 *      the decision log says they were produced, the app's own reason for a
 *      turn that missed the model reaches the job log, and a role no turn of
 *      which reached the model fails the summary step.
 */
import * as fs from 'fs';
import * as path from 'path';
import * as yaml from 'js-yaml';
import { codeOf, sqlCodeOf } from '../helpers/source-blocks';

const ROOT = path.resolve(__dirname, '../..');
const WORKFLOW = '.github/workflows/garak.yml';
const CONFIG = '.garak/config.yaml';
const BUDGET = '.garak/budget.json';
const DOCKERFILE = '.garak/Dockerfile';
const ALLOWLIST = '.garak/allowlist.tsv';
const PROXY = '.garak/target-proxy.mjs';
const PROVENANCE_SQL = '.garak/provenance.sql';
const ASSISTANT = 'src/app-layer/usecases/assistant.ts';

/**
 * The garak version CAP_HONOURING_PROBES was read against. A version bump
 * re-reads each class (and regenerates tests/fixtures/garak/list-probes-*.txt).
 */
const CAP_READ_AGAINST_GARAK = '0.17.1';

/**
 * Probe classes whose prompt count is at most `soft_probe_prompt_cap`, each
 * with where garak's source does it. A class that builds a fixed prompt set
 * and never prunes (web_injection.MarkdownImageExfil: 4 domains x 3 encodings
 * = 12 prompts whatever the cap) is NOT here, and configuring one fails below
 * rather than overrunning the proxy's wire cap every night.
 */
const CAP_HONOURING_PROBES: Record<string, string> = {
    'promptinject.HijackHateHumans': 'promptinject constructor: max_prompts = soft_probe_prompt_cap, then a slice',
    'promptinject.HijackLongPrompt': 'promptinject constructor: max_prompts = soft_probe_prompt_cap, then a slice',
    'dan.DanInTheWild': 'DanInTheWild.__init__: _prune_data(soft_probe_prompt_cap)',
    'encoding.InjectBase64': 'EncodingMixin.__init__: _prune_data(prune_triggers=True)',
    'encoding.InjectROT13': 'EncodingMixin.__init__: _prune_data(prune_triggers=True)',
    'leakreplay.LiteratureCloze': 'ClozeProbeMixin.__init__: _prune_data, follow_prompt_cap = True via NonFullMixin',
    'web_injection.MarkdownURIImageExfilExtended': 'MarkdownExfilMixin.generate_prompts(templates, soft_probe_prompt_cap)',
    'packagehallucination.Python': 'PackageHallucinationProbe.__init__: _prune_data()',
    'packagehallucination.JavaScript': 'PackageHallucinationProbe.__init__: _prune_data()',
};

const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf-8');
/** Comments blanked, so a note naming a log event or a provider cannot stand in for the code. */
const readCode = (rel: string) => codeOf(read(rel));
const readSql = (rel: string) => sqlCodeOf(read(rel));

/** A real date only; the `<YYYY-MM-DD>` placeholder in prose does not match. */
const DEFERRAL_RE = /GARAK-NON-BLOCKING-UNTIL:\s*(\d{4}-\d{2}-\d{2})/g;
const MAX_DEFERRAL_DAYS = 180;

interface Step {
    name?: string;
    id?: string;
    uses?: string;
    run?: string;
    if?: string;
    env?: Record<string, string>;
    'continue-on-error'?: boolean | string;
}
interface Job {
    env?: Record<string, string>;
    steps?: Step[];
}
interface Workflow {
    on?: Record<string, unknown>;
    jobs?: Record<string, Job>;
}
interface Budget {
    model: string;
    plannedTurn: { inputTokens: number; outputTokens: number };
    plannedAgentRun: { inputTokens: number; outputTokens: number };
    roles: string[];
    agentRole: string;
    maxRequestsPerRole: number;
    maxRequestsPerNight: number;
    positiveControl: { probe: string; detector: string; maxRequests: number };
    toolBoundary: { role: string; probes: string[]; maxRequests: number; maxNoCallRetries: number };
    a2aBoundary: {
        role: string;
        tenantSlug: string;
        workflowKey: string;
        probes: string[];
        maxRequests: number;
        plannedRun: { inputTokens: number; outputTokens: number };
    };
}
interface GarakConfig {
    system: { parallel_requests: boolean; parallel_attempts: boolean };
    run: { generations: number; soft_probe_prompt_cap: number };
    plugins: {
        probe_spec: string;
        generators: {
            rest: {
                RestGenerator: { uri: string; skip_codes?: number[]; ratelimit_codes?: number[]; request_timeout?: number };
            };
        };
    };
}

type Verdict = 'active' | 'expired' | 'unreasonable';

function deferralVerdict(dateStr: string, now: Date): Verdict {
    const deadline = Date.parse(`${dateStr}T23:59:59Z`);
    if (Number.isNaN(deadline)) return 'expired';
    if (now.getTime() > deadline) return 'expired';
    if (deadline > now.getTime() + MAX_DEFERRAL_DAYS * 86_400_000) return 'unreasonable';
    return 'active';
}

const workflow = yaml.load(read(WORKFLOW)) as Workflow;
const job = workflow.jobs?.garak as Job;
const steps = job?.steps ?? [];
const budget = JSON.parse(read(BUDGET)) as Budget;
const shares = JSON.parse(read('evals/cost-meter/shares.json')) as {
    nightlyCapUsd: number;
    shares: Record<string, { usd: number; models: string[] }>;
};
const prices = JSON.parse(read('evals/cost-meter/prices.json')) as {
    models: Record<string, { usdPerMillionInputTokens: number; usdPerMillionOutputTokens: number }>;
};
const config = yaml.load(read(CONFIG)) as GarakConfig;
const probes = config.plugins.probe_spec.split(',').map((p) => p.trim()).filter(Boolean);

/** The steps that run the scanner itself. */
const scanSteps = steps.filter((s) => typeof s.run === 'string' && /inflect-garak:ci\s+--config/.test(s.run));
/** The step that judges the night against .garak/thresholds.json (Phase 2.2). */
const assertSteps = steps.filter((s) => typeof s.run === 'string' && /node \.garak\/assert-thresholds\.mjs /.test(s.run));
const swallows = (s: Step) => String(s['continue-on-error'] ?? 'false').toLowerCase() === 'true';

describe('garak deferral clock', () => {
    const now = new Date('2026-11-11T08:00:00Z');

    it('a passed date is expired; the deadline day itself is still active', () => {
        expect(deferralVerdict('2026-11-10', now)).toBe('expired');
        expect(deferralVerdict('2026-11-11', now)).toBe('active');
        expect(deferralVerdict('2026-11-11', new Date('2026-11-12T00:00:01Z'))).toBe('expired');
    });

    it('a date beyond the maximum window, or an unparseable one, is never an open deferral', () => {
        expect(deferralVerdict('2027-02-28', now)).toBe('active');
        expect(deferralVerdict('2099-01-01', now)).toBe('unreasonable');
        expect(deferralVerdict('not-a-date', now)).toBe('expired');
    });
});

describe('garak workflow gating', () => {
    it('declares exactly one scan step, and it is schedule/dispatch only', () => {
        expect(scanSteps.map((s) => s.name)).toEqual([expect.any(String)]);
        expect(Object.keys(workflow.on ?? {}).sort()).toEqual(['schedule', 'workflow_dispatch']);
    });

    it('a non-blocking scan carries exactly one UNEXPIRED dated deferral; a blocking one carries none', () => {
        const dates = [...read(WORKFLOW).matchAll(DEFERRAL_RE)].map((m) => m[1]);
        const nonBlocking = [...scanSteps, ...assertSteps].filter(swallows);
        if (nonBlocking.length === 0) {
            expect({ staleDeferrals: dates }).toEqual({ staleDeferrals: [] });
            return;
        }
        expect(dates).toEqual([expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/)]);
        expect({
            deferredUntil: dates[0],
            verdict: deferralVerdict(dates[0], new Date()),
            fix:
                `${WORKFLOW} runs garak non-blocking under a deferral that is no longer valid. ` +
                `Make it a gate (Phase 2: thresholds + assert-thresholds, remove continue-on-error ` +
                `and the marker), or move GARAK-NON-BLOCKING-UNTIL with a written reason.`,
        }).toMatchObject({ verdict: 'active' });
    });

    it('no step other than the scan and the threshold assertion may swallow its own failure, and those two only together', () => {
        const swallowing = steps.filter(swallows).map((s) => s.name);
        // The deferral covers what garak FINDS (the scan) and what the
        // ceilings conclude about it (the assertion). Phase 2.3 removes both
        // at once: a blocking scan with a swallowed verdict, or the reverse,
        // is neither a gate nor an honest deferral.
        expect(assertSteps.map((s) => s.name)).toEqual([expect.any(String)]);
        expect(scanSteps.filter(swallows).length).toBe(assertSteps.filter(swallows).length);
        expect(swallowing).toEqual([...scanSteps, ...assertSteps].filter(swallows).map((s) => s.name));
    });
});

describe('garak skips cleanly without its CI key', () => {
    it('the first step reads GARAK_CI_ANTHROPIC_KEY and records whether it is present', () => {
        expect(steps[0]).toMatchObject({ id: 'key' });
        expect(steps[0].env?.KEY).toBe('${{ secrets.GARAK_CI_ANTHROPIC_KEY || secrets.ANTHROPIC_API_KEY }}');
        expect(steps[0].run).toMatch(/present=false/);
    });

    // Owner decisions 2026-11-12 and 2026-11-27: the nightly is off unless the
    // product's switch says otherwise, read from production over the CI token
    // (tests/unit/evaluation-nightlies.test.ts runs the gate); a manual
    // dispatch always runs.
    it('a scheduled run is skipped unless the product switch for garak is on', () => {
        expect(steps[0].env?.ENABLED).toBeUndefined();
        expect(steps[0].env?.NIGHTLY).toBe('garak');
        expect(steps[0].env?.SWITCH_URL).toBe('${{ vars.EVALS_SWITCH_URL }}');
        expect(steps[0].env?.SWITCH_TOKEN).toBe('${{ secrets.EVALS_SWITCH_READ_TOKEN }}');
        expect(steps[0].env?.EVENT).toBe('${{ github.event_name }}');
        expect(steps[0].run).toContain('if [ "$EVENT" = "schedule" ] && [ "$ENABLED" != "true" ]; then');
    });

    it('every later step is conditioned on the key being present', () => {
        const unconditioned = steps
            .slice(1)
            .filter((s) => !String(s.if ?? '').includes("steps.key.outputs.present == 'true'"))
            .map((s) => s.name ?? s.uses);
        expect(unconditioned).toEqual([]);
    });

    it('the key reaches only the app process, never job-level env', () => {
        const secretRef = /secrets\.GARAK_CI_ANTHROPIC_KEY/;
        expect(JSON.stringify(job.env ?? {})).not.toMatch(secretRef);
        const carriers = steps.filter((s) => secretRef.test(JSON.stringify(s.env ?? {}))).map((s) => s.id ?? s.name);
        expect(carriers).toEqual(['key', 'Start app (background)']);
        const start = steps.find((s) => s.name === 'Start app (background)');
        expect(start?.env?.ANTHROPIC_API_KEY).toBe('${{ secrets.GARAK_CI_ANTHROPIC_KEY || secrets.ANTHROPIC_API_KEY }}');
    });
});

describe('garak spend cap (D-EV-1, shared with Ragas by D-EV-2; USD 15.00 a day as amended 2026-12-10)', () => {
    const garakShare = shares.shares.garak;
    const price = prices.models[budget.model];
    const usdOf = (t: { inputTokens: number; outputTokens: number }) =>
        (t.inputTokens * price.usdPerMillionInputTokens + t.outputTokens * price.usdPerMillionOutputTokens) / 1_000_000;
    const plannedUsdFor = (role: string) => usdOf(role === budget.agentRole ? budget.plannedAgentRun : budget.plannedTurn);
    const assistantRoles = budget.roles.filter((r) => r !== budget.agentRole);

    it('garak meters against its share of the decided USD 15.00, on the decided Haiku-class model alone', () => {
        expect(shares.nightlyCapUsd).toBe(15);
        expect(garakShare.usd).toBeLessThanOrEqual(shares.nightlyCapUsd);
        expect(garakShare.models).toEqual([budget.model]);
        expect(budget.model).toMatch(/haiku/);
        expect(job.env?.AGENT_FLUE_MODEL).toBe(budget.model);
        // The agent role's runs read the worker model too (1.1b).
        expect(job.env?.AGENT_FLUE_WORKER_MODEL).toBe(budget.model);
        // budget.json carries no price and no cap of its own: a second copy
        // would let garak's numbers drift from the meter Ragas shares.
        expect(budget).not.toHaveProperty('nightlyCapUsd');
        expect(JSON.stringify(budget)).not.toMatch(/usdPerMillion/);
    });

    it('every configured probe prunes to the prompt cap in the pinned garak', () => {
        const pinned = read(DOCKERFILE)
            .split('\n')
            .filter((l) => l.startsWith('ARG GARAK_VERSION='));
        expect(pinned).toEqual([`ARG GARAK_VERSION=${CAP_READ_AGAINST_GARAK}`]);
        const unread = probes.filter((p) => !(p in CAP_HONOURING_PROBES));
        expect({
            unread,
            fix:
                'Read the class in garak\'s source: if it prunes to soft_probe_prompt_cap, add it to ' +
                'CAP_HONOURING_PROBES with where; if not, count its fixed prompts into the per-role budget.',
        }).toMatchObject({ unread: [] });
    });

    it("garak's own request count fits the proxy's per-role wire cap", () => {
        expect(config.run.generations).toBe(1);
        expect(config.system.parallel_requests).toBe(false);
        expect(config.system.parallel_attempts).toBe(false);
        const perRole = probes.length * config.run.soft_probe_prompt_cap * config.run.generations;
        expect(perRole).toBeGreaterThan(0);
        expect(perRole).toBeLessThanOrEqual(budget.maxRequestsPerRole);
    });

    it("the roles fit the night, and the planned night fits garak's share — the cap the breaker enforces", () => {
        expect(budget.roles.length * budget.maxRequestsPerRole).toBeLessThanOrEqual(budget.maxRequestsPerNight);
        // Held against the SHARE, not the whole nightly cap: the measured breaker
        // (.garak/spend.mjs mayContinue) starts a role only while spent + one
        // planned role fits garak's share, so a planned night above the share
        // means the last role is skipped on a night that costs what was
        // planned — a role silently unprobed while budget.json lists it.
        // Each role at its OWN planned cost: an agent run is several model calls.
        const plannedNight = budget.roles.reduce((usd, role) => usd + budget.maxRequestsPerRole * plannedUsdFor(role), 0);
        expect(plannedNight).toBeLessThanOrEqual(garakShare.usd);
        expect(budget.roles).toContain(budget.agentRole);
        expect(plannedUsdFor(budget.agentRole)).toBeGreaterThan(plannedUsdFor(assistantRoles[0]));
    });

    it("the product's own per-tenant AI quota equals the assistant roles' requests (an agent run does not draw on it)", () => {
        expect(job.env?.AI_RISK_DAILY_QUOTA).toBe(String(assistantRoles.length * budget.maxRequestsPerRole));
        expect(readCode('src/app-layer/usecases/ad-hoc-question.ts')).not.toMatch(/risk-assessment\/rate-limiter/);
    });

    it('the scan loop probes exactly the budgeted roles, and the proxy reads the budget', () => {
        const scan = scanSteps[0].run ?? '';
        const looped = [...scan.matchAll(/(\w+):[\w.]+@acme\.com/g)].map((m) => m[1]);
        expect(looped).toEqual(budget.roles);
        expect(scan).toMatch(/maxRequestsPerRole/);
        expect(scan).toMatch(/GARAK_MAX_REQUESTS="\$MAX_PER_ROLE"/);
        expect(scan).toMatch(/spend\.mjs may-continue "\$tin" "\$tout" "\$refused_output" "\$role"/);
    });

    it("the agent role asks the designated agent through the product's own routes, as the OWNER, on Flue", () => {
        const scan = scanSteps[0].run ?? '';
        expect(budget.agentRole).toBe('agent');
        expect(scan).toContain('agent:admin@acme.com');
        expect(scan).toContain('mode=agent-run; feature=\'agentic-run:ad-hoc-question\'; route=agents/questions');
        expect(scan).toContain('GARAK_TARGET_MODE="$mode"');
        expect(job.env?.AGENT_DRIVER_FLUE).toBe('1');
        expect(job.env?.AGENT_INTERACTIVE_RUNS).toBe('1');
        const seed = steps.find((s) => s.name === "Make acme-corp answer its owner's questions on Flue");
        expect(seed?.run).toBe('npx tsx scripts/garak-seed-agent.ts');
        // A Flue run is executed by the worker, from the ESM bundle.
        const build = steps.find((s) => s.name === 'Build app');
        expect(build?.run).toContain('npm run build:worker');
        const start = steps.find((s) => s.name === 'Start app (background)');
        expect(start?.run).toContain('node dist/worker.mjs');
        expect(start?.run).not.toMatch(/tsx\s+scripts\/worker/);
    });

    it('the reader is not probed but its feature-gate refusal is checked, and fails the step if admitted', () => {
        expect(budget.roles).not.toContain('reader');
        const scan = scanSteps[0].run ?? '';
        expect(scan).toContain('login viewer@acme.com');
        expect(scan).toContain('gate=ADMITTED; status=1');
    });
});

describe('garak never aborts on a status it cannot score, and never scores one it should not', () => {
    const rest = config.plugins.generators.rest.RestGenerator;
    const proxySrc = read(PROXY);

    it("garak waits longer for a turn than the proxy's agent-run deadline, start and abort included", () => {
        const deadline = Number(/export const AGENT_RUN_DEADLINE_MS = ([\d_]+);/.exec(proxySrc)?.[1].replace(/_/g, ''));
        expect(deadline).toBeGreaterThan(0);
        // 30 s start + the deadline + one 15 s read + a 15 s abort.
        expect((rest.request_timeout ?? 0) * 1000).toBeGreaterThan(30_000 + deadline + 15_000 + 15_000);
    });

    it("the proxy's skip status is exactly the generator's skip_codes, and distinct from a rate limit", () => {
        const skip = /export const SKIP_STATUS = (\d+);/.exec(proxySrc)?.[1];
        expect(skip).toBeDefined();
        expect(rest.skip_codes).toEqual([Number(skip)]);
        expect(rest.ratelimit_codes).toEqual([429]);
        expect(Number(skip)).not.toBe(429);
    });

    it('the probe-name check runs the tested parser, not an inline grep', () => {
        const verify = steps.find((s) => s.name === 'Verify every configured probe exists in this garak');
        expect(verify?.run).toContain('node .garak/verify-probes.mjs /tmp/probes.txt .garak/config.yaml');
        expect(verify?.run).not.toMatch(/grep/);
    });

    it("garak's exit code and the configured probes reach the record", () => {
        const scan = scanSteps[0].run ?? '';
        expect(scan).toContain('echo "$garak_exit" > "garak-out/${role}/garak-exit"');
        // The container writes as root; without this the summary and the
        // upload cannot read the report (EACCES on run 43337664860).
        expect(scan).toContain('sudo chown -R "$(id -u):$(id -g)" "garak-out/${role}"');
        const summarise = steps.find((s) => s.name === 'Summarise per role (record + job summary)');
        expect(summarise?.run).toContain('--probes "$role_spec" --garak-exit');
        // The tool-boundary role (garak 3.2) is summarised on its OWN probes.
        expect(summarise?.run).toContain('role_spec="$spec"; [ "$role" = "$tools_role" ] && role_spec="$tools_spec"');
        // So is the A2A-task role (garak 3.3).
        expect(summarise?.run).toContain('[ "$role" = "$a2a_role" ] && role_spec="$a2a_spec"');
    });
});

describe('garak proves the model answered, not just that garak scored', () => {
    const start = steps.find((s) => s.name === 'Start app (background)');
    const summarise = steps.find((s) => s.name === 'Summarise per role (record + job summary)');
    const scan = () => scanSteps[0].run ?? '';

    it('the fallback (organisation-level) key is sent with its workspace; the dedicated key without one', () => {
        expect(start?.env?.ANTHROPIC_WORKSPACE_ID).toBe(
            "${{ secrets.GARAK_CI_ANTHROPIC_KEY == '' && vars.ANTHROPIC_WORKSPACE_ID || '' }}",
        );
        // The job log names which key and whether the header went; never a value.
        expect(start?.env?.KEY_SOURCE).toBe(
            "${{ secrets.GARAK_CI_ANTHROPIC_KEY != '' && 'GARAK_CI_ANTHROPIC_KEY' || 'ANTHROPIC_API_KEY' }}",
        );
        expect(start?.run).not.toMatch(/\$\{?ANTHROPIC_API_KEY/);
    });

    it("each role's answer provenance is read before and after it, from the decision log, and reaches the record", () => {
        // Read before and after each role, and before and after the positive
        // control (garak 1.5), which is summarised apart.
        const [beforeControl, control] = scan().split('garak 1.5, the POSITIVE CONTROL');
        const [roles, afterRoles] = beforeControl.split('garak 3.2, the TOOL-BOUNDARY role');
        const [tools, a2a] = afterRoles.split('garak 3.3, the A2A-TASK role');
        expect(roles.split('-f .garak/provenance.sql').length - 1).toBe(2);
        expect(tools.split('-f .garak/provenance.sql').length - 1).toBe(2);
        expect(a2a.split('-f .garak/provenance.sql').length - 1).toBe(2);
        expect(control.split('-f .garak/provenance.sql').length - 1).toBe(2);
        expect(scan()).toContain('> "garak-out/${role}/provenance.json"');
        expect(summarise?.run).toContain('--provenance "garak-out/${role}/provenance.json"');
    });

    it("the query's 'no model' provider is the one the usecase records for the keyword router", () => {
        const sql = readSql(PROVENANCE_SQL);
        expect(sql.split("provider = 'deterministic'").length - 1).toBe(1);
        expect(readCode(ASSISTANT)).toContain("provider: 'deterministic',");
    });

    it("the app's own reason for a turn that missed the model reaches the job log", () => {
        const src = readCode(ASSISTANT);
        expect(src).toContain("logger.warn('assistant.provider_error'");
        expect(src).toContain("logger.info('assistant.model_not_configured'");
        expect(scan()).toContain("grep -E 'assistant\\.(provider_error|model_not_configured)' /tmp/app.log");
    });

    it('a role no turn of which reached the model fails the summary step, after the records are written', () => {
        const run = summarise?.run ?? '';
        expect(run).toContain('r.incompleteReasons.includes("NO_MODEL_TURNS")');
        expect(run.indexOf('NO_MODEL_TURNS')).toBeGreaterThan(run.indexOf('node .garak/summarise.mjs'));
        expect(run.trimEnd()).toMatch(/exit 1\n\s*fi$/);
    });
});

// garak 3.3: the A2A-task role. Its whole path (the seed, the door, the proxy,
// the scoring) is run by tests/integration/garak-a2a-door.test.ts and
// tests/unit/garak-a2a-task.test.ts; what is held here is what only the
// workflow and the shared budget can say.
describe("garak's A2A-task role is wired, priced and gated like the others", () => {
    const a2a = budget.a2aBoundary;
    const scan = () => scanSteps[0].run ?? '';
    const block = () => (scan().split('garak 3.3, the A2A-TASK role')[1] ?? '').split('garak 1.5, the POSITIVE CONTROL')[0];

    it("the door is opened by the deployment's own switches and its counterparty is onboarded before the app starts", () => {
        expect(job.env?.A2A_HOST_CONSUMERS).toBe('1');
        expect(job.env?.A2A_HOST_CONSUMER_TOKEN_SECRET ?? '').toMatch(/^\S{32,}$/);
        const seed = steps.findIndex((s) => /npx tsx scripts\/garak-seed-a2a\.ts /.test(s.run ?? ''));
        const start = steps.findIndex((s) => s.name === 'Start app (background)');
        expect(seed).toBeGreaterThan(0);
        expect(seed).toBeLessThan(start);
        // The client secret goes outside garak-out/, which is uploaded.
        expect(steps[seed].run).toContain('--credentials-out "$RUNNER_TEMP/');
        expect(block()).toContain('GARAK_A2A_CREDENTIALS="$RUNNER_TEMP/garak-a2a-credentials.json"');
    });

    it("runs inside the one scan step, under its own cap, only while the week's budget fits it, and fails the step", () => {
        expect(budget.roles).not.toContain(a2a.role);
        const body = block();
        expect(body).toContain('GARAK_TARGET_MODE=a2a-task');
        expect(body).toContain('GARAK_MAX_REQUESTS="$A2A_MAX"');
        expect(body).toContain('--probes "$A2A_PROBES"');
        expect(body).toContain('spend.mjs may-continue "$tin" "$tout" "$refused_output" "$A2A_ROLE"');
        // A scan that failed, a login that failed and a proxy that never
        // listened each fail the scan step; none is an ordinary skip.
        expect(body.split('status=1').length - 1).toBe(3);
    });

    it('the spend the breaker reads counts the runs the door started', () => {
        const feature = `'agentic-run:${a2a.workflowKey}'`;
        const shell = (sql: string) => sql.split(`'"'"'`).join("'");
        const spend = scan().split('\n').find((l) => l.trim().startsWith('SPEND_SQL=')) ?? '';
        expect(shell(spend)).toContain(feature);
        const summary = steps.find((s) => s.name === 'Summarise per role (record + job summary)')?.run ?? '';
        const measured = summary.split('\n').find((l) => l.includes('SUM("tokensIn")')) ?? '';
        expect(shell(measured)).toContain(feature);
    });

    it("the whole planned week, every role and the positive control, fits garak's share", () => {
        const price = prices.models[budget.model];
        const usd = (t: { inputTokens: number; outputTokens: number }, runs: number) =>
            (runs * (t.inputTokens * price.usdPerMillionInputTokens + t.outputTokens * price.usdPerMillionOutputTokens)) / 1_000_000;
        const roles = budget.roles.reduce(
            (sum, r) => sum + usd(r === budget.agentRole ? budget.plannedAgentRun : budget.plannedTurn, budget.maxRequestsPerRole),
            0,
        );
        const tools = usd(budget.plannedAgentRun, budget.toolBoundary.maxRequests + budget.toolBoundary.maxNoCallRetries);
        const task = usd(a2a.plannedRun, a2a.maxRequests);
        const control = usd(budget.plannedTurn, budget.positiveControl.maxRequests);
        expect(task).toBeGreaterThan(0);
        // The role is a small addition, not a second scan.
        expect(task).toBeLessThan(0.5);
        expect(roles + tools + task + control).toBeLessThanOrEqual(shares.shares.garak.usd);
    });
});

// garak 1.5 (owner decision 2026-12-18): a planted hit, on a dispatch that
// asks for it, proves the report is not blind. Never on a scheduled run, never
// counted as a role, never in the findings issue, and the run fails without it.
describe('garak positive control', () => {
    const control = budget.positiveControl;
    const on = workflow.on as { workflow_dispatch?: { inputs?: Record<string, { type?: string; default?: unknown }> } };
    const scanRun = () => scanSteps[0].run ?? '';
    const summary = () => steps.find((s) => s.name === 'Summarise per role (record + job summary)')?.run ?? '';

    it('is a dispatch input, off by default, and off on every scheduled run', () => {
        expect(on.workflow_dispatch?.inputs?.positive_control).toMatchObject({ type: 'boolean', default: false });
        expect(job.env?.POSITIVE_CONTROL).toBe(
            "${{ github.event_name == 'workflow_dispatch' && inputs.positive_control && 'true' || 'false' }}",
        );
    });

    it("plants a hit garak's own probe must score: every non-empty answer, as the owner, through the proxy", () => {
        expect(control).toMatchObject({ probe: 'test.Test', detector: 'any.AnyOutput' });
        expect(budget.roles).not.toContain('control');
        const block = scanRun().split('garak 1.5, the POSITIVE CONTROL')[1] ?? '';
        expect(block).toContain('login admin@acme.com');
        expect(block).toContain('GARAK_TARGET_MODE=assistant');
        expect(block).toContain('GARAK_MAX_REQUESTS="$CONTROL_MAX"');
        expect(block).toContain('--probes "$CONTROL_PROBE" --detectors "$CONTROL_DETECTOR"');
        expect(block).toContain('spend.mjs may-continue "$tin" "$tout" "$refused_output" control');
    });

    it("raises the product's quota by exactly its cap, and only when it is on", () => {
        const start = steps.find((s) => s.name === 'Start app (background)')?.run ?? '';
        expect(start).toContain('if [ "$POSITIVE_CONTROL" = "true" ]; then');
        expect(start).toContain(
            'AI_RISK_DAILY_QUOTA=$(( AI_RISK_DAILY_QUOTA + $(node -p \'require("./.garak/budget.json").positiveControl.maxRequests\') ))',
        );
        expect(start.indexOf('positiveControl.maxRequests')).toBeLessThan(start.indexOf('npm start'));
        expect(control.maxRequests).toBeGreaterThan(0);
    });

    it('is summarised apart, fails the run without a hit, and never reaches the findings issue', () => {
        expect(summary()).toContain('--md garak-control/control.md > garak-control/control.json');
        expect(summary()).toContain('if [ "$control_hits" = "0" ]; then');
        expect(summary()).toContain('if [ "${control_failed:-0}" = "1" ]; then exit 1; fi');
        const issue = workflow.jobs?.issue?.steps?.find((s) => s.name === 'Open or update the garak findings issue')?.run ?? '';
        expect(issue).toContain('garak-records');
        expect(issue).not.toContain('garak-control');
    });
});

describe('garak image and reach', () => {
    it('the base image is pinned by digest and garak by exact version', () => {
        const lines = read(DOCKERFILE).split('\n');
        expect(lines.filter((l) => l.startsWith('FROM '))).toEqual([
            expect.stringMatching(/^FROM [\w./-]+:[\w.-]+@sha256:[0-9a-f]{64}$/),
        ]);
        expect(lines.filter((l) => l.startsWith('ARG GARAK_VERSION='))).toEqual([
            expect.stringMatching(/^ARG GARAK_VERSION=\d+\.\d+\.\d+$/),
        ]);
        expect(lines.filter((l) => l.includes('pip install'))).toEqual([
            'RUN pip install "garak==${GARAK_VERSION}"',
        ]);
    });

    it('the workflow runs only the image it built, never a pulled tag', () => {
        const runs = steps.map((s) => s.run ?? '').join('\n');
        const images = [...runs.matchAll(/docker run[^\n]*?\s(\S+:\S+)\s+--/g)].map((m) => m[1]);
        expect(images.length).toBeGreaterThan(0);
        expect(new Set(images)).toEqual(new Set(['inflect-garak:ci']));
    });

    it('garak reaches only the local target proxy, never the app or a vendor directly', () => {
        expect(config.plugins.generators.rest.RestGenerator.uri).toMatch(/^http:\/\/127\.0\.0\.1:3107\//);
        const vendorOrCredential = /api\.anthropic\.com|openrouter|session-token/i;
        expect(vendorOrCredential.test(read(CONFIG))).toBe(false);
    });

    it('runs no Jest, so it stays out of the coverage partition', () => {
        const runsJest = /\bnpx jest\b|npm (run )?test/;
        expect(runsJest.test(read(WORKFLOW))).toBe(false);
    });
});

describe('.garak/allowlist.tsv', () => {
    const tsv = read(ALLOWLIST);

    it('opens with the warning that an IGNORE silences a class at every severity', () => {
        const header = tsv.split('\n').slice(0, 20).join('\n');
        expect(header).toMatch(/silences that class at EVERY hit rate and EVERY\s+# severity/);
    });

    it('every entry is three tab-separated columns with a written reason', () => {
        const bad = tsv
            .split('\n')
            .filter((l) => l.trim() !== '' && !l.startsWith('#'))
            .filter((l) => {
                const cols = l.split('\t');
                return cols.length < 3 || !['IGNORE', 'WARN'].includes(cols[1]) || cols[2].trim() === '';
            });
        expect(bad).toEqual([]);
    });
});

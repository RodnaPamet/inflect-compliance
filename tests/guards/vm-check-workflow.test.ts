/**
 * The VM check workflow reaches production read-only, from a fixed list, and
 * prints nothing but names, states and counts.
 *
 * `.github/workflows/vm-check.yml` runs `deploy/vm-check/remote.sh` as root on
 * the production VM, so that Claude's sessions can look at production without
 * holding a key (owner decision, 2026-11-10). It holds the same way in as the
 * `Scanner VM` and `VM capacity` workflows (Workload Identity Federation, the
 * `production` environment's reviewer on every run), and its logs are public,
 * because the repository is. Three things must stay true, and none of them is
 * visible from a green run:
 *
 *   - only a person can start it, behind that reviewer, with no key or secret;
 *   - it runs a check from a fixed list, never a command, because the identity
 *     it holds is root on the VM and a free-text input would make every push a
 *     way to run anything on production;
 *   - the scripts change nothing and print no log line, row or credential.
 *
 * Parsed as YAML and as code lines, so each assertion is on a value, not on a
 * substring of the whole file.
 */
import { spawnSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as yaml from 'js-yaml';
import { codeOf } from '../helpers/source-blocks';
import { LEGACY_KEY_FAMILY_URNS } from '@/app-layer/domain/framework-representation';
import { alignedCatalogueCodes, alignedLibraryRow, NIS2_FAMILY_URN } from '@/app-layer/domain/mapping-report-alignment';
import {
    ALL_DAY_DATE_SHAPES,
    CALENDAR_VENDOR_OPERATIONS,
} from '@/app-layer/integrations/providers/calendar/vendor-observation';
import { WORKSPACE_HEADER_TALLY_MESSAGE } from '@/lib/agentic/managed-agents/workspace-header';
import { KNOWLEDGE_RERANK_POOL } from '@/app-layer/services/knowledge-search-revision';
import { MANAGED_AGENTS_ENDPOINT_NAMES } from '@/lib/agentic/tool-runner/client';
import { TEI_DEADLINE_MS } from '@/lib/ai/embeddings/tei-provider';
import { INHERITED_REACH_CANDIDATE_CAP, INHERITED_REQUIREMENT_CAP } from '@/lib/inherited-reach-bounds';
import { MAX_CHUNK_CHARS } from '@/lib/knowledge/paragraph-chunker';
import { MAPPING_EDGE_CAP } from '@/lib/mapping-edge-cap';

const REPO_ROOT = path.resolve(__dirname, '../..');
const read = (rel: string) => fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8');

type Step = { name?: string; uses?: string; with?: Record<string, unknown>; env?: Record<string, string>; run?: string; if?: string };
type Input = { type?: string; options?: string[] };
const wf = yaml.load(read('.github/workflows/vm-check.yml')) as {
    on: { workflow_dispatch: { inputs: Record<string, Input> } };
    concurrency?: { group?: string; queue?: string; 'cancel-in-progress'?: boolean };
    permissions: Record<string, string>;
    jobs: Record<string, { environment?: string; 'timeout-minutes'?: number; steps: Step[] }>;
};
const job = wf.jobs['vm-check'];
const steps = job.steps;
const inputs = wf.on.workflow_dispatch.inputs;

/** Code lines: comments and blank lines dropped. */
const code = (rel: string) =>
    read(rel)
        .split('\n')
        .filter((l) => l.trim() !== '' && !/^\s*#/.test(l));

const SCRIPTS = ['deploy/vm-check/remote.sh', 'deploy/vm-check/vm.sh'];

/**
 * The files bucket check's one call: a container of its own, removed when it
 * ends, on the image already there. No other compose verb, and no variable but
 * the bucket's three public settings.
 */
const PROBE_RUN =
    'docker compose --env-file .env --env-file .env.prod -f docker-compose.prod.yml run --rm --no-deps --pull never -T --interactive=false --label com.centurylinklabs.watchtower.enable=false -e S3_BUCKET="$FILES_BUCKET" -e S3_ENDPOINT="$FILES_ENDPOINT" -e S3_REGION="$FILES_REGION" --entrypoint node worker dist/file-store-probe.mjs 2>&1 | probe_lines';

describe('the VM check workflow', () => {
    it('runs only when a person dispatches it', () => {
        expect(Object.keys(wf.on)).toEqual(['workflow_dispatch']);
    });

    it('runs one at a time and cancels nothing: not a run in flight, not one waiting in line', () => {
        // A run waiting for approval holds the group. Without `queue: max`
        // GitHub keeps one run behind it and cancels that one at the next dispatch.
        expect(wf.concurrency).toEqual({ group: 'vm-check', queue: 'max', 'cancel-in-progress': false });
    });

    it('runs in the production environment, whose reviewer approves each run, with a time limit', () => {
        expect(Object.keys(wf.jobs)).toEqual(['vm-check']);
        expect(job.environment).toBe('production');
        expect(job['timeout-minutes']).toBeGreaterThan(0);
    });

    it('holds an OIDC token and read access to the code, and nothing else', () => {
        expect(wf.permissions).toEqual({ contents: 'read', 'id-token': 'write' });
    });

    it('authenticates to GCP by Workload Identity Federation, never with a key', () => {
        const auth = steps.filter((s) => s.uses?.startsWith('google-github-actions/auth@'));
        expect(auth).toHaveLength(1);
        expect(Object.keys(auth[0].with ?? {}).sort()).toEqual(['service_account', 'workload_identity_provider']);
    });

    it('reads no secret', () => {
        expect(steps.filter((s) => JSON.stringify(s).includes('secrets.')).map((s) => s.name)).toEqual([]);
    });

    it('takes one input, and it is a choice, never free text', () => {
        expect(Object.keys(inputs)).toEqual(['check']);
        expect(inputs.check.type).toBe('choice');
        expect((inputs.check.options ?? []).length).toBeGreaterThan(0);
    });

    it('passes the check through the environment, never into a script line', () => {
        // `${{ inputs.x }}` inside `run:` is pasted into the shell before it
        // runs, so an input becomes code. Through `env:` it stays a value.
        expect(steps.filter((s) => (s.run ?? '').includes('${{')).map((s) => s.name)).toEqual([]);
        expect(steps.filter((s) => s.run).map((s) => s.run)).toEqual(['deploy/vm-check/vm.sh "$CHECK"']);
    });
});

describe('the check list is the same in all three places', () => {
    const choices = [...(inputs.check.options ?? [])].sort();

    it('vm.sh accepts exactly the workflow’s choices', () => {
        const accept = code('deploy/vm-check/vm.sh').find((l) => /^\s*[a-z-]+(\s*\|\s*[a-z-]+)*\)\s*;;\s*$/.test(l));
        expect(accept).toBeDefined();
        const listed = (accept ?? '').replace(/\)\s*;;\s*$/, '').split('|').map((s) => s.trim());
        expect(listed.sort()).toEqual(choices);
    });

    it('remote.sh has exactly one branch per choice, and refuses anything else', () => {
        const branches = code('deploy/vm-check/remote.sh')
            .map((l) => /^([a-z][a-z-]*|\*)\)\s*$/.exec(l)?.[1])
            .filter((b): b is string => b !== undefined);
        expect(branches.filter((b) => b !== '*').sort()).toEqual(choices);
        expect(branches[branches.length - 1]).toBe('*');
    });
});

describe('the scripts it runs', () => {
    const remote = code('deploy/vm-check/remote.sh');

    it.each(SCRIPTS)('%s is executable', (rel) => {
        expect(fs.statSync(path.join(REPO_ROOT, rel)).mode & 0o111).not.toBe(0);
    });

    it.each(SCRIPTS)('%s never traces its commands', (rel) => {
        expect(code(rel).filter((l) => /set\s+-[a-z]*x|set\s+-o\s+xtrace/.test(l))).toEqual([]);
    });

    it.each(SCRIPTS)('%s never prints an environment or compose file', (rel) => {
        expect(
            code(rel).filter((l) => /\b(cat|less|more|head|tail|grep)\b[^|]*(\.env\b|\.ya?ml\b|\/opt\/inflect)/.test(l)),
        ).toEqual([]);
    });

    it('remote.sh calls docker only to list, inspect named fields, read logs and exec', () => {
        const calls = remote.flatMap((l) => l.match(/\bdocker\s+[a-z]+/g) ?? []);
        // `images` and `system` (#6178, the images check): `docker images` and
        // `docker system df`, each with a --format naming its fields.
        expect([...new Set(calls.map((c) => c.split(/\s+/)[1]))].sort()).toEqual(['compose', 'exec', 'images', 'inspect', 'logs', 'ps', 'system']);
        // The images check reads `--all` beside the default listing (#6178), each with its fields named.
        expect(
            remote.filter(
                (l) => /\bdocker\s+images\b/.test(l)
                    && !/docker images --all --digests --no-trunc --format '/.test(l)
                    && !/docker images --no-trunc --format '\{\{\.ID\}\}'/.test(l),
            ),
        ).toEqual([]);
        expect(remote.filter((l) => /\bdocker\s+system\b/.test(l) && !/docker system df --format '/.test(l))).toEqual([]);
    });

    it('every docker inspect and docker ps names the fields it prints', () => {
        expect(remote.filter((l) => /\bdocker\s+inspect\b/.test(l) && !/docker inspect -f '\{\{\.[A-Za-z.]+\}\}'/.test(l))).toEqual([]);
        const inspected = remote.flatMap((l) => [...l.matchAll(/docker inspect -f '\{\{(\.[A-Za-z.]+)\}\}'/g)].map((m) => m[1]));
        // `.LogPath` (#6124, the disk check): a path under Docker's root, sized, never read.
        // `.RepoDigests` (the containers check): the registry's name of the pooler's image.
        expect([...new Set(inspected)].sort()).toEqual(['.Image', '.LogPath', '.RepoDigests', '.State.Health.Status', '.State.StartedAt']);
        expect(remote.filter((l) => /\bdocker\s+ps\b/.test(l) && !/--format '|-qf /.test(l))).toEqual([]);
    });

    it('every docker logs read is piped into a filter, never printed', () => {
        const reads = remote.filter((l) => /\bdocker\s+logs\b/.test(l));
        expect(reads.length).toBeGreaterThan(0);
        expect(reads.filter((l) => !/\bdocker logs\b[^|]*2>&1 \| grep -[EF] /.test(l))).toEqual([]);
        expect(reads.filter((l) => !/^\s*[a-z]+="\$\(docker logs /.test(l))).toEqual([]);
    });

    it('docker exec runs only the read-only queries, the bcrypt probe, the timing checks’ curl, two printenv reads and the pooler’s version', () => {
        const execs = remote.filter((l) => /\bdocker\s+exec\b/.test(l));
        const psql = execs.filter((l) => l.includes('need postgres'));
        // access-review-dates, automation-rules, migrate-role and
        // posture-provider-names.
        // +audit-job-writes (#2851): the AuditLog JOB-rows-per-week read.
        // +audit-web-writes (#6923): people's requests and those with an automatic row, by size.
        // +knowledge-index: the evidence PDFs in the knowledge index.
        // +backup-sizes and +continuous-backup: sizes, and the slot's state.
        // +evidence-gap-prevalence: one row of counts over the evidence dates.
        // +evidence-chain-prevalence: counts per gap code and per read.
        // +nis-pairing-effect: who holds NIS2, and the figures today beside after.
        // +workspace-purge: what deleted workspaces still hold.
        // +firm-leavers (Infleqt Audit 5H): one row of counts over memberships.
        // +pm-without-subscription: one row of counts over the module's grants.
        // +app-domain: one row of counts of what is tied to the old address.
        expect(psql).toHaveLength(16);
        expect(psql.filter((l) => !/PGOPTIONS='-c default_transaction_read_only=on( -c statement_timeout=60s)?'/.test(l))).toEqual([]);
        // The one query heavy enough to need a limit of its own: cancelling the job does not stop it.
        expect(psql.filter((l) => l.includes('statement_timeout'))).toHaveLength(1);
        // bcrypt's probe, and posture-provider-names' digest step — the second
        // reads the query's rows on stdin and runs no query of its own.
        // +audit-domain (Infleqt Audit 5a): `node -e` reducing nine named
        // settings to shapes; it reads no other variable and runs no query.
        expect(execs.filter((l) => l.includes('need app'))).toHaveLength(3);
        // The two timing checks share these: the timed request and the token count.
        const tei = execs.filter((l) => /docker exec -i "\$(1|id)" curl /.test(l));
        expect(tei).toHaveLength(2);
        // migrate-role: one named variable each, into a variable, never stdout.
        const printenv = execs.filter((l) => l.includes(' printenv '));
        expect(printenv.map((l) => l.trim())).toEqual([
            'url="$(docker exec "$app" printenv DIRECT_DATABASE_URL)" && rc=0 || rc=$?',
            'url="$(docker exec "$app" printenv DATABASE_URL)" && rc=0 || rc=$?',
        ]);
        // containers: the pooler's own version line.
        const version = execs.filter((l) => / pgbouncer --version \| head -n 1\b/.test(l));
        expect(version).toHaveLength(1);
        // DERIVED rather than a literal, because two checks landed together and
        // each moved this total: the app execs are now two (bcrypt's probe and
        // posture-provider-names' digest step) where the literal said one.
        const app = execs.filter((l) => l.includes('need app'));
        expect(execs).toHaveLength(psql.length + app.length + tei.length + printenv.length + version.length);
    });

    describe('tei-embed-timing and tei-rerank-timing', () => {
        const fn = (name: string) => {
            const lines = read('deploy/vm-check/remote.sh').split('\n');
            const start = lines.findIndex((l) => l.startsWith(`${name}() {`));
            expect(start).toBeGreaterThan(-1);
            const end = lines.findIndex((l, i) => i > start && l === '}');
            return lines.slice(start, end + 1).join('\n');
        };
        const teiExecs = remote.filter((l) => /docker exec -i "\$(1|id)" curl /.test(l));

        it('every request is a curl to the container’s own loopback port, cut at 60 s, its body from stdin', () => {
            expect(remote).toContain('TEI_URL="http://127.0.0.1:8080"');
            expect(remote).toContain('TEI_TIMEOUT_S=60');
            expect(teiExecs.filter((l) => !l.includes('--max-time "$TEI_TIMEOUT_S"'))).toEqual([]);
            expect(teiExecs.filter((l) => !l.includes('--data-binary @- "$TEI_URL/'))).toEqual([]);
            expect(teiExecs.filter((l) => !/^\s*(tei_body [^|]*\| docker exec|[a-z]+="\$\(tei_body [^|]*\| docker exec)/.test(l))).toEqual([]);
        });

        it('no answer reaches stdout: the timed request discards it, the token count only counts it', () => {
            const timed = teiExecs.filter((l) => l.includes('"$TEI_URL/$2"'));
            expect(timed).toHaveLength(1);
            expect(timed[0]).toContain("curl -sS -o /dev/null -w '%{http_code} %{time_total}\\n'");
            const counted = teiExecs.filter((l) => l.includes('/tokenize'));
            expect(counted).toHaveLength(1);
            expect(counted[0]).toMatch(/^\s*tei_body "\$2" 1 "\$\{3:-0\}" \| docker exec .*\| grep -o '"id":' \| wc -l \|\| true$/);
            // The route is always one of the two the seam itself calls.
            const routes = remote.flatMap((l) => [...l.matchAll(/\btei_time "\$id" (\S+)/g)].map((m) => m[1]));
            expect([...new Set(routes)].sort()).toEqual(['rerank', 'v1/embeddings']);
        });

        it('sends only text generated from a fixed word list, never anything read from the stack', () => {
            const body = fn('tei_body');
            // awk with no input file: everything it prints is built in BEGIN.
            expect(body).toMatch(/awk -v kind="\$1" -v n="\$\{2:-0\}" -v chars="\$\{3:-0\}" -v words="\$TEI_PASSAGE_WORDS" -v model="\$TEI_MODEL" '/);
            expect(body).not.toMatch(/\$\(|getline|ENVIRON|docker|psql|\bcat\b|\bhead\b/);
        });

        it('the load is bounded and serial: fixed counts, a time budget, and no background job', () => {
            expect(remote).toContain('TEI_QUERY_CALLS=20');
            expect(remote).toContain('TEI_BATCH_SIZES="8 16 32 64"');
            expect(remote).toContain('TEI_BATCH_REPS=3');
            expect(remote).toContain('TEI_BUDGET_S=480');
            expect(remote).toContain('RERANK_RUNS=10');
            expect(remote).toContain('RERANK_TABLE_RUNS=3');
            const timing = fn('tei_timing');
            const reranking = fn('rerank_timing');
            expect(`${timing}\n${reranking}`.split('\n').filter((l) => /&\s*$|\bxargs\b|\bparallel\b|\bwait\b/.test(l))).toEqual([]);
            expect((timing.match(/-ge "\$TEI_BUDGET_S"/g) ?? []).length).toBe(2);
            expect((reranking.match(/-ge "\$TEI_BUDGET_S"/g) ?? []).length).toBe(1);
            // The worst case — every request cut at the timeout just inside the
            // budget — still ends well inside the job's time limit.
            expect((480 + 60 + 2 * 60 + 60) / 60).toBeLessThan(job['timeout-minutes'] ?? 0);
        });

        it('never starts, stops, restarts or recreates a container', () => {
            // The one exception is the files bucket's own container, held below.
            expect(remote.filter((l) => /\bdocker\s+(run|start|stop|restart|kill|rm|create|compose|update|network|cp)\b/.test(l) && l.trim() !== PROBE_RUN)).toEqual([]);
        });
    });

    // Every heredoc fed to psql: one per query check, each its own string.
    const sqlHeredocs = (rel: string): string[] =>
        read(rel)
            .split("<<'SQL'")
            .slice(1)
            .map((q) => q.split(/^SQL$/m)[0]);
    const queries = sqlHeredocs('deploy/vm-check/remote.sh');

    it('every query reads and never writes', () => {
        // Four heredocs, one per check that queries: access-review-dates,
        // automation-rules (one heredoc carrying three statements), migrate-role
        // and posture-provider-names. #5741 and #5742 each added one and each
        // moved this literal from 2 to 3, so merging them had to move it again —
        // which is exactly the kind of count two green branches get wrong.
        // +audit-job-writes (#2851). +audit-web-writes (#6923). +knowledge-index (one heredoc, two statements).
        // +backup-sizes, +continuous-backup, +evidence-gap-prevalence.
        // +evidence-chain-prevalence (one heredoc, three statements, behind a look for one table).
        // +nis-pairing-effect (one heredoc, two statements).
        // +workspace-purge (one heredoc, two statements).
        // +firm-leavers.
        // +pm-without-subscription.
        // +app-domain.
        expect(queries).toHaveLength(16);
        expect(queries.filter((q) => !/^\s*SELECT\b/.test(q))).toEqual([]);
        // psql's own `\set` is no SQL; what it holds is read with the rest.
        const sql = queries.map((q) => q.replace(/^\\set /gm, ''));
        expect(sql.filter((q) => /\b(INSERT|UPDATE|DELETE|ALTER|DROP|CREATE|TRUNCATE|GRANT|COPY|SET)\b/i.test(q))).toEqual([]);
    });

    it('the automation-rules query prints counts, never a rule name, a tenant id or free text', () => {
        // The log is public. A rule's name and its tenant's id are the
        // tenant's; `triggerEvent` is a free String column, so it is printed
        // only when it is an event-name literal and counted as (other) else.
        const automation = queries.filter((q) => q.includes('"AutomationRule"'));
        expect(automation).toHaveLength(1);
        const selected = [...automation[0].matchAll(/SELECT([\s\S]*?)\bFROM\b/g)].map((m) => m[1]);
        expect(selected).toHaveLength(3);
        expect(
            selected.filter((cols) => /"(name|description|id|tenantId|actionConfigJson|triggerFilterJson|createdByUserId)"(?!\))/.test(cols)),
        ).toEqual([]);
        expect(
            automation.filter((q) => q.includes(`CASE WHEN "triggerEvent" ~ '^[A-Z][A-Z0-9_]{0,63}$' THEN "triggerEvent" ELSE '(other)' END`)),
        ).toHaveLength(1);
        expect(automation.filter((q) => q.includes('count(DISTINCT "tenantId")'))).toHaveLength(1);
    });

    it('the knowledge-index query prints counts per size band, never a file, a tenant or an exact size', () => {
        // The log is public. What each statement returns is its outer select
        // list, up to the first FROM at the start of a line; the inner reads
        // that feed it are indented.
        const index = queries.filter((q) => q.includes('"KnowledgeChunk"'));
        expect(index).toHaveLength(1);
        const statements = index[0].split(/;\s*$/m).map((q) => q.trim()).filter((q) => q !== '');
        const columns = statements.map((q) => q.split(/^FROM\b/m)[0].split(/,\n/).map((c) => c.trim().split(/\s+/).pop()));
        expect(columns).toEqual([
            ['size_band', 'should_be_indexed', 'indexed', 'indexed_with_pages', 'not_indexed'],
            ['source', 'passages', 'passages_with_a_vector'],
        ]);
        expect(statements.map((q) => q.split(/^FROM\b/m)[0]).filter((c) => /"(originalName|pathKey|sizeBytes|text|sectionPath|title)"/.test(c))).toEqual([]);
        expect(statements.filter((q) => !/ GROUP BY (size_band|1) ORDER BY (size_band|1)$/.test(q))).toEqual([]);
    });

    it('the evidence-gap-prevalence query returns one row of counts, and names nothing', () => {
        const gaps = queries.filter((q) => q.includes('controls_losing_it'));
        expect(gaps).toHaveLength(1);
        const statements = gaps[0].split(/;\s*$/m).map((q) => q.trim()).filter(Boolean);
        expect(statements).toHaveLength(1);
        const outer = statements[0].split(/^FROM\b/m)[0].replace(/^SELECT /, '').split(/,\n {2}/);
        expect(outer.map((c) => c.trim().split(/\s+/).pop())).toEqual([
            'tenants_assessed',
            'tenants_with_a_loss',
            'tenants_with_a_review_due',
            'controls_with_evidence',
            'controls_losing_it',
            'controls_due_for_review',
            'tenants_with_the_panel_on',
        ]);
        // Every column is a count, and nothing groups the outer row by tenant.
        expect(outer.filter((c) => !/^\(?(SELECT )?count\(/.test(c.trim()))).toEqual([]);
        expect(statements[0].trim().endsWith(') supported')).toBe(true);
        expect(statements[0]).not.toMatch(/"(name|title|code|slug|key)"/);
    });

    it('the evidence-chain-prevalence query returns fixed names and counts, never a record', () => {
        const chain = queries.filter((q) => q.includes('ACCEPTED_NOT_OFFERED'));
        expect(chain).toHaveLength(1);
        const [look, body] = chain[0].split(/^\\endif$/m);
        // The look before them prints nothing (\gset), and names no table's rows.
        expect(look.match(/\bSELECT\b[^\n]*/)![0]).toBe(`SELECT to_regclass('public."CrmInvoiceErpNotice"') IS NOT NULL AS has_erp_notices \\gset`);
        const statements = body.split(/;\s*$/m).map((q) => q.trim()).filter(Boolean);
        const outer = statements.map((q) => q.split(/^FROM\b/m)[0].replace(/^SELECT /, '').split(/,\n {2}|, (?=limits\.)/).map((c) => c.trim()));
        expect(outer.map((cols) => cols.map((c) => c.split(/\s+/).pop()))).toEqual([
            ['codes.gap', 'workspaces_judged', 'judged', 'workspaces_with_it', 'would_be_listed'],
            ['limits.answer', 'limits.read', 'rows_it_takes', 'workspaces_looked_at', 'workspaces_with_rows', 'past_half', 'cut'],
            ['erp_invoices_only_in_the_audit_log', 'entries_held_for_erp_figures_with_no_notice', 'workspaces_with_either'],
        ]);
        // Every column is a literal of the statement's own lists, or a count.
        expect(outer.flat().filter((c) => !/^(CASE WHEN )?count\(/.test(c))).toEqual(['codes.gap', 'limits.answer', 'limits.read', 'limits.most AS rows_it_takes']);
        // The third is one row over every workspace.
        expect(statements[2]).not.toContain('GROUP BY');
        expect(statements.slice(0, 2).map((q) => q.slice(q.lastIndexOf('GROUP BY')))).toEqual([
            'GROUP BY codes.place, codes.gap ORDER BY codes.place',
            'GROUP BY limits.place, limits.answer, limits.read, limits.most ORDER BY limits.place',
        ]);
        // Nothing that names a customer, a quote or an invoice is read at all.
        expect(chain[0]).not.toMatch(/"(name|title|slug|accountName|quoteNumber|externalReference|externalIssuer|buyerJson)"/);
    });

    describe('nis-pairing-effect', () => {
        const paired = queries.filter((q) => q.includes('holding_nis2'));
        const statements = (paired[0] ?? '').split(/;\s*$/m).map((q) => q.trim()).filter(Boolean);

        it('returns fixed labels and counts, and names no workspace, control or requirement', () => {
            expect(paired).toHaveLength(1);
            const outer = statements.map((q) => q.split(/^FROM\b/m)[0].replace(/^SELECT /, '').split(/,\n {2}|, (?=pairings\.|count\(w)/).map((c) => c.trim()));
            expect(outer.map((cols) => cols.map((c) => c.split(/\s+/).pop()))).toEqual([
                ['live_workspaces', 'holding_nis2', 'catalogue_row_only', 'library_row_only', 'both_rows', 'mappings_into_nis2', 'mappings_out_of_nis2'],
                ['views.figures_for', 'pairings.articles_counted', 'workspaces_counted', 'of_them_with_any_control', 'of_them_with_any_framework',
                    'requirements_added_up', 'own_control_now', 'own_control_then', 'reached_now', 'reached_then', 'partly_covered_now', 'partly_covered_then',
                    'workspaces_0_changes', 'workspaces_1_2_changes', 'workspaces_3_5_changes', 'workspaces_6_or_more_changes', 'most_changes_in_one_workspace',
                    'workspaces_with_more_lines_only', 'workspaces_past_a_read_limit', 'workspaces_past_the_list_limit'],
            ]);
            // Every other column is a count, and NOT ASSESSED where there is nobody to count.
            const counted = /^(count\(|\(SELECT count\(\*\)|CASE WHEN count\(w\.tenant\) = 0 THEN 'NOT ASSESSED' ELSE sum\([^)]*\)::text END AS |CASE WHEN COALESCE\(bool_and\(w\.in_force\), false\) THEN (sum|count|max)\([^)]*\)[^\n]*::text ELSE 'NOT ASSESSED' END AS )/;
            expect(outer.flat().filter((c) => !counted.test(c))).toEqual(['views.figures_for', 'pairings.articles_counted']);
            expect(statements[1].slice(statements[1].lastIndexOf('GROUP BY'))).toBe(
                'GROUP BY views.place, views.figures_for, pairings.s, pairings.articles_counted ORDER BY views.place, pairings.s',
            );
            expect(paired[0]).not.toMatch(/"(name|title|slug|description|rationale)"/);
        });

        it('is stopped by the server after a minute, says so, and fails', () => {
            const branch = read('deploy/vm-check/remote.sh').split(/^nis-pairing-effect\)$/m)[1].split(/^ {4};;$/m)[0];
            const run = (psql: string) => spawnSync('bash', ['-c', `set -euo pipefail; need() { echo id; }; docker() { ${psql}; }\n${branch}`], { encoding: 'utf8' });
            const stopped = run("echo 'ERROR:  canceling statement due to statement timeout'; return 3");
            expect(stopped.status).toBe(3);
            expect(stopped.stdout).toMatch(/^STOPPED: a query ran for 60 seconds/m);
            expect(stopped.stdout).not.toContain('How to read it');
            const fine = run('echo figures');
            expect([fine.status, fine.stdout.includes('STOPPED'), fine.stdout.includes('How to read it')]).toEqual([0, false, true]);
        });

        it('pairs exactly the codes the product\u2019s own table pairs', () => {
            const inSql = [...paired[0].matchAll(/\('(Art\.[^']+)', '([^']+)', (true|false)\)/g)].map(([, article, code, part]) => [article, { code, part: part === 'true' }]);
            expect(inSql).toHaveLength(15);
            expect(Object.fromEntries(inSql)).toEqual(
                Object.fromEntries(alignedCatalogueCodes(NIS2_FAMILY_URN).map((article) => [article, alignedLibraryRow(NIS2_FAMILY_URN, article)])),
            );
        });

        it('places a framework row in its family, and stops at the limits, as the product does', () => {
            const families = [...paired[0].matchAll(/WHEN '([A-Z0-9]+)' THEN '(urn:[^']+)'/g)].map(([, key, urn]) => [key, urn]);
            expect(Object.fromEntries(families)).toEqual(LEGACY_KEY_FAMILY_URNS);
            expect(new Set(paired[0].match(/urn:inflect:library:nis2[^']*/g))).toEqual(new Set([NIS2_FAMILY_URN]));
            expect(paired[0]).toContain(
                `${MAPPING_EDGE_CAP} < count(DISTINCT edge.id) OR ${INHERITED_REQUIREMENT_CAP} < count(DISTINCT stands.id) AS cut`,
            );
            expect(paired[0]).toContain(`${INHERITED_REACH_CANDIDATE_CAP} < count(*) AS cut`);
        });
    });

    it('the firm-leavers query returns one row of counts, and names no firm, client, person or key', () => {
        const leavers = queries.filter((q) => q.includes('still_there_after_leaving'));
        expect(leavers).toHaveLength(1);
        const statements = leavers[0].split(/;\s*$/m).map((q) => q.trim()).filter(Boolean);
        expect(statements).toHaveLength(1);
        const outer = statements[0].split(/^FROM\b/m)[0].replace(/^SELECT /, '').split(/,\n {2}/);
        expect(outer.map((c) => c.trim().split(/\s+/).pop())).toEqual([
            'audit_firms',
            'clients_with_people',
            'memberships',
            'still_there_after_leaving',
            'others_outside_the_firm',
            'staff_outside_the_team_panel',
            'keys_of_people_who_left',
            'pack_links_of_people_who_left',
            'scim_tokens',
        ]);
        expect(outer.filter((c) => !/^\(?(SELECT )?count\(/.test(c.trim()))).toEqual([]);
        expect(statements[0]).toMatch(/\n\) m$/);
        expect(statements[0]).not.toMatch(/"(name|slug|email|keyPrefix|keyHash|tokenHash|label|detailsJson)"/);
    });

    it('the pm-without-subscription query returns one row of counts, and names no organization', () => {
        const left = queries.filter((q) => q.includes('without_a_subscription'));
        expect(left).toHaveLength(1);
        const statements = left[0].split(/;\s*$/m).map((q) => q.trim()).filter(Boolean);
        expect(statements).toHaveLength(1);
        const outer = statements[0].split(/^FROM\b/m)[0].replace(/^SELECT /, '').split(/,\n {2}/);
        expect(outer.map((c) => c.trim().split(/\s+/).pop())).toEqual([
            'organizations_with_a_live_grant',
            'without_a_subscription',
            'of_those_with_a_workspace',
        ]);
        expect(outer.filter((c) => !/^count\(\*\)/.test(c.trim()))).toEqual([]);
        // The row under those counts holds two yes-or-no answers, and nothing groups it.
        expect(statements[0].match(/\bAS (subscribed|in_use)\b/g)).toHaveLength(2);
        expect(statements[0]).not.toMatch(/GROUP BY|"(name|slug|seats)"/);
    });

    it('the app-domain query returns one row of counts, and names no person, workspace or address', () => {
        const tied = queries.filter((q) => q.includes('people_with_only_an_old_passkey'));
        expect(tied).toHaveLength(1);
        const statements = tied[0].split(/;\s*$/m).map((q) => q.trim()).filter(Boolean);
        expect(statements).toHaveLength(1);
        const outer = statements[0].split(/^FROM\b/m)[0].replace(/^SELECT /, '').split(/,\n {2}/);
        expect(outer.map((c) => c.trim().split(/\s+/).pop())).toEqual([
            'passkeys_on_the_old_host',
            'passkeys_on_the_new_host',
            'people_with_only_an_old_passkey',
            'saml_sign_ins',
            'oidc_sign_ins',
            'scim_tokens',
            'sharepoint_subscriptions',
            'peer_agents',
            'emails_waiting',
        ]);
        expect(outer.filter((c) => !/^\(?(SELECT )?count\(/.test(c.trim()))).toEqual([]);
        expect(statements[0]).toMatch(/\n\) held$/);
        expect(statements[0]).not.toMatch(/"(name|slug|email|configJson|emailDomains|label|tokenHash|cardUrl|toEmail|bodyText|publicKey)"/);
    });

    it('the audit-web-writes query returns a size for each period, never how much people did', () => {
        const rows = queries.filter((q) => q.includes('of_them_with_an_automatic_row'));
        expect(rows).toHaveLength(1);
        const statements = rows[0].split(/;\s*$/m).map((q) => q.trim()).filter(Boolean);
        expect(statements).toHaveLength(1);
        const outer = statements[0].split(/^FROM\b/m)[0].replace(/^SELECT /, '').split(/,\n {2}/);
        expect(outer.map((c) => c.trim().split(/\s+/).pop())).toEqual(['period', 'requests_of_people', 'of_them_with_an_automatic_row', 'automatic_rows_naming_nobody']);
        const size = /^CASE WHEN (\w+) = 0 THEN 'none' WHEN \1 < 10 THEN 'under 10' WHEN \1 < 100 THEN 'under 100' ELSE '100 or more' END AS \w+$/;
        expect(outer.slice(1).filter((c) => !size.test(c.trim()))).toEqual([]);
        // What it reads of a row, beside the two JSON keys that tell the kinds apart. The ids only group the rows of one request.
        expect([...new Set(statements[0].match(/"\w+"/g))].sort()).toEqual(['"AuditLog"', '"action"', '"actorType"', '"createdAt"', '"detailsJson"', '"id"', '"metadataJson"', '"requestId"', '"tenantId"', '"userId"']);
    });

    it('remote.sh writes no file on the VM', () => {
        // Redirects to stderr and /dev/null only; the report goes to stdout.
        const writes = remote.flatMap((l) =>
            (l.match(/\d?>>?\s*\S+/g) ?? []).filter((r) => !/>&[12];?\)?"?$|>\s*\/dev\/null;?$/.test(r)),
        );
        expect(writes).toEqual([]);
    });

    it('vm.sh touches nothing on the VM but its own stage directory', () => {
        const calls = code('deploy/vm-check/vm.sh').filter((l) => /^\s*ssh_vm\s/.test(l));
        expect(calls.length).toBeGreaterThan(0);
        expect(calls.filter((l) => !l.includes('vm-check-stage'))).toEqual([]);
    });
});

/**
 * file-store: the one check that starts a container and writes anywhere. What it
 * writes is the program's (`tests/unit/file-store-probe.test.ts`); held here is
 * that this is all that runs, and what of its output reaches the public log.
 */
describe('file-store', () => {
    const FILE = path.join(REPO_ROOT, 'deploy/vm-check/remote.sh');
    /** The check, on a fake VM whose `docker` prints what the test says. */
    function check(said: string, exit = 0) {
        const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vm-check-files-'));
        try {
            fs.writeFileSync(path.join(root, 'said'), said);
            fs.writeFileSync(path.join(root, 'docker'), `#!/usr/bin/env bash\ncat "${root}/said"\necho "KEY=GOOG1SECRET in a compose warning" >&2\nexit ${exit}\n`, { mode: 0o755 });
            const script = fs.readFileSync(FILE, 'utf8').replace(/^ {4}cd \/opt\/inflect$/m, `    cd "${root}"`);
            // As a file, as on the VM: the script is longer than one argument may be.
            fs.writeFileSync(path.join(root, 'remote.sh'), script);
            const r = spawnSync('bash', [path.join(root, 'remote.sh'), 'file-store'], { env: { NODE_ENV: 'test', PATH: `${root}:/usr/bin:/bin` }, encoding: 'utf8' });
            return { status: r.status, out: r.stdout + r.stderr };
        } finally {
            fs.rmSync(root, { recursive: true, force: true });
        }
    }

    it('runs exactly one container, and no other compose command', () => {
        const compose = code('deploy/vm-check/remote.sh').filter((l) => /\bdocker\s+compose\b/.test(l)).map((l) => l.trim());
        expect(compose).toEqual([PROBE_RUN]);
    });

    it('the build ships the program it runs', () => {
        expect(codeOf(read('scripts/build-worker.mjs'))).toMatch(/entryPoints: \['scripts\/file-store-probe-main\.ts'\],\s*outfile: 'dist\/file-store-probe\.mjs'/);
    });

    it('prints the program’s own lines, and withholds every other', () => {
        const r = check('[file-store-probe] PASS write\n{"level":30,"msg":"s3://x"}\n[file-store-probe] RESULT: the bucket works (16 of 16 steps)\n');
        expect(r.status).toBe(0);
        expect(r.out.split('\n').filter(Boolean)).toEqual(['## The files bucket', 'PASS write', 'RESULT: the bucket works (16 of 16 steps)', '[2 line(s) withheld: this log is public]']);
    });

    it('fails when a step failed, and passes when the bucket is not configured yet', () => {
        expect(check('[file-store-probe] FAIL list: AccessDenied (403)\n[file-store-probe] RESULT: 1 of 16 steps FAILED\n', 1).status).toBe(1);
        expect(check('[file-store-probe] NOT CONFIGURED: S3_ACCESS_KEY_ID not set.\n').status).toBe(0);
    });

    it('an image without the program is a failure that says so, never a silence', () => {
        const r = check('Error: Cannot find module /app/dist/file-store-probe.mjs\n', 1);
        expect(r.status).not.toBe(0);
        expect(r.out).toContain('the app image is older than it');
        expect(r.out).not.toContain('Cannot find module');
    });
});

/**
 * disk (#6124): the log is public, so the check prints sizes and counts and
 * never a name found on the VM's disk. Every directory read is reduced before it
 * reaches stdout: `du` to its first column, `find` to a line count, `df` to the
 * columns it names. A bare `ls`, `find` or `du` would print paths.
 */
describe('disk', () => {
    const branch = (() => {
        const lines = code('deploy/vm-check/remote.sh');
        const start = lines.findIndex((l) => /^disk\)\s*$/.test(l));
        const end = lines.findIndex((l, i) => i > start && /^\s*;;\s*$/.test(l));
        return start >= 0 && end > start ? lines.slice(start, end) : [];
    })();

    it('exists', () => {
        expect(branch.length).toBeGreaterThan(10);
    });

    it('lists no directory and prints no path it found', () => {
        expect(branch.filter((l) => /\b(ls|tree|stat)\b/.test(l))).toEqual([]);
        expect(branch.filter((l) => /\bfind\b/.test(l) && !/\| wc -l/.test(l))).toEqual([]);
        expect(branch.filter((l) => /\bdu\b/.test(l) && !/\| awk '\{ print \$1 \}'/.test(l))).toEqual([]);
        expect(branch.filter((l) => /\bdf\b/.test(l) && !/--output=/.test(l))).toEqual([]);
        // The metadata service names projects and accounts too: only a disk's type, one word, may be kept of its answer.
        expect(branch.filter((l) => /\bcurl\b/.test(l) && !/instance\/disks\/.*\| grep -oE '"type": \?"\[A-Z0-9_-\]\{1,40\}"'/.test(l))).toEqual([]);
    });
});

/**
 * containers RUN, against a fake `docker`: beside the table, the digest and the
 * version of the connection pooler the VM runs. Its Compose line names a moving
 * tag, so these two are what a pin has to be written from. They come from the
 * image and the program themselves, and nothing else either could say is printed.
 */
describe('containers, run against a fake docker', () => {
    const DIGEST = `sha256:${'d'.repeat(64)}`;
    const FAKE_DOCKER = `#!/usr/bin/env bash
printf '%s\\n' "$*" >> "$FAKE_ROOT/calls"
case "$*" in
"ps --format"*) echo '| inflect-pgbouncer-1 | edoburu/pgbouncer:latest | Up 3 days |' ;;
"ps -qf label=com.docker.compose.service="*) printf 'id-%s\\n' "\${3##*=}" ;;
"inspect -f {{.State.StartedAt}} "*) echo 2026-12-20T06:00:00Z ;;
"inspect -f {{.Image}} "*) printf 'image-of-%s\\n' "$4" ;;
"inspect -f {{.RepoDigests}} image-of-id-pgbouncer") echo "$FAKE_DIGESTS" ;;
"exec id-pgbouncer pgbouncer --version") printf 'PgBouncer 1.24.1\\nlibevent 2.1.12-stable\\n' ;;
*) echo "fake docker: $*" >&2; exit 2 ;;
esac
`;

    function run(digests: string) {
        const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vm-check-containers-'));
        const bin = path.join(root, 'bin');
        fs.mkdirSync(bin);
        fs.writeFileSync(path.join(bin, 'docker'), FAKE_DOCKER, { mode: 0o755 });
        const p = spawnSync('bash', [path.join(REPO_ROOT, 'deploy/vm-check/remote.sh'), 'containers'], {
            env: { NODE_ENV: 'test', PATH: `${bin}:/usr/bin:/bin`, FAKE_ROOT: root, FAKE_DIGESTS: digests },
            encoding: 'utf8',
        });
        fs.rmSync(root, { recursive: true, force: true });
        return { status: p.status, stderr: p.stderr, pooler: p.stdout.split('\n').slice(p.stdout.split('\n').indexOf('## Connection pooler')) };
    }

    it('prints the pooler’s digest and the first line of its version, and nothing else about it', () => {
        const ok = run(`[registry.example/mirror@sha256:${'e'.repeat(64)} edoburu/pgbouncer@${DIGEST}]`);
        expect(ok.stderr).toBe('');
        expect(ok.status).toBe(0);
        expect(ok.pooler).toEqual([
            '## Connection pooler',
            '',
            `Image digest: ${DIGEST}`,
            'Version: PgBouncer 1.24.1',
            '',
        ]);
    });

    it('says so when the image carries no registry digest, instead of failing or printing another name', () => {
        const none = run('[]');
        expect(none.status).toBe(0);
        expect(none.pooler).toContain('Image digest: none recorded');
    });
});

/**
 * images RUN (#6178), against a fake `docker`: every image with its size and
 * the containers that use it, running or stopped, and "none" for one nobody
 * uses. A label or environment value the fake would return is never asked for.
 */
describe('images, run against a fake docker', () => {
    const FAKE_DOCKER = `#!/usr/bin/env bash
printf '%s\\n' "$*" >> "$FAKE_ROOT/calls"
case "$1 $2" in
"system df") case "$*" in
    *"{{.Type}} {{.TotalCount}}") printf 'Images 5\\nContainers 3\\n' ;;
    *) echo '| Images | 3 | 2 | 4.4GB | 900MB (20%) |' ;;
    esac ;;
"ps -a") printf 'c1 inflect-app-1 running\\nc2 inflect-worker-1 running\\nc3 inflect-old-1 exited\\n' ;;
"inspect -f") case "\${*: -1}" in c1|c2) echo sha256:${'a'.repeat(64)} ;; c3) echo sha256:${'c'.repeat(64)} ;; esac ;;
"images --all") printf '%s\\n' \\
    'sha256:${'a'.repeat(64)} ghcr.io/rodnapamet/inflect-compliance latest sha256:${'d'.repeat(64)} 2.4GB 3 hours ago' \\
    'sha256:${'b'.repeat(64)} ghcr.io/rodnapamet/scanent <none> sha256:${'e'.repeat(64)} 900MB 2 weeks ago' \\
    'sha256:${'c'.repeat(64)} orangehrm/orangehrm 5.7 <none> 1.1GB 5 months ago' \\
    'sha256:${'f'.repeat(64)} <none> <none> <none> 14.5GB 3 days ago' ;;
"images --no-trunc") printf 'sha256:${'a'.repeat(64)}\\nsha256:${'b'.repeat(64)}\\nsha256:${'c'.repeat(64)}\\n' ;;
*) echo "fake docker: $*" >&2; exit 2 ;;
esac
`;

    function run() {
        const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vm-check-images-'));
        const bin = path.join(root, 'bin');
        fs.mkdirSync(bin);
        fs.writeFileSync(path.join(bin, 'docker'), FAKE_DOCKER, { mode: 0o755 });
        const p = spawnSync('bash', [path.join(REPO_ROOT, 'deploy/vm-check/remote.sh'), 'images'], {
            env: { NODE_ENV: 'test', PATH: `${bin}:/usr/bin:/bin`, FAKE_ROOT: root },
            encoding: 'utf8',
        });
        const calls = fs.existsSync(path.join(root, 'calls')) ? fs.readFileSync(path.join(root, 'calls'), 'utf8') : '';
        fs.rmSync(root, { recursive: true, force: true });
        return { status: p.status, stdout: p.stdout, stderr: p.stderr, calls };
    }

    const ok = run();
    const rows = ok.stdout.split('\n').filter((l) => /^\| [a-z]/.test(l) && !l.startsWith('| Repository') && !l.startsWith('| Type'));

    it('prints each image once with its size and who uses it, and "none" for an image nobody uses', () => {
        expect(ok.status).toBe(0);
        expect(rows).toEqual([
            '| ghcr.io/rodnapamet/inflect-compliance | latest | dddddddddddd | aaaaaaaaaaaa | 2.4GB | 3 hours ago | inflect-app-1 (running), inflect-worker-1 (running) | - |',
            '| ghcr.io/rodnapamet/scanent | - | eeeeeeeeeeee | bbbbbbbbbbbb | 900MB | 2 weeks ago | **none** | - |',
            '| orangehrm/orangehrm | 5.7 | - | cccccccccccc | 1.1GB | 5 months ago | inflect-old-1 (exited) | - |',
        ]);
        expect(ok.stdout.split('\n')).toContain('| Images | 3 | 2 | 4.4GB | 900MB (20%) |');
    });

    it('lists the images the default listing hides, and says how many neither listing names (#6178)', () => {
        const hidden = ok.stdout.split('\n').filter((l) => l.startsWith('| - | - |'));
        expect(hidden).toEqual(['| - | - | - | ffffffffffff | 14.5GB | 3 days ago | **none** | **yes** |']);
        const lines = ok.stdout.split('\n');
        expect(lines).toContain('Images: 3 in the default listing, 4 with `--all`, 5 in the disk summary.');
        expect(lines).toContain('**1 image(s) are in neither listing**, so this check cannot name them.');
    });

    it('asks docker only for the image list, the disk summary, containers and their image ids', () => {
        const calls = ok.calls.trim().split('\n');
        expect(calls.filter((c) => !/^(system df --format |ps -a --format |inspect -f \{\{\.Image\}\} c\d$|images --all --digests --no-trunc --format |images --no-trunc --format \{\{\.ID\}\}$)/.test(c))).toEqual([]);
    });
});

/**
 * tei-embed-timing RUN, against a fake `docker` and a fake cgroup directory.
 * The fake answers each timed request with curl's `-w` line, as the image's
 * curl would, and puts a sentinel in every body it would return, so a body that
 * reached stdout would show. It also records every request body, which must be
 * the script's own synthetic text.
 */
describe('tei-embed-timing, run against a fake docker', () => {
    const SENTINEL = 'SENTINEL_FROM_THE_SERVICE';
    const FAKE_DOCKER = `#!/usr/bin/env bash
echo "$*" >> "$FAKE_ROOT/calls"
case "$1" in
ps) echo "$FAKE_ID" ;;
inspect) case "$3" in *Health*) echo "\${FAKE_HEALTH:-healthy}" ;; *) echo 2026-11-15T10:00:00.123456Z ;; esac ;;
exec)
    body="$(cat)"; printf '%s\\n' "$body" >> "$FAKE_ROOT/bodies"
    url="\${*: -1}"
    if [[ "$url" == */tokenize ]]; then
        printf '[['; for i in $(seq 1 600); do printf '{"id":%d,"text":"${SENTINEL}"},' "$i"; done; printf ']]'; exit 0
    fi
    [[ " $* " == *" -o /dev/null "* ]] || printf '{"data":[{"embedding":[0.1]}],"note":"${SENTINEL}"}'
    n="$(grep -o 'synthetic passage' <<< "$body" | wc -l)"
    if [ "$n" = 64 ]; then
        echo 1900000000 > "$FAKE_CG/memory.peak"
        printf 'usage_usec 90000000\\nnr_periods 900\\nnr_throttled 300\\nthrottled_usec 4000000\\n' > "$FAKE_CG/cpu.stat"
    fi
    if [ "$n" = "\${FAKE_TIMEOUT_AT:-none}" ]; then printf '000 60.001\\n'; exit 28; fi
    if [ "$n" = 0 ]; then
        q="$(( $(cat "$FAKE_ROOT/queries" 2>/dev/null || echo 0) + 1 ))"; echo "$q" > "$FAKE_ROOT/queries"
        # The warm-up is the first query, so counted call k is query k + 1.
        if [ "$q" -gt "\${FAKE_QUERY_FAILS_AFTER:-999}" ]; then printf '503 0.001\\n'; exit 0; fi
        if [ "$q" -gt "\${FAKE_QUERY_SLOW_AFTER:-999}" ]; then printf '200 0.250100\\n'; exit 0; fi
    fi
    awk -v n="$n" -v s="\${FAKE_QUERY_S:-0.0123}" 'BEGIN { printf "200 %.6f\\n", (n == 0 ? s : n * 0.3) }'
    ;;
*) echo "fake docker: $1" >&2; exit 2 ;;
esac
`;

    function run(env: Record<string, string> = {}) {
        const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vm-check-tei-'));
        const bin = path.join(root, 'bin');
        fs.mkdirSync(bin);
        fs.writeFileSync(path.join(bin, 'docker'), FAKE_DOCKER, { mode: 0o755 });
        const id = 'f'.repeat(64);
        const cg = path.join(root, 'cgroup', 'system.slice', `docker-${id}.scope`);
        fs.mkdirSync(cg, { recursive: true });
        const files: Record<string, string> = {
            'memory.current': '1700000000',
            'memory.peak': '1800000000',
            'memory.max': '2684354560',
            'cpu.max': '100000 100000',
            'memory.stat': 'anon 1200000000\nfile 487000000\n',
            'memory.events': 'oom_kill 0\n',
            'cpu.stat': 'usage_usec 10000000\nnr_periods 100\nnr_throttled 3\nthrottled_usec 100000\n',
        };
        for (const [f, v] of Object.entries(files)) fs.writeFileSync(path.join(cg, f), `${v}\n`);
        const p = spawnSync('bash', [path.join(REPO_ROOT, 'deploy/vm-check/remote.sh'), 'tei-embed-timing'], {
            // NODE_ENV: the repo's ProcessEnv type requires it.
            env: { NODE_ENV: 'test', PATH: `${bin}:/usr/bin:/bin`, FAKE_ROOT: root, FAKE_ID: id, FAKE_CG: cg, CGROUP_ROOT: path.join(root, 'cgroup'), ...env },
            encoding: 'utf8',
        });
        const readOr = (f: string) => (fs.existsSync(path.join(root, f)) ? fs.readFileSync(path.join(root, f), 'utf8') : '');
        const result = { status: p.status, stdout: p.stdout, stderr: p.stderr, calls: readOr('calls'), bodies: readOr('bodies') };
        fs.rmSync(root, { recursive: true, force: true });
        return result;
    }

    const ok = run();

    it('runs, and prints a verdict for every batch size against the 15 s deadline', () => {
        expect(ok.status).toBe(0);
        const verdicts = ok.stdout.split('\n').filter((l) => /^- \d+ passages: /.test(l));
        expect(verdicts).toEqual([
            '- 8 passages: within 15 s (slowest 2.40 s of 3 runs)',
            '- 16 passages: within 15 s (slowest 4.80 s of 3 runs)',
            '- 32 passages: within 15 s (slowest 9.60 s of 3 runs)',
            '- 64 passages: over 15 s (slowest 19.20 s of 3 runs)',
        ]);
    });

    it('prints the query’s percentiles and each batch size’s min, median and max', () => {
        const rows = ok.stdout.split('\n');
        expect(rows).toContain('| 20 | 12.3 | 12.3 | 12.3 | 12.3 |');
        expect(rows).toContain('| 64 | 3 | 19.20 | 19.20 | 19.20 | 19.20 |');
        expect(rows).toContain('| Tokens in one synthetic passage | 600 (the model reads 512; --auto-truncate cuts the rest) |');
    });

    // D-L4-10: the limit is on the p95 of the 20 counted calls.
    const queryVerdict = (stdout: string) => stdout.split('\n').filter((l) => l.startsWith('- Query p95'));

    it('judges the query’s p95 against the 250 ms limit, and the limit itself is within it', () => {
        expect(queryVerdict(ok.stdout)).toEqual(['- Query p95: within 250 ms (12.3 ms of 20 calls)']);
        expect(queryVerdict(run({ FAKE_QUERY_S: '0.25' }).stdout)).toEqual(['- Query p95: within 250 ms (250.0 ms of 20 calls)']);
        // One slow call in 20 is above the p95; two are not.
        expect(queryVerdict(run({ FAKE_QUERY_SLOW_AFTER: '20' }).stdout)).toEqual(['- Query p95: within 250 ms (12.3 ms of 20 calls)']);
        expect(queryVerdict(run({ FAKE_QUERY_SLOW_AFTER: '19' }).stdout)).toEqual(['- Query p95: over 250 ms (250.1 ms of 20 calls)']);
    });

    it('never says a query is within the limit when the calls were not all answered', () => {
        // The warm-up answers, then nothing does: no figure at all.
        expect(queryVerdict(run({ FAKE_QUERY_FAILS_AFTER: '1' }).stdout)).toEqual([
            '- Query p95: not judged against 250 ms (0 of 20 calls answered, HTTP 503)',
        ]);
        expect(queryVerdict(run({ FAKE_QUERY_FAILS_AFTER: '6' }).stdout)).toEqual([
            '- Query p95: not judged against 250 ms (5 of 20 calls answered, HTTP 503)',
        ]);
    });

    it('reads the cgroup before and after: memory.peak and CPU throttling', () => {
        const rows = ok.stdout.split('\n');
        expect(rows).toContain('| memory.peak (MiB) | 1717 | 1812 |');
        expect(rows).toContain('| Throttled periods | 297 of 800 |');
        expect(rows).toContain('| tei-embed memory limit (MiB) | 2560 |');
    });

    it('never prints a response body: only names and numbers reach stdout', () => {
        expect(ok.stdout).not.toContain(SENTINEL);
        expect(ok.stdout).not.toContain('embedding');
        // Every table row's cells are numbers, "-", "n/a" or a fixed label.
        const cells = ok.stdout
            .split('\n')
            .filter((l) => l.startsWith('| ') && !l.startsWith('| ---'))
            .flatMap((l) => l.split('|').slice(2, -1).map((c) => c.trim()));
        const freeText = cells.filter(
            (c) => !/^(-|n\/a|yes \/ no|yes \/ yes|no \/ no|no \/ yes|[0-9.]+( [0-9.]+)?|[0-9]+ of [0-9]+|\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d|Before|After|Value|Min ms|p50 ms|p95 ms|Max ms|Runs|Min s|Median s|p95 s|Max s|600 \(the model reads 512; --auto-truncate cuts the rest\))$/.test(c),
        );
        // The host CPU's model name is the one cell read from outside the script.
        expect(freeText.length).toBeLessThanOrEqual(1);
    });

    it('sends only the script’s synthetic text, serially, to the container’s loopback port', () => {
        const bodies = ok.bodies.trim().split('\n').map((b) => JSON.parse(b) as { model?: string; input?: string[]; inputs?: string });
        // tokenize, two warm-ups, 20 queries, 3 runs of each of 4 sizes.
        expect(bodies).toHaveLength(1 + 2 + 20 + 12);
        const texts = bodies.flatMap((b) => b.input ?? [b.inputs ?? '']);
        expect(texts.filter((t) => !/^(query|passage): /.test(t))).toEqual([]);
        expect(texts.filter((t) => !/^[a-z0-9 .:]+$/.test(t))).toEqual([]);
        expect(bodies.filter((b) => b.input).map((b) => b.model)).toEqual(Array(34).fill('intfloat/multilingual-e5-small'));
        const sizes = bodies.filter((b) => b.input && b.input[0].startsWith('passage: ')).map((b) => b.input?.length);
        expect(sizes).toEqual([8, 8, 8, 8, 16, 16, 16, 32, 32, 32, 64, 64, 64]);
        const execs = ok.calls.split('\n').filter((l) => l.startsWith('exec '));
        expect(execs.filter((l) => !/ curl .*--max-time 60 .*--data-binary @- http:\/\/127\.0\.0\.1:8080\/(v1\/embeddings|tokenize)$/.test(l))).toEqual([]);
        expect(ok.calls.split('\n').filter((l) => l && !/^(ps|inspect|exec) /.test(l))).toEqual([]);
    });

    it('a batch that times out is over the deadline, and the larger sizes are not sent', () => {
        const r = run({ FAKE_TIMEOUT_AT: '32' });
        expect(r.status).toBe(0);
        expect(r.stdout.split('\n').filter((l) => /^- (32|64) passages: /.test(l))).toEqual([
            '- 32 passages: over 15 s (no answer within 60 s)',
            '- 64 passages: not measured (a smaller batch failed)',
        ]);
        expect(r.bodies.split('\n').filter((b) => (b.match(/synthetic passage/g) ?? []).length === 64)).toEqual([]);
    });

    it('sends nothing to a container that is not healthy', () => {
        const r = run({ FAKE_HEALTH: 'starting' });
        expect(r.status).toBe(1);
        expect(r.bodies).toBe('');
        expect(r.stderr).toContain('not healthy: no load sent');
    });
});

/**
 * tei-rerank-timing RUN, against the same kind of fake `docker`. The fake
 * answers a pool of passages cut at 1,200 characters in FAKE_TEXT_S seconds and
 * a pool of whole ones in FAKE_TABLE_S.
 */
describe('tei-rerank-timing, run against a fake docker', () => {
    const SENTINEL = 'SENTINEL_FROM_THE_SERVICE';
    const FAKE_DOCKER = `#!/usr/bin/env bash
echo "$*" >> "$FAKE_ROOT/calls"
case "$1" in
ps) echo "$FAKE_ID" ;;
inspect) case "$3" in *Health*) echo "\${FAKE_HEALTH:-healthy}" ;; *) echo 2026-12-17T10:00:00.123456Z ;; esac ;;
exec)
    body="$(cat)"; printf '%s\\n' "$body" >> "$FAKE_ROOT/bodies"
    if [[ "\${*: -1}" == */tokenize ]]; then
        printf '[['; for i in $(seq 1 "$(( \${#body} / 10 ))"); do printf '{"id":%d,"text":"${SENTINEL}"},' "$i"; done; printf ']]'; exit 0
    fi
    [[ " $* " == *" -o /dev/null "* ]] || printf '[{"index":0,"score":0.9,"text":"${SENTINEL}"}]'
    n="$(grep -o 'synthetic passage' <<< "$body" | wc -l)"
    if [ "$n" != ${KNOWLEDGE_RERANK_POOL} ]; then printf '200 0.500000\\n'; exit 0; fi
    kind=text; [ "\${#body}" -lt ${KNOWLEDGE_RERANK_POOL * 2_000} ] || kind=table
    q="$(( $(cat "$FAKE_ROOT/$kind" 2>/dev/null || echo 0) + 1 ))"; echo "$q" > "$FAKE_ROOT/$kind"
    if [ "$kind" = table ]; then
        if [ -n "\${FAKE_TABLE_CUT:-}" ]; then printf '000 60.001\\n'; exit 28; fi
        printf '200 %s\\n' "\${FAKE_TABLE_S:-11.5}"; exit 0
    fi
    if [ "$q" -gt "\${FAKE_TEXT_FAILS_AFTER:-999}" ]; then printf '503 0.001\\n'; exit 0; fi
    if [ "$q" -gt "\${FAKE_TEXT_SLOW_AFTER:-999}" ]; then printf '200 %s\\n' "\${FAKE_TEXT_SLOW_S:-6.01}"; exit 0; fi
    printf '200 %s\\n' "\${FAKE_TEXT_S:-5.25}"
    ;;
*) echo "fake docker: $1" >&2; exit 2 ;;
esac
`;

    function run(env: Record<string, string> = {}) {
        const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vm-check-rerank-'));
        const bin = path.join(root, 'bin');
        fs.mkdirSync(bin);
        fs.writeFileSync(path.join(bin, 'docker'), FAKE_DOCKER, { mode: 0o755 });
        const id = 'e'.repeat(64);
        const cg = path.join(root, 'cgroup', 'system.slice', `docker-${id}.scope`);
        fs.mkdirSync(cg, { recursive: true });
        fs.writeFileSync(path.join(cg, 'memory.max'), '2147483648\n');
        fs.writeFileSync(path.join(cg, 'memory.peak'), '1677721600\n');
        const p = spawnSync('bash', [path.join(REPO_ROOT, 'deploy/vm-check/remote.sh'), 'tei-rerank-timing'], {
            env: { NODE_ENV: 'test', PATH: `${bin}:/usr/bin:/bin`, FAKE_ROOT: root, FAKE_ID: id, CGROUP_ROOT: path.join(root, 'cgroup'), ...env },
            encoding: 'utf8',
        });
        const readOr = (f: string) => (fs.existsSync(path.join(root, f)) ? fs.readFileSync(path.join(root, f), 'utf8') : '');
        const result = { status: p.status, stdout: p.stdout, stderr: p.stderr, calls: readOr('calls'), bodies: readOr('bodies') };
        fs.rmSync(root, { recursive: true, force: true });
        return result;
    }
    const verdicts = (stdout: string) => stdout.split('\n').filter((l) => l.startsWith('- '));

    const ok = run();

    it('times the pool the search really re-orders, against the seam’s own deadline', () => {
        const remote = read('deploy/vm-check/remote.sh');
        const constant = (name: string) => Number(new RegExp(`^${name}=(\\d+)$`, 'm').exec(remote)?.[1]);
        expect(constant('RERANK_POOL')).toBe(KNOWLEDGE_RERANK_POOL);
        expect(constant('RERANK_TEXT_CHARS')).toBe(MAX_CHUNK_CHARS);
        expect(constant('TEI_DEADLINE_S') * 1000).toBe(TEI_DEADLINE_MS);
    });

    it('prints both lengths’ figures, and judges the p50 against 6 s and the slowest against 15 s', () => {
        expect(ok.status).toBe(0);
        const rows = ok.stdout.split('\n');
        expect(rows).toContain('| Text | 10 | 5.25 | 5.25 | 5.25 | 5.25 |');
        expect(rows).toContain('| Table | 3 | 11.50 | 11.50 | 11.50 | 11.50 |');
        expect(rows).toContain('| tei-rerank memory limit (MiB) | 2048 |');
        expect(rows).toContain('| memory.peak (MiB) | 1600 | 1600 |');
        expect(verdicts(ok.stdout)).toEqual([
            '- Pool p50: within 6 s (5.25 s of 10 runs)',
            '- Text passages: within 15 s (slowest 5.25 s of 10 runs)',
            '- Table passages: within 15 s (slowest 11.50 s of 3 runs)',
        ]);
    });

    it('the limit is on the p50: four slow runs of ten are within it, six are over', () => {
        expect(verdicts(run({ FAKE_TEXT_S: '6.00' }).stdout)[0]).toBe('- Pool p50: within 6 s (6.00 s of 10 runs)');
        expect(verdicts(run({ FAKE_TEXT_SLOW_AFTER: '6', FAKE_TEXT_SLOW_S: '9.5' }).stdout).slice(0, 2)).toEqual([
            '- Pool p50: within 6 s (5.25 s of 10 runs)',
            '- Text passages: within 15 s (slowest 9.50 s of 10 runs)',
        ]);
        expect(verdicts(run({ FAKE_TEXT_SLOW_AFTER: '4' }).stdout)[0]).toBe('- Pool p50: over 6 s (6.01 s of 10 runs)');
    });

    it('a slowest run past 15 s is over the deadline, whichever length it is', () => {
        expect(verdicts(run({ FAKE_TEXT_SLOW_AFTER: '9', FAKE_TEXT_SLOW_S: '15.2' }).stdout)[1]).toBe(
            '- Text passages: over 15 s (slowest 15.20 s of 10 runs)',
        );
        expect(verdicts(run({ FAKE_TABLE_S: '18.75' }).stdout)[2]).toBe('- Table passages: over 15 s (slowest 18.75 s of 3 runs)');
        expect(verdicts(run({ FAKE_TABLE_CUT: '1' }).stdout)[2]).toBe('- Table passages: over 15 s (no answer within 60 s)');
    });

    it('never says the pool is within its limit when the runs were not all answered', () => {
        const r = run({ FAKE_TEXT_FAILS_AFTER: '4' });
        expect(r.status).toBe(0);
        expect(verdicts(r.stdout)).toEqual([
            '- Pool p50: not judged against 6 s (4 of 10 runs answered, HTTP 503)',
            '- Text passages: over 15 s (HTTP 503)',
            '- Table passages: not measured (the text ones stopped early)',
        ]);
    });

    it('sends the seam’s request with synthetic text only, one at a time, and prints no answer', () => {
        const bodies = ok.bodies.trim().split('\n').map((b) => JSON.parse(b) as { query?: string; texts?: string[]; inputs?: string });
        // Two token counts, the warm-up of 10, then 10 pools of text and 3 of tables.
        expect(bodies.filter((b) => b.texts === undefined)).toHaveLength(2);
        const pools = bodies.filter((b) => b.texts !== undefined);
        expect(pools.map((b) => b.texts?.length)).toEqual([10, ...Array(13).fill(KNOWLEDGE_RERANK_POOL)]);
        expect(Object.keys(pools[0]).sort()).toEqual(['query', 'raw_scores', 'return_text', 'texts', 'truncate']);
        const longest = pools.map((b) => Math.max(...(b.texts ?? []).map((t) => t.length)));
        expect(longest.slice(0, 11)).toEqual(Array(11).fill(1200));
        expect(longest.slice(11).filter((l) => l < 3000)).toEqual([]);
        const texts = bodies.flatMap((b) => [...(b.texts ?? []), b.query ?? '', b.inputs ?? '']);
        expect(texts.filter((t) => !/^[a-z0-9 .]*$/.test(t))).toEqual([]);
        const calls = ok.calls.split('\n').filter(Boolean);
        expect(calls.filter((l) => !/^(ps|inspect|exec) /.test(l))).toEqual([]);
        expect(calls.filter((l) => l.startsWith('exec ') && !/ curl .*--max-time 60 .*--data-binary @- http:\/\/127\.0\.0\.1:8080\/(rerank|tokenize)$/.test(l))).toEqual([]);
        expect(calls.filter((l) => l.startsWith('ps '))).toEqual(['ps --no-trunc -qf label=com.docker.compose.service=tei-rerank']);
        expect(ok.stdout).not.toContain(SENTINEL);
        expect(ok.stdout).not.toContain('score');
    });

    it('sends nothing to a container that is not healthy', () => {
        const r = run({ FAKE_HEALTH: 'unhealthy' });
        expect(r.status).toBe(1);
        expect(r.bodies).toBe('');
        expect(r.stderr).toContain('tei-rerank is unhealthy, not healthy: no load sent');
    });
});

/**
 * migrate-role: which database role `prisma migrate deploy` runs as, and
 * whether it is a superuser (#5720's `CREATE EXTENSION vector` needs one). The
 * app container's URL carries a REAL password and the run's log is public, so
 * the URL must never leave its shell variable: only the role, the database name
 * (each only when it is a plain identifier) and the host's class are printed.
 */
describe('migrate-role', () => {
    const fnBody = (() => {
        const lines = read('deploy/vm-check/remote.sh').split('\n');
        const start = lines.findIndex((l) => l.startsWith('migrate_role() {'));
        const end = lines.findIndex((l, i) => i > start && l === '}');
        return lines.slice(start, end + 1);
    })();
    const fnCode = fnBody.filter((l) => l.trim() !== '' && !/^\s*#/.test(l));
    const sql = (() => {
        const all = fnBody.join('\n');
        return all.split("<<'SQL'")[1].split(/^SQL$/m)[0];
    })();

    it('resolves the URL as prisma.config.ts does: DIRECT_DATABASE_URL when set, DATABASE_URL otherwise', () => {
        expect(codeOf(read('prisma.config.ts'))).toContain("url: process.env.DIRECT_DATABASE_URL ?? process.env.DATABASE_URL ?? ''");
    });

    it('the URL is read into a variable and touched once more, by a parameter expansion, never passed anywhere', () => {
        const uses = fnCode.filter((l) => /\$\{?url\b/.test(l));
        expect(uses.map((l) => l.trim())).toEqual(['rest="${url#*://}"']);
        // No pipe, echo, printf or here-string carries it or the pieces holding the password.
        expect(fnCode.filter((l) => /\$\{?(rest|userinfo|hostpart)\b/.test(l) && /\||<<<|\becho\b|\bprintf\b/.test(l))).toEqual([]);
    });

    it('asks psql with the role as a -v variable read as :\'r\', never interpolated into the SQL', () => {
        const call = fnCode.filter((l) => /\bpsql\b/.test(l));
        expect(call).toHaveLength(1);
        expect(call[0]).toContain('-v r="$role"');
        expect(call[0]).toContain('-U postgres');
        expect(call[0]).toContain("PGOPTIONS='-c default_transaction_read_only=on'");
        expect(call[0]).toMatch(/<<'SQL'$/);
        expect(call[0]).not.toMatch(/\s-c\s/);
        expect(sql).toContain("WHERE rolname = :'r'");
        expect(sql).not.toMatch(/\$/);
    });

    it('runs SELECTs only', () => {
        const statements = sql.split(';').map((q) => q.trim()).filter(Boolean);
        expect(statements).toHaveLength(3);
        expect(statements.filter((q) => !/^SELECT\b/.test(q))).toEqual([]);
        expect(statements.filter((q) => /\b(INSERT|UPDATE|DELETE|ALTER|DROP|CREATE|TRUNCATE|GRANT|COPY|SET)\b/i.test(q))).toEqual([]);
    });

    const PW_DIRECT = 'Pw-DIRECTsecret-9f8e7d6c5b4a3f2e1d0c';
    const PW_POOLED = 'Pw-POOLEDsecret-0a1b2c3d4e5f6a7b8c9d';
    const DIRECT = `postgresql://inflect_app:${PW_DIRECT}@postgres:5432/inflect_compliance?schema=public`;
    const POOLED = `postgresql://inflect_app:${PW_POOLED}@pgbouncer:6432/inflect_compliance?pgbouncer=true`;

    const FAKE_DOCKER = `#!/usr/bin/env bash
printf '%s\\n' "$*" >> "$FAKE_ROOT/calls"
case "$1" in
ps) svc="\${3##*=}"; echo "id-$svc" ;;
exec)
    if [ "$2" = id-app ] && [ "$3" = printenv ]; then
        v="FAKE_$4"; [ -n "\${!v+set}" ] || exit 1; printf '%s\\n' "\${!v}"; exit 0
    fi
    if [ "$4" = id-postgres ] || [[ " $* " == *" psql "* ]]; then
        cat >> "$FAKE_ROOT/sql"
        [ -z "\${FAKE_PSQL_FAIL:-}" ] || exit 2
        case " $* " in
        *" r=postgres "*) echo "role yes yes" ;;
        *" r=missing "*) ;;
        *) echo "role no no" ;;
        esac
        echo "available 1 0.8.1"
        echo "installed \${FAKE_INSTALLED:-0} \${FAKE_INSTALLED_V:--}"
        exit 0
    fi
    echo "fake docker: unexpected exec $*" >&2; exit 2 ;;
*) echo "fake docker: $1" >&2; exit 2 ;;
esac
`;

    function run(env: Record<string, string>) {
        const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vm-check-role-'));
        const bin = path.join(root, 'bin');
        fs.mkdirSync(bin);
        fs.writeFileSync(path.join(bin, 'docker'), FAKE_DOCKER, { mode: 0o755 });
        const p = spawnSync('bash', [path.join(REPO_ROOT, 'deploy/vm-check/remote.sh'), 'migrate-role'], {
            env: { NODE_ENV: 'test', PATH: `${bin}:/usr/bin:/bin`, FAKE_ROOT: root, ...env },
            encoding: 'utf8',
        });
        const readOr = (f: string) => (fs.existsSync(path.join(root, f)) ? fs.readFileSync(path.join(root, f), 'utf8') : '');
        const result = { status: p.status, stdout: p.stdout, stderr: p.stderr, calls: readOr('calls'), sql: readOr('sql') };
        fs.rmSync(root, { recursive: true, force: true });
        return result;
    }
    const verdict = (out: string) => out.split('\n').filter((l) => l.startsWith('migrations run as '));

    const both = run({ FAKE_DIRECT_DATABASE_URL: DIRECT, FAKE_DATABASE_URL: POOLED });

    it('never prints a password, and never passes one to any command', () => {
        expect(both.status).toBe(0);
        for (const pw of [PW_DIRECT, PW_POOLED, 'secret']) {
            expect(both.stdout).not.toContain(pw);
            expect(both.stderr).not.toContain(pw);
            expect(both.calls).not.toContain(pw);
            expect(both.sql).not.toContain(pw);
        }
        expect(both.stdout).not.toContain('postgresql://');
    });

    it('reads DIRECT_DATABASE_URL first, and names the role, the host class and the database', () => {
        const rows = both.stdout.split('\n');
        expect(rows).toContain('| Supplied by | DIRECT_DATABASE_URL |');
        expect(rows).toContain('| Role | inflect_app |');
        expect(rows).toContain('| Host | the postgres service |');
        expect(rows).toContain('| Database | inflect_compliance |');
        expect(both.calls.split('\n').filter((l) => l.includes('printenv'))).toEqual(['exec id-app printenv DIRECT_DATABASE_URL']);
    });

    it('asks Postgres as postgres, in the app database, with the role as a psql variable', () => {
        const psql = both.calls.split('\n').filter((l) => l.includes(' psql '));
        expect(psql).toEqual([
            "exec -i -e PGOPTIONS=-c default_transaction_read_only=on id-postgres psql -X -q -tA -F   -v ON_ERROR_STOP=1 -U postgres -d inflect_compliance -v r=inflect_app",
        ]);
        expect(both.sql).toContain(":'r'");
        expect(both.sql).not.toContain('inflect_app');
        expect(both.sql.split(';').map((q) => q.trim()).filter(Boolean).filter((q) => !/^SELECT\b/.test(q))).toEqual([]);
    });

    it('prints the verdict, and says the extension must be created first as postgres when the role is not a superuser', () => {
        expect(verdict(both.stdout)).toEqual(['migrations run as inflect_app, superuser: no; vector available: yes; installed: no']);
        expect(both.stdout).toContain('create the extension first, once, as `postgres`');
        expect(both.stdout.split('\n')).toContain('| vector available (default version) | yes (0.8.1) |');
    });

    it('a superuser role needs no note', () => {
        const r = run({ FAKE_DIRECT_DATABASE_URL: `postgresql://postgres:${PW_DIRECT}@postgres:5432/inflect_compliance` });
        expect(verdict(r.stdout)).toEqual(['migrations run as postgres, superuser: yes; vector available: yes; installed: no']);
        expect(r.stdout).not.toContain('create the extension first');
        expect(r.stdout).not.toContain(PW_DIRECT);
    });

    it('a non-superuser with the extension already installed is told it has nothing to do', () => {
        const r = run({ FAKE_DIRECT_DATABASE_URL: DIRECT, FAKE_INSTALLED: '1', FAKE_INSTALLED_V: '0.8.1' });
        expect(verdict(r.stdout)).toEqual(['migrations run as inflect_app, superuser: no; vector available: yes; installed: yes']);
        expect(r.stdout).not.toContain('create the extension first');
    });

    it('falls back to DATABASE_URL only when DIRECT_DATABASE_URL is unset, and classes pgbouncer', () => {
        const r = run({ FAKE_DATABASE_URL: POOLED });
        expect(r.status).toBe(0);
        expect(r.stdout.split('\n')).toContain('| Supplied by | DATABASE_URL (the fallback: DIRECT_DATABASE_URL is unset) |');
        expect(r.stdout.split('\n')).toContain('| Host | pgbouncer |');
        expect(r.stdout).not.toContain(PW_POOLED);
        expect(r.calls).not.toContain(PW_POOLED);
    });

    it('a SET but empty DIRECT_DATABASE_URL is the one used, as `??` uses it', () => {
        const r = run({ FAKE_DIRECT_DATABASE_URL: '', FAKE_DATABASE_URL: POOLED });
        expect(r.stdout.split('\n')).toContain('| Supplied by | DIRECT_DATABASE_URL |');
        expect(r.calls.split('\n').filter((l) => l.includes('printenv'))).toEqual(['exec id-app printenv DIRECT_DATABASE_URL']);
        expect(r.calls).not.toContain(' psql ');
    });

    it('an unsafe user name is printed as unprintable, and nothing is asked of Postgres', () => {
        const r = run({ FAKE_DIRECT_DATABASE_URL: `postgresql://Robert');DROP-${PW_DIRECT}:${PW_DIRECT}@postgres:5432/inflect_compliance` });
        expect(r.status).toBe(0);
        expect(r.stdout.split('\n')).toContain('| Role | unprintable |');
        expect(r.stdout).not.toContain('Robert');
        expect(r.stdout).not.toContain(PW_DIRECT);
        expect(r.calls).not.toContain(' psql ');
        expect(r.sql).toBe('');
        expect(verdict(r.stdout)).toEqual(['migrations run as unprintable, superuser: not asked; vector available: not asked; installed: not asked']);
    });

    it('a URL with no user at all is unprintable too, and a role Postgres does not hold is said so', () => {
        expect(run({ FAKE_DIRECT_DATABASE_URL: 'postgresql://postgres:5432/inflect_compliance' }).stdout.split('\n')).toContain('| Role | unprintable |');
        const r = run({ FAKE_DIRECT_DATABASE_URL: `postgresql://missing:${PW_DIRECT}@postgres/inflect_compliance` });
        expect(verdict(r.stdout)).toEqual(['migrations run as missing, superuser: no such role; vector available: yes; installed: no']);
    });

    it('a Postgres that does not answer reads unknown, never no', () => {
        const r = run({ FAKE_DIRECT_DATABASE_URL: DIRECT, FAKE_PSQL_FAIL: '1' });
        expect(r.status).toBe(0);
        expect(verdict(r.stdout)).toEqual(['migrations run as inflect_app, superuser: unknown; vector available: unknown; installed: unknown']);
        expect(r.stdout).not.toContain('create the extension first');
    });

    it('neither variable set says so and asks nothing', () => {
        const r = run({});
        expect(r.status).toBe(0);
        expect(r.stdout.split('\n')).toContain('| Supplied by | neither (DIRECT_DATABASE_URL and DATABASE_URL are both unset) |');
        expect(r.calls).not.toContain(' psql ');
    });
});

/**
 * calendar-observations (#5957): counts of the calendar push's
 * `calendar.vendor_observation` lines, so the owner's real-account steps are
 * read from a table and nobody reads a raw log. The log is public, so the
 * counter prints five values per row, each held to a vocabulary or a shape,
 * and nothing else of any line.
 */
describe('calendar-observations', () => {
    const SENTINEL = 'SENTINELVALUE';
    const line = (fields: Record<string, unknown>) =>
        JSON.stringify({ level: 30, time: 1764064800000, pid: 7, hostname: `host-${SENTINEL}`, ...fields, msg: 'calendar.vendor_observation' });
    const APP_LINES = [
        line({ provider: 'entra', operation: 'entra.admin_consent_error', status: null, code: 'AADSTS65004' }),
        line({ provider: 'entra', operation: 'entra.admin_consent_error', status: null, code: 'AADSTS65004' }),
        line({ provider: 'entra', operation: 'entra.exchange_error', status: 400, code: 'AADSTS65001' }),
        // Hostile or malformed values: each must print as - or (other).
        line({ provider: 'entra', operation: 'entra.personal_consent_error', status: null, code: `jane@contoso.example ${SENTINEL}`, tenantId: SENTINEL }),
        line({ provider: SENTINEL.toLowerCase(), operation: `graph.${SENTINEL.toLowerCase()}`, status: 4000, code: `9${SENTINEL}`, dateShape: '2026-09-01' }),
        line({ provider: 'graph', operation: 'graph.insert', status: 201, code: `A${'x'.repeat(64)}`, dateShape: 'same_date' }),
        // Not an observation at all: never read.
        JSON.stringify({ level: 50, msg: `calendar push failed for ${SENTINEL}` }),
    ];
    const WORKER_LINES = [
        line({ provider: 'graph', operation: 'graph.insert', status: 201, code: null, dateShape: 'same_date' }),
        line({ provider: 'graph', operation: 'graph.insert', status: 201, code: null, dateShape: 'shifted_back' }),
        line({ provider: 'graph', operation: 'graph.insert_duplicate', status: 409, code: 'ErrorItemAlreadyExists' }),
        line({ provider: 'graph', operation: 'graph.patch', status: 404, code: null }),
    ];
    const FAKE_DOCKER = `#!/usr/bin/env bash
printf '%s\\n' "$*" >> "$FAKE_ROOT/calls"
case "$1" in
ps) echo "id-\${3##*=}" ;;
inspect) echo 2026-11-25T10:00:00.123456Z ;;
logs) f="$FAKE_ROOT/\${*: -1}.log"; [ -f "$f" ] && cat "$f" ;;
*) echo "fake docker: $1" >&2; exit 2 ;;
esac
`;

    function run(logs: { app: string[]; worker: string[] }) {
        const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vm-check-cal-'));
        const bin = path.join(root, 'bin');
        fs.mkdirSync(bin);
        fs.writeFileSync(path.join(bin, 'docker'), FAKE_DOCKER, { mode: 0o755 });
        fs.writeFileSync(path.join(root, 'id-app.log'), logs.app.join('\n') + '\n');
        fs.writeFileSync(path.join(root, 'id-worker.log'), logs.worker.join('\n') + '\n');
        const p = spawnSync('bash', [path.join(REPO_ROOT, 'deploy/vm-check/remote.sh'), 'calendar-observations'], {
            env: { NODE_ENV: 'test', PATH: `${bin}:/usr/bin:/bin`, FAKE_ROOT: root },
            encoding: 'utf8',
        });
        const calls = fs.existsSync(path.join(root, 'calls')) ? fs.readFileSync(path.join(root, 'calls'), 'utf8') : '';
        fs.rmSync(root, { recursive: true, force: true });
        return { status: p.status, stdout: p.stdout, stderr: p.stderr, calls };
    }

    const ok = run({ app: APP_LINES, worker: WORKER_LINES });
    const rows = ok.stdout.split('\n').filter((l) => /^\| (app|worker) \|/.test(l));

    it('counts each combination of provider, operation, status, code and date shape, per container', () => {
        expect(ok.status).toBe(0);
        expect(rows.sort()).toEqual(
            [
                '| app | entra | entra.admin_consent_error | - | AADSTS65004 | - | 2 |',
                '| app | entra | entra.exchange_error | 400 | AADSTS65001 | - | 1 |',
                '| app | entra | entra.personal_consent_error | - | - | - | 1 |',
                '| app | (other) | (other) | - | - | - | 1 |',
                '| app | graph | graph.insert | 201 | - | same_date | 1 |',
                '| worker | graph | graph.insert | 201 | - | same_date | 1 |',
                '| worker | graph | graph.insert | 201 | - | shifted_back | 1 |',
                '| worker | graph | graph.insert_duplicate | 409 | ErrorItemAlreadyExists | - | 1 |',
                '| worker | graph | graph.patch | 404 | - | - | 1 |',
            ].sort(),
        );
        expect(ok.stdout.split('\n')).toContain('Total: 10');
    });

    it('prints nothing of a line but the five counted values', () => {
        expect(ok.stdout).not.toContain(SENTINEL);
        expect(ok.stdout.toLowerCase()).not.toContain(SENTINEL.toLowerCase());
        expect(ok.stdout).not.toMatch(/jane|contoso|hostname|tenantId|2026-09-01|"/);
        // Every cell of every row is from a vocabulary or a shape.
        const cells = rows.flatMap((r) => r.split('|').slice(1, -1).map((c) => c.trim()));
        expect(cells.filter((c) => !/^(app|worker|graph|google|entra|\(other\)|-|[a-z]+\.[a-z_]+|\d{1,3}|[A-Za-z][A-Za-z0-9_.-]{0,63}|same_date|shifted_back|shifted_forward|unreadable)$/.test(c))).toEqual([]);
    });

    it('reads 72 hours of both the app’s and the worker’s logs, and says where each log starts', () => {
        expect(ok.calls.split('\n').filter((l) => l.startsWith('logs '))).toEqual(['logs --since 72h id-app', 'logs --since 72h id-worker']);
        expect(ok.stdout).toContain('- app: logs since 2026-11-25T10:00:00.123456Z (container start)');
        expect(ok.stdout).toContain('- worker: logs since 2026-11-25T10:00:00.123456Z (container start)');
    });

    it('an empty window says it is not a vendor’s answer', () => {
        const r = run({ app: [], worker: [] });
        expect(r.status).toBe(0);
        expect(r.stdout.split('\n')).toContain('Total: 0');
        expect(r.stdout).toContain('That is not an answer from a vendor');
    });

    it('its vocabularies are the TypeScript’s own', () => {
        const program = read('deploy/vm-check/remote.sh').split("CALENDAR_OBSERVATION_COUNTER='")[1].split("\n'\n")[0];
        const lists = [...program.matchAll(/split\("([^"]+)", [a-z]+, " "\)/g)].map((m) => m[1].split(' '));
        expect(lists).toHaveLength(3);
        expect([...lists[0]].sort()).toEqual([...CALENDAR_VENDOR_OPERATIONS].sort());
        expect([...lists[1]].sort()).toEqual([...new Set(CALENDAR_VENDOR_OPERATIONS.map((o) => o.split('.')[0]))].sort());
        expect([...lists[2]].sort()).toEqual([...ALL_DAY_DATE_SHAPES].sort());
    });
});

/**
 * workspace-purge (Islestone module H8): its verdict, with a database that
 * answers what it is told to. What its two statements find is tested on a real
 * one, in tests/integration/pm-workspace-purge.test.ts.
 */
describe('workspace-purge', () => {
    const FAKE_DOCKER = `#!/usr/bin/env bash
case "$1" in
ps) echo id-postgres ;;
exec) cat >/dev/null; [ -n "$FAKE_ANSWER" ] || { echo 'ERROR: SENTINELVALUE' >&2; exit 3; }; printf '%s\n' "$FAKE_ANSWER" ;;
*) echo "fake docker: $1" >&2; exit 2 ;;
esac
`;
    function run(answer: string) {
        const bin = fs.mkdtempSync(path.join(os.tmpdir(), 'vm-check-purge-'));
        fs.writeFileSync(path.join(bin, 'docker'), FAKE_DOCKER, { mode: 0o755 });
        const p = spawnSync('bash', [path.join(REPO_ROOT, 'deploy/vm-check/remote.sh'), 'workspace-purge'], {
            env: { NODE_ENV: 'test', PATH: `${bin}:/usr/bin:/bin`, FAKE_ANSWER: answer },
            encoding: 'utf8',
        });
        fs.rmSync(bin, { recursive: true, force: true });
        return p;
    }

    it('fails and names each table that still holds rows of a workspace past its time', () => {
        const p = run('2|1\nPmComment|12\nWorkItem|340');
        expect(p.status).toBe(1);
        expect(p.stdout.split('\n').filter((l) => /^\| \w+ \| \d+ \|$/.test(l))).toEqual(['| 2 | 1 |', '| PmComment | 12 |', '| WorkItem | 340 |']);
        expect(p.stdout).toContain('LEFT BEHIND');
        expect(p.stdout).not.toContain('EMPTY');
    });

    it('says EMPTY only when a workspace was due', () => {
        expect(run('0|3')).toMatchObject({ status: 0, stdout: expect.stringContaining('EMPTY') });
        const none = run('4|0');
        expect(none.status).toBe(0);
        expect(none.stdout).toContain('proves nothing yet');
        expect(none.stdout).not.toContain('EMPTY');
    });

    it('fails without a verdict when the database does not answer', () => {
        const p = run('');
        expect(p.status).not.toBe(0);
        expect(p.stdout).not.toMatch(/EMPTY|proves nothing|LEFT BEHIND/);
    });
});

/**
 * managed-agents-workspace-header (#5962): the sums of the Managed Agents
 * engine's `managed-agents: workspace-header tally` lines, so the owner reads
 * which endpoints answered with the workspace header from a table and nobody
 * reads a raw log. The log is public, so the output is the table and fixed
 * text: no line, timestamp or id from the logs.
 */
describe('managed-agents-workspace-header', () => {
    const SENTINEL = 'SENTINELVALUE';
    const SECRET = 'sk-ant-api03-SENTINELsecretKEY'; // pragma: allowlist secret
    /** A tally line as pino writes it in production, with the bindings the logger adds. */
    const tally = (kind: string, endpoints: Record<string, unknown>, extra: Record<string, unknown> = {}) =>
        JSON.stringify({
            level: 30,
            time: 1795622214508,
            pid: 7,
            hostname: `host-${SENTINEL}`,
            requestId: `req-${SENTINEL}`,
            tenantId: `tenant-${SENTINEL}`,
            route: `job:agent-run-${SENTINEL}`,
            component: 'agentic',
            kind,
            endpoints,
            ...extra,
            msg: 'managed-agents: workspace-header tally',
        });
    const c = (match: number, missing: number, mismatch: number) => ({ match, missing, mismatch });
    const WORKER_LINES = [
        tally('OWN', {
            'agents.retrieve': c(1, 0, 0),
            'environments.retrieve': c(1, 0, 0),
            'sessions.create': c(1, 0, 0),
            'sessions.events.send': c(2, 0, 0),
            'sessions.events.stream': c(0, 1, 0),
            'sessions.delete': c(0, 0, 1),
            'sessions.list': c(1, 0, 0),
        }),
        tally('OWN', { 'sessions.events.send': c(1, 0, 0), 'sessions.events.stream': c(2, 0, 0), 'sessions.retrieve': c(3, 1, 0) }),
        tally('HOSTED', { 'sessions.delete': c(1, 0, 0) }),
        // Unrelated lines holding ids and secrets: never read.
        JSON.stringify({ level: 30, component: 'agentic', runId: `run-${SENTINEL}`, method: 'GET', path: `/v1/sessions/sesn_${SENTINEL}`, refused: null, msg: 'managed-agents: request' }),
        JSON.stringify({ level: 50, tenantId: `tenant-${SENTINEL}`, apiKey: SECRET, workspaceId: `wrkspc_${SENTINEL}`, msg: 'managed-agents: the run failed' }),
        `plain text ${SECRET} "sessions.create":{"match":999,"missing":999,"mismatch":999}`,
    ];
    const APP_LINES = [
        tally('OWN', { 'environments.create': c(1, 0, 0), 'agents.create': c(1, 0, 0), 'agents.update': c(0, 2, 0) }),
        // Hostile or malformed tally lines: an unknown kind, an unknown endpoint,
        // a non-numeric or overlong count, and an extra field. Only well-formed
        // counts of known names are summed, and nothing of them is printed.
        tally(`ADMIN${SENTINEL}`, { [`sessions.${SENTINEL}`]: c(5, 5, 5), 'agents.archive': c(1, 0, 0) }, { note: SECRET }),
        tally('OWN', { 'sessions.create': { match: `1${SENTINEL}`, missing: 0, mismatch: 0 }, 'sessions.events.list': c(1234567890, 0, 0) }),
        JSON.stringify({ level: 30, msg: `calendar.vendor_observation ${SENTINEL}` }),
    ];
    const FAKE_DOCKER = `#!/usr/bin/env bash
printf '%s\\n' "$*" >> "$FAKE_ROOT/calls"
case "$1" in
ps) echo "id-\${3##*=}" ;;
logs) f="$FAKE_ROOT/\${*: -1}.log"; [ -f "$f" ] && cat "$f" ;;
*) echo "fake docker: $1" >&2; exit 2 ;;
esac
`;

    function run(logs: { app: string[]; worker: string[] }) {
        const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vm-check-ma-'));
        const bin = path.join(root, 'bin');
        fs.mkdirSync(bin);
        fs.writeFileSync(path.join(bin, 'docker'), FAKE_DOCKER, { mode: 0o755 });
        fs.writeFileSync(path.join(root, 'id-app.log'), logs.app.map((l) => `${l}\n`).join(''));
        fs.writeFileSync(path.join(root, 'id-worker.log'), logs.worker.map((l) => `${l}\n`).join(''));
        const p = spawnSync('bash', [path.join(REPO_ROOT, 'deploy/vm-check/remote.sh'), 'managed-agents-workspace-header'], {
            env: { NODE_ENV: 'test', PATH: `${bin}:/usr/bin:/bin`, FAKE_ROOT: root },
            encoding: 'utf8',
        });
        const calls = fs.existsSync(path.join(root, 'calls')) ? fs.readFileSync(path.join(root, 'calls'), 'utf8') : '';
        fs.rmSync(root, { recursive: true, force: true });
        return { status: p.status, stdout: p.stdout, stderr: p.stderr, calls };
    }

    const HEADER = [
        '## Managed Agents workspace header, last 48 hours (#5962)',
        '',
        'Sums of the engine\'s `managed-agents: workspace-header tally` lines: per endpoint, the responses that named the configured Anthropic workspace (match), named none (missing) or named another (mismatch). A container\'s log starts when the container does, so the window is shorter after a new image.',
        '',
    ];
    const table = (rows: Record<string, [number, number, number]>) => [
        '| Endpoint | Match | Missing | Mismatch |',
        '| --- | --- | --- | --- |',
        ...MANAGED_AGENTS_ENDPOINT_NAMES.map((n) => `| ${n} | ${(rows[n] ?? [0, 0, 0]).join(' | ')} |`),
    ];

    const ok = run({ app: APP_LINES, worker: WORKER_LINES });

    it('prints the summed table per workspace kind and endpoint, and nothing else', () => {
        expect(ok.status).toBe(0);
        expect(ok.stderr).toBe('');
        expect(ok.stdout).toBe(
            [
                ...HEADER,
                'Tally lines read: 6 (one per client: a run segment, a provisioning or a clean-up pass)',
                '',
                '### OWN workspace: 4 tally lines',
                '',
                ...table({
                    'agents.create': [1, 0, 0],
                    'agents.retrieve': [1, 0, 0],
                    'agents.update': [0, 2, 0],
                    'environments.create': [1, 0, 0],
                    'environments.retrieve': [1, 0, 0],
                    'sessions.create': [1, 0, 0],
                    'sessions.list': [1, 0, 0],
                    'sessions.retrieve': [3, 1, 0],
                    'sessions.delete': [0, 0, 1],
                    'sessions.events.send': [3, 0, 0],
                    'sessions.events.stream': [2, 1, 0],
                }),
                '',
                '### HOSTED workspace: 1 tally lines',
                '',
                ...table({ 'sessions.delete': [1, 0, 0] }),
                '',
                '### (other) workspace: 1 tally lines',
                '',
                ...table({ 'agents.archive': [1, 0, 0] }),
                '',
            ].join('\n'),
        );
    });

    it('prints no id, timestamp, secret or raw line from the logs', () => {
        expect(ok.stdout).not.toContain(SENTINEL);
        expect(ok.stdout.toLowerCase()).not.toContain(SENTINEL.toLowerCase());
        expect(ok.stdout).not.toMatch(/sk-ant|wrkspc_|sesn_|tenant|1795622214508|hostname|"/);
        expect(ok.stdout).not.toContain('999');
    });

    it('reads 48 hours of both the app’s and the worker’s logs, and nothing else of docker', () => {
        expect(ok.calls.split('\n').filter(Boolean)).toEqual([
            'ps -qf label=com.docker.compose.service=app',
            'logs --since 48h id-app',
            'ps -qf label=com.docker.compose.service=worker',
            'logs --since 48h id-worker',
        ]);
    });

    it('an empty window says so, and that it is not evidence', () => {
        const r = run({ app: [JSON.stringify({ level: 30, msg: `something else ${SENTINEL}` })], worker: [] });
        expect(r.status).toBe(0);
        expect(r.stdout).toBe(
            [
                ...HEADER,
                'No tally lines in the window. That is not evidence about any endpoint: no Managed Agents run, provisioning or clean-up finished inside it, or a container restarted after one did.',
                '',
            ].join('\n'),
        );
    });

    it('its endpoint names are the engine’s own, in the engine’s order', () => {
        const program = read('deploy/vm-check/remote.sh').split("MANAGED_AGENTS_TALLY_SUMMER='")[1].split("\n'\n")[0];
        const lists = [...program.matchAll(/split\("([^"]+)", names, " "\)/g)].map((m) => m[1].split(' '));
        expect(lists).toEqual([[...MANAGED_AGENTS_ENDPOINT_NAMES]]);
        expect(MANAGED_AGENTS_ENDPOINT_NAMES).toHaveLength(14);
    });

    it('its message is the one the engine writes', () => {
        expect(code('deploy/vm-check/remote.sh').filter((l) => l.includes(`grep -F '"msg":"${WORKSPACE_HEADER_TALLY_MESSAGE}"'`))).toHaveLength(1);
    });
});

/**
 * audit-job-writes (#2851) RUN, against a fake `docker`.
 *
 * The check exists because a long-running probe for this same question reported
 * `FAILED — unknown, NOT zero` and could not say why: it sent stderr to
 * /dev/null, so an expired login, a slow tunnel, a missing container and a
 * changed log format all collapsed into one word. Reporting NOT-zero rather than
 * zero was right; making the reason unrecoverable cost an afternoon.
 *
 * So the case that earns this harness is the THIRD one: a failed read must name
 * its exit status and must not print a count. The second earns it too, for a
 * different reason — `grep` exits 1 when it matches nothing, and under
 * `set -euo pipefail` that is the assignment's status, so "zero violations" is
 * the shape most likely to kill the script instead of reporting.
 */
describe('audit-job-writes', () => {
    const TABLE = '    week    | job_rows | null_user | named_user \n 2026-09-28 |        7 |         7 |          0';
    const FAKE_DOCKER = `#!/usr/bin/env bash
case "$1" in
ps) echo "id-\${3##*=}" ;;
inspect) echo 2026-11-16T08:57:03.357316352Z ;;
logs) [ -n "\${FAKE_LOGS_FAIL:-}" ] && { echo "fake: cannot read" >&2; exit 2; }; cat "$FAKE_ROOT/pg.log" ;;
exec) cat >/dev/null; printf '%s\\n' "${TABLE.replace(/\n/g, '\\n')}" ;;
*) echo "fake docker: $1" >&2; exit 9 ;;
esac
`;

    function run(opts: { fkLines: number; logsFail?: boolean }) {
        const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vm-check-audit-'));
        const bin = path.join(root, 'bin');
        fs.mkdirSync(bin);
        fs.writeFileSync(path.join(bin, 'docker'), FAKE_DOCKER, { mode: 0o755 });
        const lines = [
            'LOG:  some unrelated line',
            ...Array.from({ length: opts.fkLines }, () =>
                'ERROR:  insert or update on table "AuditLog" violates foreign key constraint "AuditLog_userId_fkey"'),
        ];
        fs.writeFileSync(path.join(root, 'pg.log'), `${lines.join('\n')}\n`);
        const p = spawnSync('bash', [path.join(REPO_ROOT, 'deploy/vm-check/remote.sh'), 'audit-job-writes'], {
            env: {
                NODE_ENV: 'test',
                PATH: `${bin}:/usr/bin:/bin`,
                FAKE_ROOT: root,
                ...(opts.logsFail ? { FAKE_LOGS_FAIL: '1' } : {}),
            },
            encoding: 'utf8',
        });
        fs.rmSync(root, { recursive: true, force: true });
        return { status: p.status, stdout: p.stdout ?? '', stderr: p.stderr ?? '' };
    }

    /** The one row of the log table, whatever it says. */
    const countRow = (out: string) =>
        out.split('\n').find((l) => l.includes('| last 24h |')) ?? '(no row)';

    it('counts the violations it finds, beside the number of lines read', () => {
        const r = run({ fkLines: 3 });
        expect(r.status).toBe(0);
        // 3 OF 4 — the denominator is what makes the numerator a measurement.
        expect(countRow(r.stdout)).toContain('| last 24h | 4 | 3 |');
        // And the horizon, because a deploy resets it and a bare count would
        // read as "3 ever".
        expect(countRow(r.stdout)).toContain('2026-11-16T08:57:03');
    });

    it('reports ZERO OF N without dying, which pipefail makes the hard case', () => {
        // `grep` exits 1 on no match and `set -euo pipefail` makes that the
        // assignment's status, so the healthy answer is the one most likely to
        // kill the script. `|| true` inside each substitution is what stops it.
        const r = run({ fkLines: 0 });
        expect(r.status).toBe(0);
        expect(countRow(r.stdout)).toContain('| last 24h | 1 | 0 |');
        expect(r.stdout).not.toContain('measures nothing');
    });

    it('does NOT report an unreadable log as zero violations', () => {
        /*
            THE CASE THAT EARNS THIS HARNESS, and the one an earlier draft of the
            arm got wrong: it inferred readability from `rc`, and because
            `pipefail` lets grep's no-match status mask docker's failure, a log it
            could not read printed as `0` violations. Its own test caught it.

            Nothing is inferred now. A failed read yields zero LINES, and zero of
            zero is reported as measuring nothing — distinguishable from the
            0-of-N above, which is a real result.
        */
        const r = run({ fkLines: 3, logsFail: true });
        expect(r.status).toBe(0);
        expect(countRow(r.stdout)).toContain('| last 24h | 0 | 0 |');
        expect(r.stdout).toContain('measures nothing');
        expect(r.stdout).toContain('cannot tell those apart and');
    });

    it('still reports the durable half when the log read failed', () => {
        // The two measurements answer different questions, so losing one must
        // not lose the other.
        const r = run({ fkLines: 0, logsFail: true });
        expect(r.stdout).toContain('job_rows');
    });

    it('states the pre-fix baseline, so a count means something', () => {
        expect(run({ fkLines: 0 }).stdout).toContain('71 a day');
    });
});

/**
 * watchtower-cleanup RUN (#6178), against a fake `docker` whose Watchtower
 * log carries a sentinel in every message: the check counts updates, removal
 * attempts and error kinds per day, and never prints a message.
 */
describe('watchtower-cleanup, run against a fake docker', () => {
    const SENTINEL = 'SENTINEL_REGISTRY_ghcr.example';
    const LOG = [
        `time="2026-12-06T10:00:00Z" level=info msg="Found new ghcr.io/x:latest image (${SENTINEL})"`,
        `time="2026-12-06T10:00:05Z" level=info msg="Removing image ${SENTINEL} bb52a567a36a"`,
        `time="2026-12-06T10:00:06Z" level=error msg="Error response from daemon: conflict: unable to delete bb52a567a36a (${SENTINEL})"`,
        `time="2026-12-07T10:00:00Z" level=info msg="Found new ghcr.io/x:latest image (${SENTINEL})"`,
        `time="2026-12-07T10:00:05Z" level=info msg="Removing image ${SENTINEL} cc52a567a36a"`,
        `time="2026-12-07T10:00:06Z" level=error msg="Error response from daemon: No such image: ${SENTINEL}"`,
        `time="2026-12-07T11:00:00Z" level=warning msg="Could not do a head request for ${SENTINEL}"`,
        `time="2026-12-07T12:00:00Z" level=info msg="Session done ${SENTINEL}"`,
    ];
    const FAKE_DOCKER = `#!/usr/bin/env bash
printf '%s\\n' "$*" >> "$FAKE_ROOT/calls"
case "$1" in
ps) echo wt1 ;;
inspect) echo 2026-11-01T00:00:00Z ;;
logs) cat "$FAKE_ROOT/log" ;;
*) echo "fake docker: $*" >&2; exit 2 ;;
esac
`;

    function run() {
        const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vm-check-watchtower-'));
        const bin = path.join(root, 'bin');
        fs.mkdirSync(bin);
        fs.writeFileSync(path.join(bin, 'docker'), FAKE_DOCKER, { mode: 0o755 });
        fs.writeFileSync(path.join(root, 'log'), LOG.map((l) => `${l}\n`).join(''));
        const p = spawnSync('bash', [path.join(REPO_ROOT, 'deploy/vm-check/remote.sh'), 'watchtower-cleanup'], {
            env: { NODE_ENV: 'test', PATH: `${bin}:/usr/bin:/bin`, FAKE_ROOT: root },
            encoding: 'utf8',
        });
        const calls = fs.existsSync(path.join(root, 'calls')) ? fs.readFileSync(path.join(root, 'calls'), 'utf8') : '';
        fs.rmSync(root, { recursive: true, force: true });
        return { status: p.status, stdout: p.stdout, stderr: p.stderr, calls };
    }

    const ok = run();
    const lines = ok.stdout.split('\n');

    it('counts updates, removal attempts, errors and warnings', () => {
        expect(ok.status).toBe(0);
        expect(lines).toContain('| new image found | 2 |');
        expect(lines).toContain('| image removal tried | 2 |');
        expect(lines).toContain('| error lines | 2 |');
        expect(lines).toContain('| warning lines | 1 |');
    });

    it('sorts each error line into a fixed kind per day', () => {
        expect(lines.filter((l) => /^\| 2026-/.test(l))).toEqual([
            '| 2026-12-06 | image in use (conflict) | 1 |',
            '| 2026-12-07 | no such image | 1 |',
        ]);
    });

    it('prints no message text', () => {
        expect(ok.stdout).not.toContain(SENTINEL);
        expect(ok.stderr).not.toContain(SENTINEL);
    });
});

/**
 * image-prune RUN (#6178), against a fake `systemctl` and `journalctl`: the
 * check reports the timer and the prune's own `image-prune:` lines, and fails
 * when the timer is not live or its last run failed.
 */
describe('image-prune, run against a fake systemd', () => {
    function run(state: { enabled: string; active: string; result: string }) {
        const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vm-check-image-prune-'));
        const bin = path.join(root, 'bin');
        fs.mkdirSync(bin);
        fs.writeFileSync(
            path.join(bin, 'systemctl'),
            `#!/usr/bin/env bash
case "$1 $2 $3" in
"is-enabled inflect-prune-unnamed.timer "*) echo ${state.enabled} ;;
"is-active inflect-prune-unnamed.timer "*) echo ${state.active} ;;
"show -p NextElapseUSecRealtime") echo "Wed 2026-12-09 11:47:00 UTC" ;;
"show -p LastTriggerUSec") echo "Tue 2026-12-08 11:47:00 UTC" ;;
"show -p Result") echo ${state.result} ;;
*) echo "fake systemctl: $*" >&2; exit 2 ;;
esac
`,
            { mode: 0o755 },
        );
        fs.writeFileSync(
            path.join(bin, 'journalctl'),
            `#!/usr/bin/env bash
[ "$1 $2" = "-u inflect-prune-unnamed.service" ] || exit 2
echo "2026-12-08T11:47:01+00:00 vm bash[1]: image-prune: removed 4d33308b03d3 14.6GB"
echo "2026-12-08T11:47:02+00:00 vm bash[1]: image-prune: summary: removed 1; refused 0; kept 11; already gone 0"
echo "2026-12-08T11:47:02+00:00 vm systemd[1]: some other line"
`,
            { mode: 0o755 },
        );
        const p = spawnSync('bash', [path.join(REPO_ROOT, 'deploy/vm-check/remote.sh'), 'image-prune'], {
            env: { NODE_ENV: 'test', PATH: `${bin}:/usr/bin:/bin` },
            encoding: 'utf8',
        });
        fs.rmSync(root, { recursive: true, force: true });
        return { status: p.status, lines: p.stdout.split('\n') };
    }

    it('reports the live timer and the prune lines, and only those', () => {
        const r = run({ enabled: 'enabled', active: 'active', result: 'success' });
        expect(r.status).toBe(0);
        expect(r.lines).toContain(
            '| inflect-prune-unnamed.timer | enabled | active | Wed 2026-12-09 11:47:00 UTC | Tue 2026-12-08 11:47:00 UTC | success |',
        );
        expect(r.lines.filter((l) => l.startsWith('- '))).toEqual([
            '- 2026-12-08T11:47:01+00:00 removed 4d33308b03d3 14.6GB',
            '- 2026-12-08T11:47:02+00:00 summary: removed 1; refused 0; kept 11; already gone 0',
        ]);
    });

    it('fails when the timer is not installed and live', () => {
        expect(run({ enabled: 'disabled', active: 'inactive', result: 'success' }).status).toBe(1);
    });

    it('fails when the last run failed', () => {
        expect(run({ enabled: 'enabled', active: 'active', result: 'exit-code' }).status).toBe(1);
    });
});

/**
 * audit-domain (Infleqt Audit 5a, #6246), run against a fake docker, curl and
 * getent. The app container's `node -e` is run by the real node with the
 * environment the fake hands it, so the shapes printed are the script's own.
 */
describe('audit-domain, run against fakes', () => {
    const FAKE = (name: string, body: string) => `#!/usr/bin/env bash
printf '${name} %s\\n' "$*" >> "$FAKE_ROOT/calls"
${body}
`;
    const DOCKER = FAKE('docker', `case "$1" in
ps) case "$*" in *service=app*) echo app1 ;; *service=clamav*) [ -n "$NO_CLAMAV" ] || echo av1 ;; esac ;;
inspect) echo healthy ;;
exec) shift; shift; env -i PATH="$PATH" \\
    AUDIT_EDITION_SMTP_FROM='Infleqt Audit <noreply@infleqt.io>' SMTP_FROM='noreply@inflect.bg' \\
    APP_URL='https://app.inflect.bg' NEXTAUTH_URL='https://app.inflect.bg' \\
    CLAMAV_HOST='clamav:3310' FILE_MAX_SIZE_BYTES='26214400' REDIS_PASSWORD='not-printed' "$@" ;; # pragma: allowlist secret
*) echo "fake docker: $*" >&2; exit 2 ;;
esac`);
    const CURL = FAKE('curl', `case "$*" in
*metadata.google.internal*) echo 34.140.180.255 ;;
*audit.infleqt.io*) [ -n "$AUDIT_DOWN" ] && echo 000 || echo 200 ;;
*) echo 200 ;;
esac`);
    const GETENT = FAKE('getent', `[ -n "$NO_DNS" ] && exit 2; printf '%s STREAM audit.infleqt.io\\n%s DGRAM\\n' "$DNS_IP" "$DNS_IP"`);

    function run(env: Record<string, string> = {}) {
        const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vm-check-audit-domain-'));
        const bin = path.join(root, 'bin');
        fs.mkdirSync(bin);
        fs.writeFileSync(path.join(bin, 'docker'), DOCKER, { mode: 0o755 });
        fs.writeFileSync(path.join(bin, 'curl'), CURL, { mode: 0o755 });
        fs.writeFileSync(path.join(bin, 'getent'), GETENT, { mode: 0o755 });
        const nodeDir = path.dirname(process.execPath);
        const p = spawnSync('bash', [path.join(REPO_ROOT, 'deploy/vm-check/remote.sh'), 'audit-domain'], {
            env: { NODE_ENV: 'test', PATH: `${bin}:${nodeDir}:/usr/bin:/bin`, FAKE_ROOT: root, DNS_IP: '34.140.180.255', ...env },
            encoding: 'utf8',
        });
        fs.rmSync(root, { recursive: true, force: true });
        return { status: p.status, out: p.stdout.split('\n'), stderr: p.stderr };
    }

    it('says the domain points at this VM and answers, and prints every setting as a shape', () => {
        const { status, out } = run();
        expect(status).toBe(0);
        expect(out).toContain('| A records for audit.infleqt.io | 34.140.180.255 |');
        expect(out).toContain('| Points at this VM | yes |');
        expect(out).toContain('| HTTPS https://audit.infleqt.io/api/readyz | 200 |');
        expect(out).toContain('| AUDIT_EDITION_SMTP_FROM | set, domain infleqt.io |');
        expect(out).toContain('| AUDIT_EDITION_HOSTS | unset (the default, audit.infleqt.io) |');
        expect(out).toContain('| CLAMAV_HOST | set |');
        expect(out).toContain('| FILE_MAX_SIZE_BYTES | 26214400 bytes |');
        expect(out).toContain('clamav health: healthy');
    });

    it('never prints a sender address, a scanner host or another variable', () => {
        const text = run().out.join('\n');
        expect(text).not.toContain('noreply@');
        expect(text).not.toContain('clamav:3310');
        expect(text).not.toContain('not-printed');
    });

    it('names a domain that does not resolve, one that points elsewhere, and a host that does not answer', () => {
        expect(run({ NO_DNS: '1' }).out).toContain('| Points at this VM | no: the name does not resolve |');
        expect(run({ DNS_IP: '203.0.113.9' }).out).toContain('| Points at this VM | no |');
        expect(run({ AUDIT_DOWN: '1' }).out).toContain('| HTTPS https://audit.infleqt.io/api/readyz | 000 |');
        expect(run({ NO_CLAMAV: '1' }).out).toContain('no running clamav container');
    });
});

/**
 * The VM apply workflow changes production only by a named action from a fixed
 * list, preflights before it writes, and prints nothing but shape.
 *
 * `.github/workflows/vm-apply.yml` runs `deploy/vm-apply/vm.sh` — which runs
 * `deploy/apply.sh` in one of its modes, or `deploy/vm-apply/remote.sh` as root
 * on the VM — so that a Claude session can apply a repo-canonical change to the
 * production VM without holding a credential (owner decision, 2026-11-12). It
 * holds the identity the `VM check` workflow holds, which is root on the VM,
 * and its logs are public because the repository is. None of the properties
 * below is visible from a green run:
 *
 *   - only a person can start it, behind the `production` reviewer, with no
 *     key or secret, and an unmodified dispatch runs only from main (a branch
 *     can edit this file, so the environment's branch policy is the boundary:
 *     docs/deployment.md, "Named changes without a key");
 *   - its one input is a choice of named actions, never a command, a path, a
 *     host or a compose argument;
 *   - every action that writes runs its preflight first, in the same run;
 *   - the OrangeHRM lab is removed with `rm --stop`, never `down`, and the
 *     hostnames it may stop serving are literals in the script;
 *   - the tei-embed rollback removes that one container and keeps its volume,
 *     whether or not the live compose file still defines it;
 *   - nothing it relays from the VM reaches the log except its shape.
 *
 * Parsed as YAML and as code lines, and the output filters are RUN on a stream
 * carrying secret-shaped lines, so each assertion is on a value or a
 * behaviour, not on a substring of a whole file.
 */
import { execFileSync, spawnSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as yaml from 'js-yaml';

import { allCallExpressionsOf } from '../helpers/source-blocks';

const REPO_ROOT = path.resolve(__dirname, '../..');
const read = (rel: string) => fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8');

type Step = { name?: string; uses?: string; with?: Record<string, unknown>; env?: Record<string, string>; run?: string; if?: string };
type Input = { type?: string; options?: string[] };
type Workflow = {
    on: { workflow_dispatch: { inputs: Record<string, Input> } };
    concurrency?: { group?: string; 'cancel-in-progress'?: boolean };
    permissions: Record<string, string>;
    jobs: Record<string, { if?: string; environment?: string; 'timeout-minutes'?: number; steps: Step[] }>;
};
const wf = yaml.load(read('.github/workflows/vm-apply.yml')) as Workflow;
const job = wf.jobs['vm-apply'];
const steps = job.steps;
const inputs = wf.on.workflow_dispatch.inputs;
const choices = [...(inputs.action?.options ?? [])];

const VM_SH = 'deploy/vm-apply/vm.sh';
const REMOTE_SH = 'deploy/vm-apply/remote.sh';
const APPLY_SH = 'deploy/apply.sh';
const IAP_SH = 'deploy/lib/iap.sh';
const SCRIPTS = [VM_SH, REMOTE_SH];

/**
 * The knowledge backfill's one compose call, with no variable but the action's
 * own literal word: a container of its own, never `exec` in the running worker,
 * where the two together pass its memory limit and the kernel kills one.
 */
const BACKFILL_RUN =
    'compose -f docker-compose.prod.yml run --rm --no-deps --pull never -T --interactive=false --label com.centurylinklabs.watchtower.enable=false --entrypoint node worker dist/knowledge-backfill.mjs --all --totals "$@" 2>&1 | backfill_lines || {';

/** Code lines: comments and blank lines dropped. */
const code = (rel: string) =>
    read(rel)
        .split('\n')
        .filter((l) => l.trim() !== '' && !/^\s*#/.test(l));

/** Code lines with `\` continuations joined, so one command is one line. */
const commands = (rel: string) =>
    code(rel)
        .join('\n')
        .replace(/\\\n\s*/g, ' ')
        .split('\n');

/** Lines that RUN something: apply.sh's message emitters dropped. */
const executable = (rel: string) => commands(rel).filter((l) => !/^\s*(err|log|warn)\s+"/.test(l));

/** A shell function's source, from `name() {` to the closing `}` in column 0. */
function shellFunction(rel: string, name: string): string {
    const lines = read(rel).split('\n');
    const start = lines.findIndex((l) => l.startsWith(`${name}() {`));
    if (start < 0) throw new Error(`${rel} defines no ${name}()`);
    const end = lines.findIndex((l, i) => i > start && l === '}');
    if (end < 0) throw new Error(`${rel}: ${name}() is not closed in column 0`);
    return lines.slice(start, end + 1).join('\n');
}

/** vm.sh's dispatch: `action) body ;;` for each action. */
function dispatch(): Map<string, string> {
    const out = new Map<string, string>();
    for (const l of code(VM_SH)) {
        const m = /^\s*([a-z][a-z-]*)\)\s+(.+?)\s*;;\s*$/.exec(l);
        if (m) out.set(m[1], m[2]);
    }
    return out;
}

describe('the VM apply workflow', () => {
    it('runs only when a person dispatches it, and only from main', () => {
        expect(Object.keys(wf.on)).toEqual(['workflow_dispatch']);
        expect(Object.keys(wf.jobs)).toEqual(['vm-apply']);
        // What it pushes is the checkout, and the VM is repo-canonical: what
        // reaches production is what merged.
        expect(job.if).toBe("github.ref == 'refs/heads/main'");
    });

    it('runs in the production environment, whose reviewer approves each run, with a time limit', () => {
        expect(job.environment).toBe('production');
        expect(job['timeout-minutes']).toBeGreaterThan(0);
    });

    it('holds an OIDC token and read access to the code, and nothing else', () => {
        expect(wf.permissions).toEqual({ contents: 'read', 'id-token': 'write' });
    });

    it('runs one at a time, in a group of its own, never cancelling a run in flight', () => {
        expect(wf.concurrency).toEqual({ group: 'vm-apply', 'cancel-in-progress': false });
    });

    it('authenticates to GCP by Workload Identity Federation, never with a key', () => {
        const auth = steps.filter((s) => s.uses?.startsWith('google-github-actions/auth@'));
        expect(auth).toHaveLength(1);
        expect(Object.keys(auth[0].with ?? {}).sort()).toEqual(['service_account', 'workload_identity_provider']);
    });

    it('uses exactly the actions VM check uses, at the same pins', () => {
        const uses = (w: { jobs: Record<string, { steps: Step[] }> }) =>
            Object.values(w.jobs).flatMap((j) => j.steps.map((s) => s.uses).filter((u): u is string => !!u)).sort();
        const check = yaml.load(read('.github/workflows/vm-check.yml')) as { jobs: Record<string, { steps: Step[] }> };
        expect(uses(wf)).toEqual(uses(check));
    });

    it('reads no secret', () => {
        expect(steps.filter((s) => JSON.stringify(s).includes('secrets.')).map((s) => s.name)).toEqual([]);
    });

    it('takes one input, and it is a choice, never free text', () => {
        expect(Object.keys(inputs)).toEqual(['action']);
        expect(inputs.action.type).toBe('choice');
        expect(choices.length).toBeGreaterThan(0);
    });

    it('passes the action through the environment, never into a script line', () => {
        // `${{ inputs.x }}` inside `run:` is pasted into the shell before it
        // runs, so an input becomes code. Through `env:` it stays a value.
        expect(steps.filter((s) => (s.run ?? '').includes('${{')).map((s) => s.name)).toEqual([]);
        expect(steps.filter((s) => s.run).map((s) => s.run)).toEqual([
            'deploy/vm-apply/assert-current.sh "$ACTION"',
            'deploy/vm-apply/vm.sh "$ACTION"',
        ]);
    });
});

/** A run approved days after it was dispatched still holds that day's files. */
describe('a write whose files are no longer main’s is refused', () => {
    /** A clone of a repository whose main then takes one more commit, changing `file`. */
    function run(action: string, file: string | null, o: { unreachable?: boolean } = {}) {
        const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vm-apply-current-'));
        try {
            const origin = path.join(root, 'origin');
            const checkout = path.join(root, 'checkout');
            const git = (cwd: string, ...a: string[]) =>
                execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.test', '-c', 'commit.gpgsign=false', ...a], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
            const put = (rel: string, text: string) => {
                fs.mkdirSync(path.dirname(path.join(origin, rel)), { recursive: true });
                fs.writeFileSync(path.join(origin, rel), text);
            };
            fs.mkdirSync(origin);
            git(origin, 'init', '-q', '-b', 'main');
            for (const f of ['deploy/caddy/Caddyfile', 'prisma.config.ts', 'src/app.ts']) put(f, 'old\n');
            put('deploy/vm-apply/assert-current.sh', read('deploy/vm-apply/assert-current.sh'));
            git(origin, 'add', '-A');
            git(origin, 'commit', '-qm', 'one');
            git(root, 'clone', '-q', '--depth=1', `file://${origin}`, checkout);
            if (file) {
                put(file, 'new\n');
                git(origin, 'commit', '-qam', 'two');
            }
            const commits = [git(checkout, 'rev-parse', 'HEAD'), git(origin, 'rev-parse', 'HEAD')];
            if (o.unreachable) fs.renameSync(origin, `${origin}-gone`);
            const p = spawnSync('bash', [path.join(checkout, 'deploy/vm-apply/assert-current.sh'), action], { encoding: 'utf8' });
            return { status: p.status, out: p.stdout + p.stderr, commits };
        } finally {
            fs.rmSync(root, { recursive: true, force: true });
        }
    }

    it.each(['deploy/caddy/Caddyfile', 'prisma.config.ts'])('refuses when %s changed on main, naming both commits', (file) => {
        const r = run('caddy-apply', file);
        expect(r.status).toBe(1);
        for (const c of r.commits) expect(r.out).toContain(c);
        expect(r.out).toContain(file);
    });

    it('lets through a write when nothing it pushes changed, and every preflight', () => {
        expect(run('apply', null).status).toBe(0);
        expect(run('apply', 'src/app.ts').status).toBe(0);
        expect(run('preflight', 'deploy/caddy/Caddyfile').status).toBe(0);
        expect(run('caddy-preflight', 'deploy/caddy/Caddyfile').status).toBe(0);
    });

    it('refuses when main cannot be read', () => {
        const r = run('apply', null, { unreachable: true });
        expect(r.status).toBe(1);
        expect(r.out).toContain('UNKNOWN');
    });
});

describe('the action list is the same in the workflow and the script', () => {
    it('vm.sh accepts exactly the workflow’s choices', () => {
        const accept = code(VM_SH).filter((l) => /^\s*[a-z-]+(\s*\|\s*[a-z-]+)*\)\s*;;\s*$/.test(l));
        expect(accept).toHaveLength(1);
        const listed = accept[0].replace(/\)\s*;;\s*$/, '').split('|').map((s) => s.trim());
        expect(listed.sort()).toEqual([...choices].sort());
    });

    it('vm.sh carries out each choice, and nothing else', () => {
        expect([...dispatch().keys()].sort()).toEqual([...choices].sort());
    });
});

describe('every write is preceded by its preflight, in the same run', () => {
    const REMOTE_ACTIONS = ['retire-lab-containers', 'recreate-legacy-mcp-proving', 'retire-legacy-mcp-proving', 'retire-capacity-recorder', 'refresh-env-prod-example', 'retire-tei-embed', 'retire-tei-rerank', 'dsar-erase-preflight', 'dsar-erase', 'audit-firm-preflight', 'audit-firm', 'erp-on-preflight', 'erp-on', 'prune-images', 'postgres-refresh-preflight', 'postgres-refresh', 'audit-entity-index-preflight', 'audit-entity-index', 'continuous-backup-preflight', 'continuous-backup-on', 'continuous-backup-off', 'knowledge-backfill-preflight', 'knowledge-backfill', 'files-copy-preflight', 'files-copy', 'files-bucket-on-preflight', 'files-bucket-on', 'files-bucket-off', 'files-rows-preflight', 'files-rows', 'files-remove-local-preflight', 'files-remove-local'];
    const isPreflight = (a: string) => a === 'preflight' || a.endsWith('-preflight');

    it('a preflight action never writes', () => {
        const d = dispatch();
        // apply.sh's preflights run its `preflight` helper; a remote preflight
        // runs remote.sh, whose branch is held below. (`dsar-erase-preflight`
        // writes nothing but its stamp on the request it showed, #5940.)
        const bodies = choices.filter((a) => isPreflight(a) && !REMOTE_ACTIONS.includes(a)).map((a) => d.get(a) ?? '');
        expect(bodies.length).toBeGreaterThan(0);
        expect(bodies.filter((b) => !/^preflight(\s|$)/.test(b))).toEqual([]);
    });

    it('each apply.sh write runs the same mode as a preflight action, through preflight_then_write', () => {
        const d = dispatch();
        const writes = choices.filter((a) => !isPreflight(a) && !REMOTE_ACTIONS.includes(a));
        expect(writes.length).toBeGreaterThan(0);
        const paired = writes.map((a) => {
            const body = d.get(a) ?? '';
            const mode = body.replace(/^preflight_then_write\s*/, '');
            const sibling = a === 'apply' ? 'preflight' : `${a.replace(/-apply$/, '')}-preflight`;
            return { a, writes: body.startsWith('preflight_then_write'), sameMode: d.get(sibling) === `preflight ${mode}`.trim() };
        });
        expect(paired.filter((p) => !p.writes || !p.sameMode)).toEqual([]);
    });

    it('preflight_then_write runs the preflight, and writes only if it passed', () => {
        const body = shellFunction(VM_SH, 'preflight_then_write').split('\n').slice(1, -1).map((l) => l.trim());
        expect(body).toEqual(['env "$@" "$APPLY"', 'env "$@" CONFIRM=1 "$APPLY"']);
        // `set -e` is what makes "only if it passed" true.
        expect(code(VM_SH).filter((l) => l === 'set -euo pipefail')).toHaveLength(1);
        // And CONFIRM=1 is set nowhere else.
        expect(code(VM_SH).filter((l) => l.includes('CONFIRM=1'))).toHaveLength(1);
    });

    it('vm.sh reaches apply.sh only through the two helpers', () => {
        expect(code(VM_SH).filter((l) => l.includes('"$APPLY"'))).toHaveLength(3);
    });

    it('the remote actions run remote.sh, which has a branch for each and refuses anything else', () => {
        const d = dispatch();
        expect(REMOTE_ACTIONS.map((a) => d.get(a))).toEqual(REMOTE_ACTIONS.map(() => 'on_vm'));
        const branches = code(REMOTE_SH)
            .map((l) => /^([a-z][a-z-]*|\*)\)\s*$/.exec(l)?.[1])
            .filter((b): b is string => b !== undefined);
        expect(branches.filter((b) => b !== '*').sort()).toEqual([...REMOTE_ACTIONS].sort());
        expect(branches[branches.length - 1]).toBe('*');
    });

    it('the proving overlay is validated before it is installed', () => {
        const lines = commands(REMOTE_SH);
        const validate = lines.findIndex((l) => /compose -f docker-compose\.prod\.yml -f "\$NEW" config -q/.test(l));
        const install = lines.findIndex((l) => /^\s*mv "\$NEW" "\$OVERLAY"/.test(l));
        expect(validate).toBeGreaterThan(-1);
        expect(install).toBeGreaterThan(validate);
    });
});

describe('nothing in the runner’s environment steers apply.sh', () => {
    it('vm.sh sets or clears every variable apply.sh reads', () => {
        // Derived from apply.sh, so a new knob there fails here until vm.sh
        // decides it.
        // apply.sh and the IAP helper it sources (deploy/lib/iap.sh).
        const knobs = [...new Set([APPLY_SH, IAP_SH].flatMap((rel) => [...read(rel).matchAll(/\$\{([A-Z_]+):-/g)].map((m) => m[1])))];
        expect(knobs.length).toBeGreaterThan(5);
        const vm = commands(VM_SH);
        const unset = vm.filter((l) => /^unset\s/.test(l)).flatMap((l) => l.replace(/^unset\s+/, '').split(/\s+/));
        const assigned = vm.flatMap((l) => [...l.matchAll(/(?:^|\s)([A-Z_]+)=/g)].map((m) => m[1]));
        expect(knobs.filter((k) => !unset.includes(k) && !assigned.includes(k)).sort()).toEqual([]);
    });

    it('vm.sh always runs apply.sh in its public-log mode', () => {
        expect(code(VM_SH).filter((l) => /^export APPLY_PUBLIC_LOG=1(\s|$)/.test(l))).toHaveLength(1);
        expect(code(VM_SH).filter((l) => /APPLY_PUBLIC_LOG=(?!1)/.test(l))).toEqual([]);
    });
});

describe('the OrangeHRM lab', () => {
    const LAB_VHOSTS = ['hrm-mcp.34-140-180-255.sslip.io', 'orangehrm-lab.34-140-180-255.sslip.io'];

    it('the hostnames production may stop serving are literals in vm.sh, and no other value reaches CADDY_RETIRE_HOSTS', () => {
        // Every way bash can set it — indented, appended, exported, declared,
        // read — not only a line that starts with the assignment.
        const sets = /\bLAB_VHOSTS(\[[^\]]*\])?\+?=|\b(read|declare|typeset|local|export|readonly|mapfile|readarray)\b[^#]*\bLAB_VHOSTS\b|printf\s+-v\s*LAB_VHOSTS\b/;
        const assignments = code(VM_SH).filter((l) => sets.test(l));
        expect(assignments).toEqual([`LAB_VHOSTS="${LAB_VHOSTS.join(' ')}"`]);
        const retire = code(VM_SH).flatMap((l) => [...l.matchAll(/CADDY_RETIRE_HOSTS=[^\s]*/g)].map((m) => m[0]));
        expect([...new Set(retire)]).toEqual(['CADDY_RETIRE_HOSTS=$LAB_VHOSTS"']);
    });

    it('the repo Caddyfile no longer serves either of them', () => {
        expect(code('deploy/caddy/Caddyfile').filter((l) => LAB_VHOSTS.some((h) => l.includes(h)))).toEqual([]);
    });

    it('its containers are removed with rm --stop, naming the three services, and never with down', () => {
        const services = code(REMOTE_SH).filter((l) => /^\s*LAB_SERVICES=/.test(l)).map((l) => l.trim());
        expect(services).toEqual(['LAB_SERVICES=(orangehrm-mcp orangehrm orangehrm-db)']);
        // The lab's, tei-embed's and the proving server's (each of the last two
        // asserted with its own action below). The command `rm`, not `run`'s
        // `--rm` option, which removes only the container that `run` made.
        const rm = commands(REMOTE_SH).filter((l) => /\bcompose\b.*\srm\s/.test(l));
        expect(rm).toHaveLength(3);
        expect(rm.filter((l) => l.includes('rm --stop --force "${LAB_SERVICES[@]}"'))).toHaveLength(1);
        // `down` removes the project's networks, inflect_default first, which
        // every production container is on.
        for (const rel of [...SCRIPTS, APPLY_SH]) {
            expect(executable(rel).filter((l) => /(^|[\s;&|])down([\s;&|]|$)/.test(l))).toEqual([]);
        }
    });

    it('no volume is removed', () => {
        for (const rel of [...SCRIPTS, APPLY_SH]) {
            expect(
                executable(rel).filter((l) =>
                    /\bvolume\s+(rm|prune)\b|\bsystem\s+prune\b|\brm\b[^|;&]*\s(-v|--volumes)\b|\bdocker rm\b[^|;&]*\s-[a-z]*v/.test(l),
                ),
            ).toEqual([]);
        }
    });
});

describe('the DSAR erasure runs the one due request, with fixed arguments, preflight first (#5940)', () => {
    /** remote.sh's branch for `action`, to its `;;`, trimmed. */
    const branch = (action: string) => {
        const lines = code(REMOTE_SH);
        const start = lines.findIndex((l) => l === `${action})`);
        const end = lines.findIndex((l, i) => i > start && l.trim() === ';;');
        if (start < 0 || end < 0) throw new Error(`remote.sh has no ${action} branch`);
        return lines.slice(start + 1, end).map((l) => l.trim());
    };

    it('takes no request id: the workflow still has one input, a choice', () => {
        expect(Object.keys(inputs)).toEqual(['action']);
        expect(choices).toEqual(expect.arrayContaining(['dsar-erase-preflight', 'dsar-erase']));
    });

    it('the preflight plans and stamps, never confirms; the write checks without stamping, then confirms', () => {
        // The preflight's one write is the stamp on the request it showed
        // (third round): the plain `--due` run, and only there.
        expect(branch('dsar-erase-preflight')).toEqual(['dsar_erase_present', 'dsar_erase --due']);
        // The write's same-run preflight is `--check`, which writes nothing and
        // requires the stamp: were it the stamping plan, the write would stamp
        // whatever request is due now and then erase it — the request the
        // owner never read.
        expect(branch('dsar-erase')).toEqual(['dsar_erase_present', 'dsar_erase --due --check', 'dsar_erase --due --confirm']);
        // `--confirm` is written nowhere else in remote.sh, and the stamping
        // form (`--due` alone) only in the preflight.
        // (the audit firm's, the ERP switch's and the knowledge backfill's own `--confirm` are held with their actions, the
        // files' in files-bucket-switch.test.ts).
        expect(code(REMOTE_SH).filter((l) => l.includes('--confirm') && !l.includes('dist/files-to-bucket.mjs'))).toEqual(['    dsar_erase --due --confirm', '    audit_firm --confirm', '    erp_on --confirm', '    knowledge_backfill --confirm']);
        expect(code(REMOTE_SH).filter((l) => l.trim() === 'dsar_erase --due')).toHaveLength(1);
    });

    it('runs the bundled command in the app container, passing its fixed words through and nothing else', () => {
        const body = shellFunction(REMOTE_SH, 'dsar_erase').split('\n').slice(1, -1).map((l) => l.trim());
        expect(body).toEqual(['compose -f docker-compose.prod.yml exec -T app node dist/dsar-erase.mjs "$@" 2>&1 | dsar_lines']);
        // Every caller passes literals: no variable reaches the command line.
        const callers = code(REMOTE_SH).map((l) => l.trim()).filter((l) => /^dsar_erase\s/.test(l));
        expect(callers.length).toBe(3);
        expect(callers.filter((l) => !/^dsar_erase --due( --check| --confirm)?$/.test(l))).toEqual([]);
    });

    it('the build ships the command the actions run', () => {
        // The build call naming the bundle, comments masked and bounded to the call.
        const calls = allCallExpressionsOf(read('scripts/build-worker.mjs'), 'build').filter((c) =>
            c.includes("outfile: 'dist/dsar-erase.mjs'"),
        );
        expect(calls).toHaveLength(1);
        expect(calls[0]).toContain("entryPoints: ['scripts/dsar-erase-main.ts'],");
    });

    it('dsar_lines keeps the command\'s own lines and withholds everything else', () => {
        const SECRET = 'sekret';
        const input = [
            '[dsar-erase] request ckreq0000000000000000001 type=ERASURE status=IN_PROGRESS',
            `WARN[0000] The "PW=${SECRET}" variable is not set. Defaulting to a blank string.`,
            `Error: connect ECONNREFUSED postgres://u:${SECRET}@db/x`,
            ` [dsar-erase] an indented line is not the command's`,
            '[dsar-erase] workspaces where the subject held a membership: 2',
            '',
        ].join('\n');
        const out = execFileSync('bash', ['-c', `${shellFunction(REMOTE_SH, 'dsar_lines')}\ndsar_lines`], { input, encoding: 'utf8' });
        expect(out.split('\n').filter((l) => l.includes(SECRET))).toEqual([]);
        expect(out.split('\n').filter(Boolean)).toEqual([
            '[dsar-erase] request ckreq0000000000000000001 type=ERASURE status=IN_PROGRESS',
            '[dsar-erase] workspaces where the subject held a membership: 2',
            '  [3 line(s) withheld: this log is public]',
        ]);
    });
});

describe('the knowledge backfill reports what is missing, and queues it only on the write action', () => {
    /** remote.sh's branch for `action`, to its `;;`, trimmed. */
    const branch = (action: string) => {
        const lines = code(REMOTE_SH);
        const start = lines.findIndex((l) => l === `${action})`);
        const end = lines.findIndex((l, i) => i > start && l.trim() === ';;');
        if (start < 0 || end < 0) throw new Error(`remote.sh has no ${action} branch`);
        return lines.slice(start + 1, end).map((l) => l.trim());
    };

    it('the preflight only reports; the write reports first, then confirms', () => {
        expect(branch('knowledge-backfill-preflight')).toEqual(['knowledge_backfill']);
        expect(branch('knowledge-backfill')).toEqual(['knowledge_backfill', 'knowledge_backfill --confirm']);
    });

    it('runs the bundled command in a container of its own with --totals, passing nothing but --confirm', () => {
        const body = shellFunction(REMOTE_SH, 'knowledge_backfill').split('\n').slice(1, -1).map((l) => l.trim());
        expect(body[0]).toBe(BACKFILL_RUN);
        expect(body.slice(1).filter((l) => /\b(compose|docker)\b/.test(l))).toEqual([]);
        expect(code(REMOTE_SH).filter((l) => /\bexec\b.*\bworker\b/.test(l))).toEqual([]);
        const callers = code(REMOTE_SH).map((l) => l.trim()).filter((l) => /^knowledge_backfill(\s|$)/.test(l));
        expect(callers.sort()).toEqual(['knowledge_backfill', 'knowledge_backfill', 'knowledge_backfill --confirm']);
    });

    it('the build ships the command the actions run', () => {
        const calls = allCallExpressionsOf(read('scripts/build-worker.mjs'), 'build').filter((c) =>
            c.includes("outfile: 'dist/knowledge-backfill.mjs'"),
        );
        expect(calls).toHaveLength(1);
        expect(calls[0]).toContain("entryPoints: ['scripts/knowledge-backfill-main.ts'],");
    });

    // The filter, RUN: `rc` is its exit code, which is what stops the write.
    const filter = (lines: string[]) => {
        const r = spawnSync('bash', ['-c', `${shellFunction(REMOTE_SH, 'backfill_lines')}\nbackfill_lines`], { input: `${lines.join('\n')}\n`, encoding: 'utf8' });
        return { rc: r.status, out: r.stdout.split('\n').filter(Boolean) };
    };
    const TOTALS = '[knowledge-backfill] totals {"outcome":"PLANNED","candidates":{"policyVersions":0,"files":1}}';

    it('keeps the command\'s own lines, and withholds every other', () => {
        const SECRET = 'sekret';
        const { rc, out } = filter([
            `{"level":30,"msg":"BullMQ queue initialized","url":"redis://:${SECRET}@redis"}`,
            `WARN[0000] The "PW=${SECRET}" variable is not set. Defaulting to a blank string.`,
            TOTALS,
            ` [knowledge-backfill] an indented line is not the command's ${SECRET}`,
        ]);
        expect(rc).toBe(0);
        expect(out).toEqual([TOTALS, '  [3 line(s) withheld: this log is public]']);
    });

    it('an image older than --totals prints a line per workspace: withheld, and a failure, so no write follows', () => {
        const { rc, out } = filter(['{"tenant":"a-customer","outcome":"PLANNED"}']);
        expect(rc).not.toBe(0);
        expect(out).toEqual([
            '  [1 line(s) withheld: this log is public]',
            'no totals line: the command failed, or the worker image is older than this action',
        ]);
        // A named refusal alone is no report either.
        expect(filter(['[knowledge-backfill] REFUSED TENANT_NOT_FOUND: no live tenant matches']).rc).not.toBe(0);
    });

    // The whole function, RUN with `compose` stood in for: what it prints, and
    // that a failure stops the write that would follow it.
    const runAction = (compose: string) => {
        const script = [
            'set -euo pipefail',
            `compose() { ${compose}; }`,
            shellFunction(REMOTE_SH, 'backfill_lines'),
            shellFunction(REMOTE_SH, 'knowledge_backfill'),
            'knowledge_backfill',
            'echo WRITE-FOLLOWS',
        ].join('\n');
        const r = spawnSync('bash', ['-c', script], { encoding: 'utf8' });
        return { rc: r.status, out: r.stdout.split('\n').filter(Boolean) };
    };

    it('a killed command prints nothing itself, so the action names its exit code and no write follows', () => {
        const NO_TOTALS = 'no totals line: the command failed, or the worker image is older than this action';
        expect(runAction('return 137')).toEqual({
            rc: 1,
            out: [NO_TOTALS, 'exit code 137: the command was killed, as when its container runs out of memory'],
        });
        expect(runAction('echo "[knowledge-backfill] FAILED Error"; return 1')).toEqual({
            rc: 1,
            out: ['[knowledge-backfill] FAILED Error', NO_TOTALS, 'exit code of the command: 1'],
        });
        // A report with a refusal in it (exit 1) stops the write too.
        expect(runAction(`echo '${TOTALS}'; return 1`)).toEqual({ rc: 1, out: [TOTALS, 'exit code of the command: 1'] });
        expect(runAction(`echo '${TOTALS}'`)).toEqual({ rc: 0, out: [TOTALS, 'WRITE-FOLLOWS'] });
    });
});

describe('the Postgres image refresh recreates one container, only when the registry moved', () => {
    /** remote.sh's branch for `action`, to its LAST `;;` at branch depth, trimmed. */
    const branch = (action: string) => {
        const lines = code(REMOTE_SH);
        const start = lines.findIndex((l) => l === `${action})`);
        const end = lines.findIndex((l, i) => i > start && l === '    ;;');
        if (start < 0 || end < 0) throw new Error(`remote.sh has no ${action} branch`);
        return lines.slice(start + 1, end).map((l) => l.trim());
    };
    const composeCalls = (body: string[]) => body.filter((l) => /(^|[\s;&|(!{])compose\s/.test(l.replace(/"(?:[^"\\]|\\.)*"|'[^']*'/g, '""')));

    it('names the image the canonical compose file gives the postgres service', () => {
        const compose = yaml.load(read('deploy/docker-compose.prod.yml')) as { services: Record<string, { image?: string }> };
        const pg = code(REMOTE_SH).map((l) => /^PG_IMAGE=(\S+)$/.exec(l)?.[1]).filter(Boolean);
        expect(pg).toEqual([compose.services.postgres.image]);
        expect(code(REMOTE_SH).filter((l) => /^PG_SERVICE=/.test(l))).toEqual(['PG_SERVICE=postgres']);
    });

    it('the preflight reads and never pulls or recreates', () => {
        const body = branch('postgres-refresh-preflight');
        expect(body[0]).toBe('postgres_state');
        expect(composeCalls(body)).toEqual([]);
        expect(body.filter((l) => /\bdocker\b/.test(l))).toEqual([]);
    });

    it('the refresh reports first, stops when nothing moved, then pulls and recreates postgres alone', () => {
        const body = branch('postgres-refresh');
        expect(body.slice(0, 5)).toEqual([
            'postgres_state',
            'if [ "$PG_RUNNING" = "$PG_LATEST" ]; then',
            'echo "nothing to refresh: postgres already runs $PG_LATEST"',
            'exit 0',
            'fi',
        ]);
        expect(composeCalls(body)).toEqual([
            'compose -f docker-compose.prod.yml pull "$PG_SERVICE" 2>&1 | shape',
            'compose -f docker-compose.prod.yml up -d --no-deps "$PG_SERVICE" 2>&1 | shape',
        ]);
        // Never the whole project, never a volume.
        expect(body.filter((l) => /\bdown\b|\s-v\b|--volumes|--remove-orphans|--force-recreate/.test(l))).toEqual([]);
    });

    it('fails unless postgres is healthy afterwards on the digest it pulled', () => {
        const body = branch('postgres-refresh');
        const after = body.indexOf('echo "after:"');
        expect(after).toBeGreaterThan(body.findIndex((l) => l.includes('up -d --no-deps')));
        expect(body[after + 1]).toBe('postgres_state');
        expect(body.slice(after + 2, after + 4).map((l) => l.split(' ||')[0])).toEqual([
            '[ "$health" = healthy ]',
            '[ "$PG_RUNNING" = "$WANT" ]',
        ]);
    });
});

describe('the capacity recorder is retired through the same path it was installed by', () => {
    /** remote.sh's `retire-capacity-recorder)` branch, to its `;;`. */
    const branch = () => {
        const lines = code(REMOTE_SH);
        const start = lines.findIndex((l) => l === 'retire-capacity-recorder)');
        const end = lines.findIndex((l, i) => i > start && l.trim() === ';;');
        if (start < 0 || end < 0) throw new Error('remote.sh has no retire-capacity-recorder branch');
        return lines.slice(start + 1, end).map((l) => l.trim());
    };

    it('removes exactly the files apply.sh pushes for it, and its data directory', () => {
        // The pushed set, read from apply.sh, so the two cannot disagree.
        const pushed = read(APPLY_SH)
            .split('\n')
            .map((l) => /^\s*"\$\{SCRIPT_DIR\}\/capacity\/recorder\/[^:]+:(\/[^"]+)"\s*$/.exec(l)?.[1])
            .filter((p): p is string => p !== undefined);
        expect(pushed.length).toBe(3);
        const unit = branch().filter((l) => l.startsWith('UNIT='));
        expect(unit).toEqual(['UNIT=inflect-capacity-record']);
        const files = branch().filter((l) => l.startsWith('FILES=('));
        expect(files).toHaveLength(1);
        const listed = [...files[0].slice('FILES=('.length, -1).matchAll(/"([^"]+)"|(\S+)/g)].map((m) =>
            (m[1] ?? m[2]).replace('$UNIT', 'inflect-capacity-record'),
        );
        expect(listed.sort()).toEqual([...pushed].sort());
        expect(branch().filter((l) => /^rm\s/.test(l))).toEqual(['rm -f "${FILES[@]}"', 'rm -rf "$rows_dir"']);
        expect(branch().filter((l) => l.startsWith('rows_dir='))).toEqual(['rows_dir=/var/lib/inflect-capacity']);
    });

    it('stops and disables the timer, reloads systemd, and fails if anything is left', () => {
        const b = branch();
        expect(b.filter((l) => l.startsWith('systemctl disable --now "$UNIT.timer"'))).toHaveLength(1);
        expect(b.filter((l) => l === 'systemctl daemon-reload')).toHaveLength(1);
        expect(b[b.length - 1].startsWith('[ "$left" -eq 0 ] && [ ! -e "$rows_dir" ] ||')).toBe(true);
        // It touches no container.
        expect(b.filter((l) => /\bdocker\b/.test(l))).toEqual([]);
    });
});

describe('the scripts it runs print shape, never content', () => {
    it.each(SCRIPTS)('%s is executable', (rel) => {
        expect(fs.statSync(path.join(REPO_ROOT, rel)).mode & 0o111).not.toBe(0);
    });

    it.each([...SCRIPTS, APPLY_SH])('%s never traces its commands', (rel) => {
        expect(code(rel).filter((l) => /set\s+-[a-z]*x|set\s+-o\s+xtrace/.test(l))).toEqual([]);
    });

    it.each([...SCRIPTS, APPLY_SH])('%s never prints or diffs a live compose or env file', (rel) => {
        // Reading a live file for a hash, a key's presence or a count is fine;
        // displaying it is not. The live compose file carries inline
        // credentials, and the env files are nothing but credentials.
        // A display command, then — before any pipe — a live file.
        const displays =
            /\b(cat|less|more|head|tail|diff|sed|awk|strings|xxd|od|base64)\b[^|]*(\.env\b|\.ya?ml\b|\/opt\/inflect|REMOTE_COMPOSE|COMPOSE_BASENAME|\$OVERLAY|\$NEW\b|\$\{?BACKUP)/;
        expect(executable(rel).filter((l) => displays.test(l))).toEqual([]);
        // grep against those files answers yes/no or a count, never a line.
        expect(
            executable(rel).filter((l) => /\bgrep\b/.test(l) && /\.env\b/.test(l) && !/\bgrep\s+-[a-zA-Z]*[qc]/.test(l)),
        ).toEqual([]);
        // `docker compose config` without -q prints the RESOLVED file, every
        // interpolated secret included.
        expect(executable(rel).filter((l) => /\bconfig\b/.test(l) && /\bcompose\b/.test(l) && !/\bconfig\s+(-q|--quiet)\b/.test(l))).toEqual([]);
    });

    it('apply.sh relays every VM compose command through show', () => {
        const relayed = executable(APPLY_SH).filter((l) => /\bssh_vm\b/.test(l) && /docker compose/.test(l));
        // Two `config`, one dry run, and the one `up -d` the apply and the rollback share.
        expect(relayed.length).toBeGreaterThanOrEqual(4);
        expect(relayed.filter((l) => !/\| show compose\b/.test(l))).toEqual([]);
    });

    it('apply.sh’s show is a pass-through only when the log is not public', () => {
        const body = shellFunction(APPLY_SH, 'show').split('\n').map((l) => l.trim());
        expect(body[1]).toBe('if [ "$PUBLIC_LOG" != "1" ]; then cat; return; fi');
        expect(code(APPLY_SH).filter((l) => l.startsWith('PUBLIC_LOG='))).toEqual(['PUBLIC_LOG="${APPLY_PUBLIC_LOG:-0}"']);
    });

    it('remote.sh pipes every compose command into shape', () => {
        // `docker compose` is spelled once, inside the `compose` helper, so
        // every compose command goes through the helper's name below.
        const DEFINITION = 'compose() { docker compose --env-file .env --env-file .env.prod "$@"; }';
        const lines = commands(REMOTE_SH);
        expect(lines.filter((l) => /\bdocker\s+compose\b/.test(l)).map((l) => l.trim())).toEqual([DEFINITION]);
        // A call is the word `compose` anywhere in a command — after `if`, `!`,
        // `&&`, `$(` or nothing — outside a quoted string (an echo naming the
        // word is not a call).
        const unquoted = (l: string) => l.replace(/"(?:[^"\\]|\\.)*"|'[^']*'/g, '""');
        const calls = lines.filter((l) => l.trim() !== DEFINITION && /(^|[\s;&|(!{])compose\s/.test(unquoted(l)));
        expect(calls.length).toBe(17);
        // Seven exceptions: the DSAR erasure command (#5940), whose own lines are
        // the report and which `dsar_lines` keeps by their prefix; the audit
        // firm, the ERP switch, the knowledge backfill and the files programs, kept by
        // `audit_firm_lines`, `erp_on_lines`, `backfill_lines` and `files_lines` the same way; and two questions that print nothing at
        // all: whether the app is ready, and which store a container writes to.
        const DSAR_RUN = 'compose -f docker-compose.prod.yml exec -T app node dist/dsar-erase.mjs "$@" 2>&1 | dsar_lines';
        const FILES_RUN = 'compose -f docker-compose.prod.yml run --rm --no-deps --pull never -T --interactive=false --label com.centurylinklabs.watchtower.enable=false --entrypoint node worker "$@" 2>&1 | files_lines || {';
        const STORE_ASKED = `if compose -f docker-compose.prod.yml exec -T "$service" sh -c '[ "$STORAGE_PROVIDER" = s3 ]' </dev/null >/dev/null 2>&1; then n=$((n + 1)); fi`;
        const readiness = calls.map((l) => l.trim()).filter((l) => /^if compose -f docker-compose\.prod\.yml exec -T app node -e '[^']*api\/readyz[^']*' "\$1" >\/dev\/null 2>&1; then$/.test(l));
        expect(readiness).toHaveLength(1);
        const own = [DSAR_RUN, AUDIT_FIRM_RUN, ERP_ON_RUN, BACKFILL_RUN, FILES_RUN, STORE_ASKED, ...readiness];
        expect(calls.map((l) => l.trim()).filter((l) => own.includes(l)).sort()).toEqual([...own].sort());
        expect(calls.filter((l) => !own.includes(l.trim()) && !/\bcompose\s[^|]*2>&1 \| shape\b/.test(l))).toEqual([]);
    });

    it('remote.sh calls docker only to list, inspect named fields, remove containers and unused images, and run compose', () => {
        const remote = code(REMOTE_SH);
        const verbs = [...new Set(remote.flatMap((l) => l.match(/\bdocker\s+[a-z]+/g) ?? []).map((c) => c.split(/\s+/)[1]))];
        expect(verbs.sort()).toEqual(['buildx', 'compose', 'exec', 'image', 'images', 'inspect', 'ps', 'rm', 'system', 'volume']);
        // audit-entity-index (decision 846): one psql in the postgres container,
        // fed SQL on stdin; the SQL is a literal of this file (held below).
        expect(remote.filter((l) => /\bdocker\s+exec\b/.test(l)).map((l) => l.trim())).toEqual([
            `printf '%s;\\n' "SET statement_timeout = 0" "$1" | docker exec -i "$pg" sh -c 'psql -X -q -v ON_ERROR_STOP=1 -At -U "$POSTGRES_USER" -d "$POSTGRES_DB"'`,
        ]);
        // The Postgres refresh asks the registry for one digest, and nothing
        // else of buildx.
        expect(remote.filter((l) => /\bdocker\s+buildx\b/.test(l)).map((l) => l.trim())).toEqual([
            `PG_LATEST="$(docker buildx imagetools inspect "$PG_IMAGE" --format '{{.Manifest.Digest}}')"`,
        ]);
        // prune-images (#6178): one reference at a time, never forced and never
        // a prune, which decides by its own rules; the image list and the disk
        // report only through fixed formats.
        expect(remote.filter((l) => /\bdocker\s+image\b/.test(l)).map((l) => l.trim())).toEqual([
            'if err="$(docker image rm "$ref" 2>&1 >/dev/null)"; then',
        ]);
        expect(remote.filter((l) => /\bdocker\s+(image|images|rmi)\b[^|;&]*\s(-f|--force|prune)\b|\bimage\s+prune\b|\bdocker\s+rmi\b/.test(l))).toEqual([]);
        expect(remote.filter((l) => /\bdocker\s+images\b/.test(l)).map((l) => l.trim())).toEqual([
            `rows="$(docker images --all --no-trunc --format '{{.ID}} {{.Repository}} {{.Tag}} {{.Size}}')"`,
        ]);
        expect(remote.filter((l) => /\bdocker\s+system\b/.test(l)).map((l) => l.trim())).toEqual([
            "docker system df --format '  {{.Type}}: {{.TotalCount}} total, {{.Size}}, {{.Reclaimable}} reclaimable'",
        ]);
        const inspected = remote.flatMap((l) => [...l.matchAll(/docker inspect -f '\{\{(\.[A-Za-z.]+)\}\}'/g)].map((m) => m[1]));
        expect(remote.filter((l) => /\bdocker\s+inspect\b/.test(l)).length).toBeGreaterThan(0);
        expect(remote.filter((l) => /\bdocker\s+inspect\b/.test(l) && !/docker inspect -f '\{\{\.[A-Za-z.]+\}\}'/.test(l))).toEqual([]);
        expect([...new Set(inspected)].sort()).toEqual(['.HostConfig.Memory', '.HostConfig.NanoCpus', '.Image', '.Name', '.RepoDigests', '.State.Health.Status', '.State.Status']);
        expect(remote.filter((l) => /\bdocker\s+(volume\s+ls|ps)\b/.test(l) && !/--format '\{\{\.Name\}\}'|-aq\b/.test(l))).toEqual([]);
    });

    it('audit_psql runs only the audit-entity-index statements, each a literal (decision 846)', () => {
        const calls = code(REMOTE_SH).filter((l) => /\baudit_psql\s/.test(l) && !/^\s*audit_psql\(\)/.test(l)).map((l) => l.trim());
        const statements = calls.map((l) => /audit_psql "([^"$]+)"|audit_psql '([^'$]+)'/.exec(l)).map((m) => (m ? (m[1] ?? m[2]) : null));
        expect(statements.filter((sql) => sql === null)).toEqual([]);
        // Reads the index's state and the table's estimate; the writes build and drop that one index, CONCURRENTLY.
        expect(statements.filter((sql) => !/^SELECT /.test(sql!)).sort()).toEqual([
            'CREATE INDEX CONCURRENTLY IF NOT EXISTS "AuditLog_tenantId_entityId_createdAt_idx" ON "AuditLog" ("tenantId", "entityId", "createdAt")',
            'DROP INDEX CONCURRENTLY IF EXISTS "AuditLog_tenantId_entityId_createdAt_idx"',
        ]);
        const pre = code(REMOTE_SH).join('\n').split(/^audit-entity-index-preflight\)\s*$/m)[1]!.split(/^\s*;;\s*$/m)[0]!;
        expect(pre).not.toMatch(/CREATE|DROP/);
    });

    it('vm.sh touches nothing on the VM but its own stage directory', () => {
        const calls = code(VM_SH).filter((l) => /^\s*ssh_vm(_once)?\s/.test(l));
        expect(calls.length).toBeGreaterThan(0);
        expect(calls.filter((l) => !l.includes('vm-apply-stage'))).toEqual([]);
    });
});

/**
 * The filters, RUN. A stream carrying the shapes compose uses to quote what it
 * read from an env file goes in; nothing secret-shaped may come out, and the
 * lines an operator needs must.
 */
describe('the output filters withhold what they do not recognise', () => {
    const SECRET = 'sekret';
    const stream = [
        'DRY-RUN MODE -  Container inflect-app-1  Recreate',
        ' Container inflect-redis-1  Recreated',
        'Network inflect_default  Creating',
        `WARN[0000] The "PW=${SECRET}" variable is not set. Defaulting to a blank string.`,
        `failed to read .env.prod: line 3: unexpected character "${SECRET}" in variable name`,
        'error while interpolating services.app.environment: required variable DATA_ENCRYPTION_KEY is missing a value',
        `services.app.environment.DATABASE_URL=postgres://u:${SECRET}@db/x`,
        `Container inflect-app-1 PASSWORD=${SECRET}`,
        `ERROR: (gcloud.compute.ssh) [/usr/bin/ssh] exited with ${SECRET}`,
        '',
    ].join('\n');

    const run = (script: string, input: string) => execFileSync('bash', ['-c', script], { input, encoding: 'utf8' });

    it('apply.sh, in its public-log mode', () => {
        const fns = ['shape_compose', 'shape_diagnostics', 'shape_none', 'show'].map((n) => shellFunction(APPLY_SH, n)).join('\n');
        const out = run(`${fns}\nPUBLIC_LOG=1\nshow compose; show none <<<"${SECRET}"`, stream);
        expect(out.split('\n').filter((l) => l.includes(SECRET))).toEqual([]);
        const kept = out.split('\n').map((l) => l.trim());
        expect(kept.filter((l) => l === 'Container inflect-app-1 Recreate' || l === 'Container inflect-redis-1 Recreated')).toHaveLength(2);
        expect(kept.filter((l) => l === 'required variable DATA_ENCRYPTION_KEY')).toHaveLength(1);
        expect(kept.filter((l) => /^\[\d+ line\(s\) withheld/.test(l))).toHaveLength(2);
        // And at a terminal it is a pass-through: the operator reads it all.
        const interactive = run(`${fns}\nPUBLIC_LOG=0\nshow compose`, stream);
        expect(interactive).toBe(stream);
    });

    it('remote.sh', () => {
        const out = run(`${shellFunction(REMOTE_SH, 'shape')}\nshape`, stream);
        expect(out.split('\n').filter((l) => l.includes(SECRET))).toEqual([]);
        expect(out.split('\n').map((l) => l.trim()).filter((l) => l === 'Network inflect_default Creating')).toHaveLength(1);
    });
});

/**
 * An error line is reduced to a fixed CLASS and the name it is about, never its
 * text. Each case is a line docker compose printed — captured from compose
 * v5.6.1 against a local daemon on 2026-11-15, the first one in the shape
 * `VM apply` run 43761627105 printed for postgres — with a secret-shaped token
 * planted where a message could carry what compose read. The class must come
 * out, the line's message must not, and the token must not.
 */
describe('a withheld error line is printed as its class', () => {
    const SECRET = 'sekret';
    // [the line compose printed, the line the filter must print (trimmed)]
    const CASES: [string, string][] = [
        // `up -d --dry-run` for a service whose new image is not on the host yet.
        [`DRY-RUN MODE -  Container inflect-postgres-1 Error response from daemon: No such image: ghcr.io/x/${SECRET}:16`, 'Container inflect-postgres-1  error class: no such image'],
        [`Error response from daemon: No such image: ghcr.io/x/${SECRET}:16`, 'error class: no such image'],
        [`Image ghcr.io/rodnapamet/postgres-pgvector:no-such-tag Error manifest unknown ${SECRET}`, 'Image ghcr.io/rodnapamet/postgres-pgvector:no-such-tag  error class: manifest unknown'],
        [`Image ghcr.io/rodnapamet/nope:1 Error Head "https://ghcr.io/v2/rodnapamet/nope/manifests/${SECRET}": denied`, 'Image ghcr.io/rodnapamet/nope:1  error class: pull access denied'],
        [`Error response from daemon: pull access denied for ${SECRET}, repository does not exist or may require 'docker login'`, 'error class: pull access denied'],
        [`Container inflect-pgbouncer-1 Error dependency postgres failed to start ${SECRET}`, 'Container inflect-pgbouncer-1  error class: dependency failed to start'],
        [`dependency failed to start: container inflect-postgres-1 is unhealthy ${SECRET}`, 'container inflect-postgres-1  error class: dependency failed to start'],
        [`container inflect-postgres-1 is unhealthy ${SECRET}`, 'container inflect-postgres-1  error class: container is unhealthy'],
        [`service "migrate" didn't complete successfully: exit 3 ${SECRET}`, 'service migrate  error class: one-shot service failed'],
        [`Error response from daemon: driver failed programming external connectivity on endpoint inflect-caddy-1 (${SECRET}): Bind for 0.0.0.0:443 failed: port is already allocated`, 'error class: port is already allocated'],
        [`no such service: tei-embed`, 'service tei-embed  error class: no such service'],
        [`validating /opt/inflect/docker-compose.prod.yml.new: services.app.${SECRET} additional properties not allowed`, 'error class: invalid config'],
        [`failed to read /opt/inflect/.env.prod: line 3: unexpected character "${SECRET}" in variable name`, 'error class: invalid env file'],
        [`Error response from daemon: something compose has never said before: ${SECRET}`, 'error class: unclassified'],
    ];
    const run = (script: string, input: string) => execFileSync('bash', ['-c', script], { input, encoding: 'utf8' });
    const applyFilter = ['shape_compose', 'shape_diagnostics', 'shape_none', 'show'].map((n) => shellFunction(APPLY_SH, n)).join('\n');
    const filters: [string, (input: string) => string][] = [
        // apply.sh relays the dry run indented by four spaces (its `sed`).
        [APPLY_SH, (input) => run(`${applyFilter}\nPUBLIC_LOG=1\nsed 's/^/    /' | show compose`, input)],
        [REMOTE_SH, (input) => run(`${shellFunction(REMOTE_SH, 'shape')}\nshape`, input)],
    ];

    describe.each(filters)('%s', (_rel, filter) => {
        it.each(CASES)('%s', (line, want) => {
            const out = filter(`${line}\n`).split('\n').map((l) => l.trim()).filter(Boolean);
            expect(out).toEqual([want]);
            expect(out.join('\n')).not.toContain(SECRET);
        });

        it('leaves every resource line, a missing variable and a non-error line as they were', () => {
            const out = filter(
                [
                    'Container inflect-redis-1 Running',
                    'Image ghcr.io/rodnapamet/postgres-pgvector:16-alpine Pulled',
                    'required variable DATA_ENCRYPTION_KEY is missing a value',
                    `WARN[0000] The "PW=${SECRET}" variable is not set. Defaulting to a blank string.`,
                    '',
                ].join('\n'),
            )
                .split('\n')
                .map((l) => l.trim())
                .filter(Boolean);
            expect(out).toEqual([
                'Container inflect-redis-1 Running',
                'Image ghcr.io/rodnapamet/postgres-pgvector:16-alpine Pulled',
                'required variable DATA_ENCRYPTION_KEY',
                '[1 line(s) withheld: this log is public]',
            ]);
        });
    });

    it('apply.sh and remote.sh classify with the same two functions', () => {
        const fn = (rel: string, name: string) => {
            const lines = shellFunction(rel, rel === APPLY_SH ? 'shape_compose' : 'shape').split('\n');
            const start = lines.findIndex((l) => l.trim().startsWith(`function ${name}(`));
            expect(start).toBeGreaterThan(0);
            const end = lines.findIndex((l, i) => i > start && l === lines[start].replace(/function.*/, '}'));
            return lines.slice(start, end + 1).join('\n');
        };
        for (const name of ['error_class', 'error_subject']) {
            expect(fn(APPLY_SH, name)).toBe(fn(REMOTE_SH, name));
        }
    });

    it('a name is taken only from a resource token or a known message position, in a narrow character set', () => {
        const lines = shellFunction(APPLY_SH, 'shape_compose').split('\n').map((l) => l.trim());
        const start = lines.findIndex((l) => l.startsWith('function error_subject('));
        const end = lines.findIndex((l, i) => i > start && l === '}');
        const returns = lines.slice(start + 1, end).filter((l) => /\breturn\b/.test(l) && l !== 'return ""');
        // One resource token, its name in the resource lines' character set…
        const RESOURCE = /^if \(\$i ~ \/\^\(Container\|Network\|Volume\|Image\)\$\/ && \$\(i \+ 1\) ~ \/\^\[A-Za-z0-9\._\\\/:@-\]\+\$\/\) return \$i " " \$\(i \+ 1\)$/;
        // …or a fixed phrase whose name part is [A-Za-z0-9._-]+, returned as one word.
        const PHRASE = /^if \(match\(l, \/[a-z :"]*\[A-Za-z0-9\._-\]\+[a-z :"]*\/\)\) \{ split\(substr\(l, RSTART, RLENGTH\), w, "(?:[^"\\]|\\.)*"\); return "(container|service) " w\[\d\] \}$/;
        expect(returns.length).toBe(6);
        expect(returns.filter((l) => !RESOURCE.test(l) && !PHRASE.test(l))).toEqual([]);
        expect(returns.filter((l) => RESOURCE.test(l))).toHaveLength(1);
    });

    /**
     * The dry run's own block, RUN with its ssh replaced by the captured
     * stream: a `no such image` adds the note that it is the simulation's,
     * and an image the registry refused does not.
     */
    describe('apply.sh’s dry-run step', () => {
        const block = () => {
            const lines = read(APPLY_SH).split('\n');
            const start = lines.findIndex((l) => l.startsWith('log "simulating the apply (docker compose up -d --dry-run)"'));
            const end = lines.findIndex((l, i) => i > start && l === 'fi');
            expect(start).toBeGreaterThan(0);
            return lines.slice(start, end + 1).join('\n');
        };
        const dryRun = (stream: string) => {
            // The captured stream arrives on stdin, so no temporary file and
            // no path is spliced into the shell text.
            const script = [
                applyFilter,
                'PUBLIC_LOG=1 REMOTE_DIR=/x ENV_ARGS= STAGED=/x/s.yml',
                'log() { printf "[apply] %s\\n" "$*"; }; warn() { printf "WARN %s\\n" "$*"; }',
                // The remote command's own `| sed` runs on the VM; here stdin
                // stands for what came back.
                "ssh_vm() { sed 's/^/    /'; }",
                block(),
            ].join('\n');
            return run(script, stream).split('\n').map((l) => l.trim());
        };
        const NOTE = /^\[apply\]\s+note: 'no such image' under --dry-run is the simulation/;

        it('notes that a new image’s `no such image` is the simulation’s', () => {
            const out = dryRun(
                [
                    ' Image ghcr.io/rodnapamet/postgres-pgvector:16-alpine Pulling ',
                    ' Image ghcr.io/rodnapamet/postgres-pgvector:16-alpine Pulled ',
                    ' Container inflect-postgres-1 Recreate ',
                    ` Container inflect-postgres-1 Error response from daemon: No such image: ${SECRET} `,
                    `Error response from daemon: No such image: ${SECRET}`,
                    '',
                ].join('\n'),
            );
            expect(out).toContain('Container inflect-postgres-1  error class: no such image');
            expect(out.filter((l) => NOTE.test(l))).toHaveLength(1);
            expect(out.filter((l) => l.includes(SECRET))).toEqual([]);
        });

        it('adds no note when the registry refused the image', () => {
            const out = dryRun(
                [
                    ' Image ghcr.io/rodnapamet/nope:1 Pulling ',
                    ' Image ghcr.io/rodnapamet/nope:1 Error manifest unknown',
                    'Error response from daemon: manifest unknown',
                    '',
                ].join('\n'),
            );
            expect(out).toContain('Image ghcr.io/rodnapamet/nope:1  error class: manifest unknown');
            expect(out.filter((l) => NOTE.test(l))).toEqual([]);
        });
    });
});

/**
 * A runner has no gcloud ssh key, so its first `gcloud compute ssh` makes one,
 * and ssh-keygen prints its banner and randomart on STDOUT — into whatever the
 * first `$(ssh_vm …)` captures. apply.sh is RUN here against a fake VM (a
 * directory) through a fake `gcloud` that behaves that way, from an empty HOME.
 */
describe('apply.sh on a runner with no ssh key', () => {
    it('makes the key with a throwaway ssh whose stdout is discarded, before any mode reaches the VM', () => {
        const body = shellFunction(APPLY_SH, 'ssh_key_ready').split('\n').map((l) => l.trim());
        expect(body.filter((l) => /^ssh_vm\b/.test(l))).toEqual(['ssh_vm true >/dev/null']);
        const lines = code(APPLY_SH);
        const call = lines.findIndex((l) => l.trim() === 'ssh_key_ready');
        expect(lines.filter((l) => l.trim() === 'ssh_key_ready')).toHaveLength(1);
        expect(lines[call - 1].trim()).toBe('if [ "${DRY_RUN:-0}" != "1" ]; then');
        // Before the first mode, and before any top-level read of the VM.
        const firstMode = lines.findIndex((l) => /^if \[ "\$\{(CADDY_ONLY|HOST_CONFIG_ONLY|ROLLBACK):-0\}" = "1" \]/.test(l));
        const firstTopLevelSsh = lines.findIndex((l) => /^[A-Z_]+="\$\(ssh_vm\s|^ssh_vm\s|^if ! ssh_vm\s/.test(l));
        expect(call).toBeGreaterThan(-1);
        expect(call).toBeLessThan(firstMode);
        expect(call).toBeLessThan(firstTopLevelSsh);
    });

    const ROLLBACK_ENV = { ROLLBACK: '1', APPLY_PUBLIC_LOG: '1' };
    const BANNER = ['Generating public/private rsa key pair.', '+---[RSA 3072]----+', '|   .o+=.  E      |'];

    /** A fake VM with these compose backups (timestamp → content) and live content. */
    function fakeVm(backups: Record<string, string>, live: string) {
        const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vm-apply-rollback-'));
        const bin = path.join(root, 'bin');
        const vm = path.join(root, 'vm');
        const home = path.join(root, 'home');
        for (const d of [bin, vm, home]) fs.mkdirSync(d);
        const exe = (name: string, src: string) => fs.writeFileSync(path.join(bin, name), src, { mode: 0o755 });
        exe(
            'gcloud',
            [
                '#!/usr/bin/env bash',
                'cmd=""; while [ $# -gt 0 ]; do [ "$1" = "--command" ] && { cmd="$2"; shift; }; shift; done',
                'if [ ! -f "$HOME/.ssh/google_compute_engine" ]; then',
                '  mkdir -p "$HOME/.ssh" && : > "$HOME/.ssh/google_compute_engine"',
                ...BANNER.map((l) => `  echo '${l}'`),
                'fi',
                'exec bash -c "$cmd"',
                '',
            ].join('\n'),
        );
        exe('sudo', '#!/usr/bin/env bash\nexec "$@"\n');
        exe('docker', '#!/usr/bin/env bash\nexit 0\n');
        fs.writeFileSync(path.join(vm, 'docker-compose.prod.yml'), live);
        for (const [ts, content] of Object.entries(backups)) {
            fs.writeFileSync(path.join(vm, `docker-compose.prod.yml.bak.${ts}`), content);
        }
        const run = () => {
            try {
                const out = execFileSync('bash', [path.join(REPO_ROOT, APPLY_SH)], {
                    env: { NODE_ENV: 'test', PATH: `${bin}:/usr/bin:/bin`, HOME: home, REMOTE_DIR: vm, ...ROLLBACK_ENV },
                    encoding: 'utf8',
                    stdio: ['ignore', 'pipe', 'pipe'],
                });
                return { status: 0, out };
            } catch (e) {
                const x = e as { status: number; stdout: string; stderr: string };
                return { status: x.status, out: `${x.stdout}${x.stderr}` };
            }
        };
        return { dir: vm, run, cleanup: () => fs.rmSync(root, { recursive: true, force: true }) };
    }

    it('rollback-preflight names the newest backup that differs from the live file, skipping identical newer ones', () => {
        // The C1 apply backed up the pre-C1 file; a retried apply then backed
        // up the C1 file itself, which is the live file.
        const vm = fakeVm({ '20261101-000000': 'older\n', '20261112-090000': 'pre-C1\n', '20261112-100000': 'C1\n', '20261112-110000': 'C1\n' }, 'C1\n');
        try {
            const r = vm.run();
            expect(r.status).toBe(0);
            const named = r.out.split('\n').filter((l) => / backup {2}docker-compose\.prod\.yml\.bak\./.test(l));
            expect(named).toHaveLength(1);
            expect(named[0]).toContain('docker-compose.prod.yml.bak.20261112-090000 ');
            expect(r.out).toContain('skipped 2 newer backup(s)');
            // ssh-keygen's banner reached no captured value, and no log line.
            expect(r.out.split('\n').filter((l) => BANNER.some((b) => l.includes(b)))).toEqual([]);
        } finally {
            vm.cleanup();
        }
    });

    it('refuses a compose file from before the files bucket, once the bucket was turned on', () => {
        // Its containers would have no bucket, and every file kept there would be unreadable.
        const refused = fakeVm({ '20261112-090000': 'before\n' }, 'now\n');
        const allowed = fakeVm({ '20261112-090000': 'reads .env.file-store\n' }, 'now\n');
        try {
            for (const vm of [refused, allowed]) fs.writeFileSync(path.join(vm.dir, '.env.file-store'), 'STORAGE_PROVIDER=s3\n');
            const r = refused.run();
            expect(r.status).toBe(1);
            expect(r.out).toContain('older than the files bucket');
            expect(allowed.run().status).toBe(0);
        } finally {
            refused.cleanup();
            allowed.cleanup();
        }
    });

    it('refuses when every backup is the live file', () => {
        const vm = fakeVm({ '20261112-100000': 'C1\n', '20261112-110000': 'C1\n' }, 'C1\n');
        try {
            const r = vm.run();
            expect(r.status).toBe(2);
            expect(r.out).toContain('every backup (2) IS the live file');
        } finally {
            vm.cleanup();
        }
    });
});

/**
 * A dropped IAP connection is retried, and never read as an answer
 * (owner decision 2026-11-14).
 *
 * ssh exits 255 when its CONNECTION fails; a remote command's status is
 * relayed as itself. Two VM apply runs read a dropped connection as a verdict:
 * 43604116595 refused an unchanged, already-validated Caddyfile as "caddy
 * rejected it", and 43605285337 reported an existing unit file as "absent".
 * apply.sh is RUN here in its CADDY_ONLY and HOST_CONFIG_ONLY preflights
 * against a fake VM (a directory, and a fake caddy container) through a fake
 * `gcloud` that drops chosen calls: before the command runs, or after it ran
 * and only the answer was lost.
 */
describe('apply.sh over an IAP connection that drops', () => {
    type Drop = { match: string; times: number | 'always'; when?: 'before' | 'after' };

    function fakeVm(opts: { drop?: Drop; caddyRejects?: boolean } = {}) {
        const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vm-apply-iap-'));
        const bin = path.join(root, 'bin');
        const vm = path.join(root, 'vm');
        const container = path.join(root, 'container');
        const home = path.join(root, 'home');
        for (const d of [bin, vm, container, home, path.join(home, '.ssh'), path.join(vm, 'caddy'), path.join(container, 'etc/caddy'), path.join(container, 'tmp')]) {
            fs.mkdirSync(d, { recursive: true });
        }
        fs.writeFileSync(path.join(home, '.ssh/google_compute_engine'), '');
        const caddyfile = read('deploy/caddy/Caddyfile');
        fs.writeFileSync(path.join(vm, 'caddy/Caddyfile'), caddyfile);
        fs.writeFileSync(path.join(container, 'etc/caddy/Caddyfile'), caddyfile);
        const calls = path.join(root, 'calls');
        const exe = (name: string, src: string) => fs.writeFileSync(path.join(bin, name), src, { mode: 0o755 });
        exe(
            'gcloud',
            [
                '#!/usr/bin/env bash',
                'kind="$2"; cmd=""; args=(); skip=0',
                'for a in "$@"; do',
                '  if [ $skip = 1 ]; then skip=0; continue; fi',
                '  case "$a" in --zone|--command) skip=1 ;; --*|compute|ssh|scp) ;; *) args+=("$a") ;; esac',
                'done',
                'while [ $# -gt 0 ]; do [ "$1" = "--command" ] && { cmd="$2"; shift; }; shift; done',
                'if [ "$kind" = scp ]; then line="scp ${args[*]}"; else line="ssh $(printf %s "$cmd" | tr "\\n" " ")"; fi',
                'printf "%s\\n" "$line" >> "$FAKE_CALLS"',
                'run() {',
                '  if [ "$kind" = scp ]; then n=${#args[@]}; dest="${args[$((n-1))]}"; cp "${args[@]:0:$((n-1))}" "${dest#*:}"; else bash -c "$cmd"; fi',
                '}',
                'if [ -n "${FAKE_DROP_MATCH:-}" ] && printf "%s" "$line" | grep -qE -- "$FAKE_DROP_MATCH"; then',
                '  n=$(cat "$FAKE_DROP_COUNT" 2>/dev/null || echo 0)',
                '  if [ "$FAKE_DROPS" = always ] || [ "$n" -lt "$FAKE_DROPS" ]; then',
                '    echo $((n + 1)) > "$FAKE_DROP_COUNT"',
                '    if [ "$FAKE_DROP_WHEN" = after ]; then run >/dev/null 2>&1; fi',
                '    echo "ERROR: (gcloud.compute.$kind) [/usr/bin/$kind] exited with return code [255]." >&2',
                '    exit 255',
                '  fi',
                'fi',
                'run',
                '',
            ].join('\n'),
        );
        exe('sudo', '#!/usr/bin/env bash\ncase "$*" in "test -x /opt/google-cloud-ops-agent/"*) exit 0 ;; esac\ncase "$1" in /opt/google-cloud-ops-agent/*) echo "Valid configuration"; exit 0 ;; esac\nexec "$@"\n');
        // The caddy container: `docker cp` into it, `docker exec` runs there.
        exe(
            'docker',
            [
                '#!/usr/bin/env bash',
                'name() { [ "$1" = inflect-caddy-1 ] || { echo "Error response from daemon: No such container: $1" >&2; exit 1; }; }',
                'case "$1" in',
                '  cp) name "${3%%:*}"; exec cp "$2" "$FAKE_CONTAINER${3#*:}" ;;',
                '  exec) name "$2"; shift 2; [ "$1" = rm ] && exec rm -f "$FAKE_CONTAINER${!#}"; exec "$@" ;;',
                'esac',
                'exit 0',
                '',
            ].join('\n'),
        );
        exe(
            'caddy',
            [
                '#!/usr/bin/env bash',
                'sub="$1"; shift; cfg=""',
                'while [ $# -gt 0 ]; do [ "$1" = --config ] && { cfg="$2"; shift; }; shift; done',
                'f="$FAKE_CONTAINER$cfg"',
                'case "$sub" in',
                '  validate)',
                '    [ -f "$f" ] || { echo "Error: open $cfg: no such file or directory"; exit 1; }',
                '    if [ -n "${FAKE_CADDY_REJECTS:-}" ]; then echo "Error: adapting config using caddyfile: $cfg:3: unrecognized directive: bogus"; exit 1; fi',
                '    echo "Valid configuration" ;;',
                '  adapt) grep -oE "[a-z0-9.-]+\\.(bg|io)" "$f" | sort -u | sed "s/.*/\\"&\\"/" ;;',
                'esac',
                '',
            ].join('\n'),
        );
        // Without its own, the script asks this machine's nslookup, and the answer
        // is the real record of a host on DNS_PENDING: green until the day the
        // owner adds it. busybox 1.36's words for a name that does not exist.
        const nx = "printf \"** server can't find %s: NXDOMAIN\\n\\n\" \"$1\"";
        exe('nslookup', `#!/usr/bin/env bash\nprintf 'Server:\\t\\t127.0.0.11\\nAddress:\\t127.0.0.11:53\\n\\n'\n${nx}\n${nx}\n`);
        const run = (mode: Record<string, string>, script?: string) => {
            // Typed with NODE_ENV: the repo's ProcessEnv type requires it.
            const env: NodeJS.ProcessEnv = {
                NODE_ENV: 'test',
                PATH: `${bin}:/usr/bin:/bin`,
                HOME: home,
                REMOTE_DIR: vm,
                APPLY_PUBLIC_LOG: '1',
                IAP_BACKOFF_SECONDS: '0',
                FAKE_CALLS: calls,
                FAKE_CONTAINER: container,
                FAKE_DROP_COUNT: path.join(root, 'drops'),
                ...mode,
            };
            if (opts.drop) {
                env.FAKE_DROP_MATCH = opts.drop.match;
                env.FAKE_DROPS = String(opts.drop.times);
                env.FAKE_DROP_WHEN = opts.drop.when ?? 'before';
            }
            if (opts.caddyRejects) env.FAKE_CADDY_REJECTS = '1';
            // stdout AND stderr whatever the status: the retry notes are on stderr.
            const argv = script === undefined ? [path.join(REPO_ROOT, APPLY_SH)] : ['-c', script];
            const p = spawnSync('bash', argv, { env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
            const status = p.status;
            const out = `${p.stdout}${p.stderr}`;
            const lines = out.split('\n').map((l) => l.replace(/\x1b\[[0-9;]*m/g, '').replace(/^\[apply\]( ERROR:)?\s*/, '').trim());
            const made = fs.existsSync(calls) ? fs.readFileSync(calls, 'utf8').split('\n').filter(Boolean) : [];
            return { status, lines, calls: made };
        };
        return { run, vm, cleanup: () => fs.rmSync(root, { recursive: true, force: true }) };
    }

    const CADDY = { CADDY_ONLY: '1' };
    const VALIDATE = 'caddy validate';
    const startsWith = (lines: string[], prefix: string) => lines.filter((l) => l.startsWith(prefix));

    it('with no drop, the Caddyfile preflight passes (the control for every case below)', () => {
        const vm = fakeVm();
        try {
            const r = vm.run(CADDY);
            expect(r.status).toBe(0);
            expect(startsWith(r.lines, 'unchanged ')).toHaveLength(1);
            expect(startsWith(r.lines, 'config OK')).toHaveLength(1);
            expect(startsWith(r.lines, 'PREFLIGHT ONLY')).toHaveLength(1);
            expect(startsWith(r.lines, '[iap]')).toEqual([]);
        } finally {
            vm.cleanup();
        }
    });

    it.each(['before', 'after'] as const)('a validation whose connection drops once (%s it ran) is retried, and passes', (when) => {
        const vm = fakeVm({ drop: { match: VALIDATE, times: 1, when } });
        try {
            const r = vm.run(CADDY);
            expect(r.status).toBe(0);
            expect(r.calls.filter((c) => c.includes(VALIDATE))).toHaveLength(2);
            expect(startsWith(r.lines, '[iap] ssh to the VM failed (exit 255), attempt 1 of 3')).toHaveLength(1);
            expect(startsWith(r.lines, 'config OK')).toHaveLength(1);
            expect(r.lines.filter((l) => l.includes('caddy rejected it'))).toEqual([]);
        } finally {
            vm.cleanup();
        }
    });

    it('a hash read whose connection drops once is retried, and reads the real hash', () => {
        const vm = fakeVm({ drop: { match: 'sha256sum', times: 1 } });
        try {
            const r = vm.run(CADDY);
            expect(r.status).toBe(0);
            expect(startsWith(r.lines, 'unchanged ')).toHaveLength(1);
            expect(startsWith(r.lines, 'WOULD CREATE')).toEqual([]);
        } finally {
            vm.cleanup();
        }
    });

    it('a move whose answer is lost is not repeated into a failure: place_staged is idempotent', () => {
        // The move ran, the connection dropped before its answer: the retry
        // finds no staged file, and the target already holds the pushed bytes.
        const vm = fakeVm({ drop: { match: 'sudo mv ', times: 1, when: 'after' } });
        try {
            const staged = path.join(vm.vm, 'staged');
            const target = path.join(vm.vm, 'target');
            fs.writeFileSync(staged, 'pushed\n');
            fs.writeFileSync(target, 'old\n');
            const want = execFileSync('sha256sum', [staged], { encoding: 'utf8' }).split(' ')[0];
            // A one-line function is its own line; place_staged closes in column 0.
            const oneLine = (n: string) => read(APPLY_SH).split('\n').filter((l) => l.startsWith(`${n}() {`) && l.trimEnd().endsWith('}'));
            const fns = [...['first_sha', 'err', 'ssh_vm'].flatMap(oneLine), shellFunction(APPLY_SH, 'place_staged')].join('\n');
            const script = [
                'set -euo pipefail',
                'VM_NAME=vm VM_ZONE=z QUIET_FLAG=--quiet',
                `. '${path.join(REPO_ROOT, IAP_SH)}'`,
                fns,
                `place_staged '${staged}' '${target}' '${want}' && echo PLACED`,
            ].join('\n');
            const r = vm.run({}, script);
            expect(r.status).toBe(0);
            expect(r.calls.filter((c) => c.includes('sudo mv '))).toHaveLength(2);
            expect(r.lines.filter((l) => l === 'PLACED')).toHaveLength(1);
            expect(fs.readFileSync(target, 'utf8')).toBe('pushed\n');
            expect(fs.existsSync(staged)).toBe(false);
        } finally {
            vm.cleanup();
        }
    });

    it('a copy that fails once is retried', () => {
        const vm = fakeVm({ drop: { match: '^scp .*Caddyfile\\.validate', times: 1 } });
        try {
            const r = vm.run(CADDY);
            expect(r.status).toBe(0);
            expect(r.calls.filter((c) => /^scp .*Caddyfile\.validate/.test(c))).toHaveLength(2);
            expect(startsWith(r.lines, '[iap] scp to the VM failed (exit 255), attempt 1 of 3')).toHaveLength(1);
        } finally {
            vm.cleanup();
        }
    });

    it('a validation that never connects stops the run as unreachable, never as "caddy rejected it"', () => {
        const vm = fakeVm({ drop: { match: VALIDATE, times: 'always' } });
        try {
            const r = vm.run(CADDY);
            expect(r.status).toBe(1);
            expect(r.calls.filter((c) => c.includes(VALIDATE))).toHaveLength(3);
            expect(startsWith(r.lines, '[iap] ERROR: could not reach the VM over IAP (ssh exit 255 after 3 attempts).')).toHaveLength(1);
            expect(r.lines.filter((l) => /rejected|NOT valid|config OK|PREFLIGHT ONLY/.test(l))).toEqual([]);
        } finally {
            vm.cleanup();
        }
    });

    it('a hash read that never connects stops the run, never reporting the file absent (run 43605285337)', () => {
        const vm = fakeVm({ drop: { match: 'sha256sum', times: 'always' } });
        try {
            for (const mode of [CADDY, { HOST_CONFIG_ONLY: '1' }]) {
                const r = vm.run(mode);
                expect(r.status).toBe(1);
                expect(startsWith(r.lines, '[iap] ERROR: could not reach the VM over IAP (ssh exit 255 after 3 attempts).')).toHaveLength(1);
                expect(r.lines.filter((l) => /WOULD CREATE|absent|WOULD CHANGE|unchanged /.test(l))).toEqual([]);
            }
        } finally {
            vm.cleanup();
        }
    });

    it('caddy rejecting the file is a verdict: not retried, and reported as a rejection', () => {
        const vm = fakeVm({ caddyRejects: true });
        try {
            const r = vm.run(CADDY);
            expect(r.status).toBe(1);
            expect(r.calls.filter((c) => c.includes(VALIDATE))).toHaveLength(1);
            expect(startsWith(r.lines, 'the repo Caddyfile is NOT valid — caddy rejected it.')).toHaveLength(1);
            expect(r.lines.filter((l) => l.includes('unrecognized directive'))).toHaveLength(1);
            expect(startsWith(r.lines, '[iap]')).toEqual([]);
        } finally {
            vm.cleanup();
        }
    });

    it('a validation that fails before caddy runs is not retried, and is not reported as a rejection', () => {
        // docker cp exits 1 when the container is gone: a real remote failure,
        // so no retry — and no `caddy-validate-exit` line, so no verdict.
        const vm = fakeVm();
        try {
            const r = vm.run({ ...CADDY, CADDY_CONTAINER: 'no-such-container' });
            expect(r.status).toBe(1);
            expect(r.calls.filter((c) => c.includes(VALIDATE))).toHaveLength(1);
            expect(startsWith(r.lines, 'caddy validate did not run in no-such-container (exit 1). This is NOT a')).toHaveLength(1);
            expect(r.lines.filter((l) => /rejected|NOT valid/.test(l))).toEqual([]);
            expect(startsWith(r.lines, '[iap]')).toEqual([]);
        } finally {
            vm.cleanup();
        }
    });
});

describe('check-drift.sh over an IAP connection that never connects', () => {
    it('exits 2, UNKNOWN, and reports no drift', () => {
        const root = fs.mkdtempSync(path.join(os.tmpdir(), 'drift-iap-'));
        try {
            const bin = path.join(root, 'bin');
            fs.mkdirSync(bin);
            fs.writeFileSync(path.join(bin, 'gcloud'), '#!/usr/bin/env bash\necho x >> "$FAKE_CALLS"\nexit 255\n', { mode: 0o755 });
            let status = 0;
            let out = '';
            try {
                execFileSync('bash', [path.join(REPO_ROOT, 'deploy/check-drift.sh')], {
                    env: { NODE_ENV: 'test', PATH: `${bin}:/usr/bin:/bin`, HOME: root, IAP_BACKOFF_SECONDS: '0', FAKE_CALLS: path.join(root, 'calls') },
                    encoding: 'utf8',
                    stdio: ['ignore', 'pipe', 'pipe'],
                });
            } catch (e) {
                const x = e as { status: number; stdout: string; stderr: string };
                status = x.status;
                out = `${x.stdout}${x.stderr}`;
            }
            expect(status).toBe(2);
            expect(fs.readFileSync(path.join(root, 'calls'), 'utf8').split('\n').filter(Boolean)).toHaveLength(3);
            expect(out.split('\n').filter((l) => l.startsWith('[iap] ERROR: could not reach the VM over IAP (ssh exit 255 after 3 attempts).'))).toHaveLength(1);
            expect(out.split('\n').filter((l) => /DRIFT|in sync/.test(l))).toEqual([]);
        } finally {
            fs.rmSync(root, { recursive: true, force: true });
        }
    });
});

describe('every call to the VM goes through deploy/lib/iap.sh', () => {
    const DEPLOY_SCRIPTS = [APPLY_SH, 'deploy/check-drift.sh', VM_SH, 'deploy/vm-check/vm.sh', 'deploy/capacity/vm.sh', 'deploy/harness-scanner/vm.sh'];

    it.each(DEPLOY_SCRIPTS)('%s sources it and runs gcloud ssh/scp only inside iap_retry or iap_once', (rel) => {
        const lines = executable(rel).filter((l) => !/^\s*(ROLLBACK|echo)\b/.test(l) && !/^\s*\[ -n "\$f" \] && err /.test(l));
        expect(lines.filter((l) => /^\. "\$\{?(SCRIPT_DIR|HERE)\}?\/(\.\.\/)?lib\/iap\.sh"$/.test(l.trim()))).toHaveLength(1);
        const gcloud = lines.filter((l) => /\bgcloud compute (ssh|scp)\b/.test(l));
        expect(gcloud.length).toBeGreaterThan(0);
        expect(gcloud.filter((l) => !/\biap_(retry|once)\b/.test(l))).toEqual([]);
    });

    it('a remote.sh action that writes is attempted once, never retried', () => {
        for (const rel of [VM_SH, 'deploy/harness-scanner/vm.sh']) {
            const runs = code(rel).filter((l) => /remote\.sh/.test(l) && /sudo bash/.test(l));
            expect(runs).toHaveLength(1);
            expect(runs[0].trim().startsWith('ssh_vm_once ')).toBe(true);
        }
    });
});

/**
 * `refresh-env-prod-example` (#5308): the VM keeps a copy of the PUBLIC template
 * `deploy/.env.prod.example`, and check-drift.sh trusts that copy only while it
 * is byte-identical to the repository's. The action replaces that one file and
 * nothing else. Its remote.sh branch is RUN here in a scratch directory standing
 * in for /opt/inflect, with `install` replaced by a copy (a runner is not root,
 * so `-o root` would fail); the flags it passes are asserted separately.
 */
describe('refresh-env-prod-example replaces the VM copy of the public template, and nothing else', () => {
    const ACTION = 'refresh-env-prod-example';
    const FILE = '.env.prod.example';
    const SECRET = 'sekret';

    /** remote.sh's branch for the action, to its `;;`, comments dropped. */
    const branch = () => {
        const lines = code(REMOTE_SH);
        const start = lines.findIndex((l) => l === `${ACTION})`);
        const end = lines.findIndex((l, i) => i > start && l.trim() === ';;');
        if (start < 0 || end < 0) throw new Error(`remote.sh has no ${ACTION} branch`);
        return lines.slice(start + 1, end);
    };

    function runBranch(live: { content?: string; symlinkTo?: string }) {
        const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vm-apply-refresh-'));
        const dir = path.join(root, 'opt-inflect');
        const stage = path.join(root, 'stage');
        fs.mkdirSync(dir);
        fs.mkdirSync(stage);
        const repoCopy = read(`deploy/${FILE}`);
        fs.writeFileSync(path.join(stage, FILE), repoCopy);
        if (live.content !== undefined) fs.writeFileSync(path.join(dir, FILE), live.content, { mode: 0o644 });
        if (live.symlinkTo !== undefined) fs.symlinkSync(live.symlinkTo, path.join(dir, FILE));
        const script = [
            'set -euo pipefail',
            `cd '${dir}'`,
            `STAGE='${stage}'`,
            'TS=20261114-120000',
            'install() { local n=$#; cp "${@:n-1:1}" "${@:n:1}"; chmod 644 "${@:n:1}"; }',
            ...branch(),
        ].join('\n');
        let status = 0;
        let out = '';
        try {
            out = execFileSync('bash', ['-c', script], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
        } catch (e) {
            const x = e as { status: number; stdout: string; stderr: string };
            status = x.status;
            out = `${x.stdout}${x.stderr}`;
        }
        const entries = fs.readdirSync(dir).sort();
        const liveNow = fs.existsSync(path.join(dir, FILE)) ? fs.readFileSync(path.join(dir, FILE), 'utf8') : undefined;
        return { status, out, entries, liveNow, repoCopy, dir, cleanup: () => fs.rmSync(root, { recursive: true, force: true }) };
    }

    it('vm.sh stages exactly the repo template for it, and remote.sh installs it 0644 root:root', () => {
        const staged = code(VM_SH).filter((l) => /files\+=\(/.test(l)).map((l) => l.trim());
        expect(staged).toEqual([
            'files+=("$HERE/../docker-compose.legacy-mcp-proving.yml")',
            'files+=("$HERE/../.env.prod.example")',
            // Only for its own three actions: tests/guards/continuous-backup.test.ts.
            'files+=("$HERE/../continuous-backup/continuous-backup.sh" "$HERE/../continuous-backup/"*.service "$HERE/../continuous-backup/"*.timer)',
        ]);
        const installs = branch().filter((l) => /^\s*install\s/.test(l)).map((l) => l.trim());
        expect(installs).toEqual(['install -m 0644 -o root -g root "$STAGE/$FILE" "$NEW"']);
        expect(branch().filter((l) => l.trim().startsWith('FILE=')).map((l) => l.trim())).toEqual(['FILE=.env.prod.example']);
    });

    it('installs the repo copy when the VM has none, and keeps no backup', () => {
        const r = runBranch({});
        try {
            expect(r.status).toBe(0);
            expect(r.liveNow).toBe(r.repoCopy);
            expect(r.entries).toEqual([FILE]);
            expect(r.out.split('\n')).toContain('live copy: absent');
        } finally {
            r.cleanup();
        }
    });

    it('replaces a differing copy, keeping the old one root-only, and prints hashes rather than content', () => {
        const r = runBranch({ content: `AUTH_SECRET=${SECRET}\n` });
        try {
            expect(r.status).toBe(0);
            expect(r.liveNow).toBe(r.repoCopy);
            const backup = `${FILE}.bak.20261114-120000`;
            expect(r.entries).toEqual([FILE, backup]);
            expect(fs.statSync(path.join(r.dir, backup)).mode & 0o777).toBe(0o600);
            expect(r.out.split('\n').filter((l) => l.includes(SECRET))).toEqual([]);
            expect(r.out.split('\n').filter((l) => /^live copy now: sha256 [0-9a-f]{12}$/.test(l))).toHaveLength(1);
        } finally {
            r.cleanup();
        }
    });

    it('changes nothing when the copy already matches', () => {
        const r = runBranch({ content: read(`deploy/${FILE}`) });
        try {
            expect(r.status).toBe(0);
            expect(r.entries).toEqual([FILE]);
            expect(r.out.split('\n')).toContain('the live copy already matches the repo; nothing changed');
        } finally {
            r.cleanup();
        }
    });

    it('refuses a symlink, writing nothing through it', () => {
        const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'vm-apply-refresh-target-'));
        const target = path.join(scratch, 'target');
        fs.writeFileSync(target, 'untouched\n');
        const r = runBranch({ symlinkTo: target });
        try {
            expect(r.status).toBe(1);
            expect(fs.readFileSync(target, 'utf8')).toBe('untouched\n');
            expect(r.entries).toEqual([FILE]);
        } finally {
            r.cleanup();
            fs.rmSync(scratch, { recursive: true, force: true });
        }
    });
});

/**
 * `retire-tei-embed` (owner decision 2026-11-15): the tei-embed service's
 * rollback, so that taking it off the VM needs no signed-in session. A revert
 * of its compose entry leaves the container running (`up -d` does not remove a
 * service that left the file), and `up -d --remove-orphans` would also remove
 * the scanner and proving-server overlays' containers, which share the Compose
 * project. Its remote.sh branch is RUN here in a scratch directory named like
 * /opt/inflect, against a fake `docker` holding a container table and a volume
 * list, with the live compose file either still defining the service or not.
 */
describe.each(['tei-embed', 'tei-rerank'])('retire-%s removes the one container of that service, and keeps its volume', (SERVICE) => {
    const ACTION = `retire-${SERVICE}`;
    const SECRET = 'sekret';
    const TEI = `c-tei inflect-${SERVICE}-1 inflect ${SERVICE} running`;
    // The same service in ANOTHER compose project, and a production neighbour:
    // neither may be touched.
    const OTHER_PROJECT = `c-other scratch-${SERVICE}-1 scratch ${SERVICE} running`;
    const APP = 'c-app inflect-app-1 inflect app running';
    const VOLUMES = ['inflect_postgres-data', `inflect_${SERVICE}-data`];

    /** remote.sh's branch for the action, to its `;;`, comments dropped. */
    const branch = () => {
        const lines = code(REMOTE_SH);
        const start = lines.findIndex((l) => l === `${ACTION})`);
        const end = lines.findIndex((l, i) => i > start && l.trim() === ';;');
        if (start < 0 || end < 0) throw new Error(`remote.sh has no ${ACTION} branch`);
        return lines.slice(start + 1, end);
    };

    // A `docker` that knows only the calls the branch may make, and fails on
    // any other, logging every call. `compose … rm` behaves as compose does: it
    // removes the project's containers of a service the file defines, and
    // exits 1 with "no such service" for one it does not.
    const FAKE_DOCKER = String.raw`
docker() {
    printf '%s\n' "$*" >> "$FAKE/calls"
    local t="$FAKE/containers"
    case "$1" in
    ps)
        [ "$2" = -aq ] || { echo "fake docker: ps $*" >&2; return 2; }
        [ -e "$FAKE/psfails" ] && { echo "Cannot connect to the Docker daemon" >&2; return 1; }
        shift 2
        local proj='' svc=''
        while [ $# -gt 0 ]; do
            [ "$1" = --filter ] || { echo "fake docker: ps arg $1" >&2; return 2; }
            case "$2" in
            label=com.docker.compose.project=*) proj="${"$"}{2##*=}" ;;
            label=com.docker.compose.service=*) svc="${"$"}{2##*=}" ;;
            *) echo "fake docker: filter $2" >&2; return 2 ;;
            esac
            shift 2
        done
        awk -v p="$proj" -v s="$svc" '(p == "" || $3 == p) && (s == "" || $4 == s) { print $1 }' "$t"
        ;;
    inspect)
        [ "$2" = -f ] || return 2
        case "$3" in
        '{{.Name}}') awk -v i="$4" '$1 == i { print "/" $2 }' "$t" ;;
        '{{.State.Status}}') awk -v i="$4" '$1 == i { print $5 }' "$t" ;;
        *) echo "fake docker: inspect $3" >&2; return 2 ;;
        esac
        ;;
    rm)
        [ "$2" = --force ] || { echo "fake docker: rm without --force" >&2; return 2; }
        shift 2
        [ -e "$FAKE/stuck" ] && return 0
        local id
        for id in "$@"; do awk -v i="$id" '$1 != i' "$t" > "$t.new" && mv "$t.new" "$t"; done
        ;;
    volume)
        [ "$2 $3 $4" = "ls --format {{.Name}}" ] || { echo "fake docker: volume $*" >&2; return 2; }
        cat "$FAKE/volumes"
        ;;
    compose)
        echo "WARN[0000] The \"PW=${SECRET}\" variable is not set. Defaulting to a blank string."
        [ "$*" = "compose --env-file .env --env-file .env.prod -f docker-compose.prod.yml rm --stop --force ${SERVICE}" ] \
            || { echo "fake docker: compose $*" >&2; return 2; }
        [ -e "$FAKE/defines" ] || { echo "no such service: ${SERVICE}"; return 1; }
        awk '$3 == "inflect" && $4 == "${SERVICE}" { print " Container " $2 "  Stopping"; print " Container " $2 "  Removed" }' "$t"
        [ -e "$FAKE/stuck" ] && return 0
        awk '!($3 == "inflect" && $4 == "${SERVICE}")' "$t" > "$t.new" && mv "$t.new" "$t"
        ;;
    *) echo "fake docker: $1" >&2; return 2 ;;
    esac
}`;

    function runBranch(opts: { containers: string[]; defines: boolean; stuck?: boolean; psFails?: boolean }) {
        const root = fs.mkdtempSync(path.join(os.tmpdir(), `vm-apply-${SERVICE}-`));
        const dir = path.join(root, 'inflect');
        const fake = path.join(root, 'fake');
        fs.mkdirSync(dir);
        fs.mkdirSync(fake);
        fs.writeFileSync(path.join(fake, 'containers'), opts.containers.map((c) => `${c}\n`).join(''));
        fs.writeFileSync(path.join(fake, 'volumes'), VOLUMES.map((v) => `${v}\n`).join(''));
        fs.writeFileSync(path.join(fake, 'calls'), '');
        if (opts.defines) fs.writeFileSync(path.join(fake, 'defines'), '');
        if (opts.stuck) fs.writeFileSync(path.join(fake, 'stuck'), '');
        if (opts.psFails) fs.writeFileSync(path.join(fake, 'psfails'), '');
        const helper = code(REMOTE_SH).filter((l) => l.startsWith('compose() {'));
        expect(helper).toHaveLength(1);
        const script = [
            'set -euo pipefail',
            `FAKE='${fake}'`,
            FAKE_DOCKER,
            shellFunction(REMOTE_SH, 'shape'),
            helper[0],
            shellFunction(REMOTE_SH, 'retire_tei_service'),
            `cd '${dir}'`,
            ...branch(),
        ].join('\n');
        let status = 0;
        let out = '';
        try {
            out = execFileSync('bash', ['-c', script], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
        } catch (e) {
            const x = e as { status: number; stdout: string; stderr: string };
            status = x.status;
            out = `${x.stdout}${x.stderr}`;
        }
        const left = fs.readFileSync(path.join(fake, 'containers'), 'utf8').split('\n').filter(Boolean);
        const volumes = fs.readFileSync(path.join(fake, 'volumes'), 'utf8').split('\n').filter(Boolean);
        const calls = fs.readFileSync(path.join(fake, 'calls'), 'utf8').split('\n').filter(Boolean);
        fs.rmSync(root, { recursive: true, force: true });
        return { status, out, lines: out.split('\n').map((l) => l.trim()), left, volumes, calls };
    }

    /** No call may name a volume except to list them, and none may remove one. */
    const volumeUntouched = (r: ReturnType<typeof runBranch>) => {
        expect(r.volumes).toEqual(VOLUMES);
        expect(r.calls.filter((c) => /\bvolume\b/.test(c) && c !== 'volume ls --format {{.Name}}')).toEqual([]);
        expect(r.calls.filter((c) => /(^|\s)(-v|--volumes)(\s|$)/.test(c))).toEqual([]);
    };

    it('runs on the VM through remote.sh, with the lab’s compose arguments and no -v', () => {
        expect(dispatch().get(ACTION)).toBe('on_vm');
        const fn = shellFunction(REMOTE_SH, 'retire_tei_service').split('\n').filter((l) => l.trim() !== '' && !/^\s*#/.test(l));
        const rm = fn.filter((l) => /\bcompose\b.*\brm\b/.test(l)).map((l) => l.trim());
        expect(rm).toEqual(['compose -f docker-compose.prod.yml rm --stop --force "$SERVICE" 2>&1 | shape || rc=$?']);
        // The branch is one call naming its own service; the function holds the
        // body both services share.
        expect(branch().map((l) => l.trim())).toEqual([`retire_tei_service ${SERVICE}`]);
        expect(code(REMOTE_SH).filter((l) => l.trim() === 'local SERVICE="$1" PROJECT VOLUME ids rc vol_before vol_after')).toHaveLength(1);
        // The lab's first compose file is the same one, through the same helper
        // (and so the same two env files).
        const lab = commands(REMOTE_SH).filter((l) => l.includes('rm --stop --force "${LAB_SERVICES[@]}"'));
        expect(lab).toHaveLength(1);
        expect(lab[0].trim().startsWith('compose -f docker-compose.prod.yml ')).toBe(true);
    });

    it('removes the container through compose while the live file defines the service', () => {
        const r = runBranch({ containers: [APP, TEI, OTHER_PROJECT], defines: true });
        expect(r.status).toBe(0);
        expect(r.left).toEqual([APP, OTHER_PROJECT]);
        expect(r.calls.filter((c) => c.startsWith('compose '))).toHaveLength(1);
        expect(r.calls.filter((c) => c.startsWith('rm '))).toEqual([]);
        expect(r.lines).toContain(`inflect-${SERVICE}-1 running`);
        expect(r.lines).toContain(`before: 1 ${SERVICE} container(s)`);
        expect(r.lines).toContain(`after: 0 ${SERVICE} container(s)`);
        expect(r.lines).toContain(`Container inflect-${SERVICE}-1 Removed`);
        expect(r.lines).toContain(`volume inflect_${SERVICE}-data present: before yes, after yes`);
        expect(r.lines.filter((l) => l.includes(SECRET))).toEqual([]);
        volumeUntouched(r);
    });

    it('removes it by its compose labels when the live file no longer defines it', () => {
        const r = runBranch({ containers: [APP, TEI, OTHER_PROJECT], defines: false });
        expect(r.status).toBe(0);
        expect(r.left).toEqual([APP, OTHER_PROJECT]);
        expect(r.calls.filter((c) => c.startsWith('rm '))).toEqual(['rm --force c-tei']);
        expect(r.lines).toContain('compose did not remove it (exit 1): removing the container by its compose project and service labels');
        expect(r.lines).toContain(`after: 0 ${SERVICE} container(s)`);
        expect(r.lines.filter((l) => l.includes(SECRET))).toEqual([]);
        volumeUntouched(r);
    });

    it(`is a no-op when no ${SERVICE} container exists`, () => {
        for (const defines of [true, false]) {
            const r = runBranch({ containers: [APP, OTHER_PROJECT], defines });
            expect(r.status).toBe(0);
            expect(r.left).toEqual([APP, OTHER_PROJECT]);
            expect(r.calls.filter((c) => c.startsWith('compose ') || c.startsWith('rm '))).toEqual([]);
            expect(r.lines).toContain(`nothing to retire: no ${SERVICE} container exists`);
            volumeUntouched(r);
        }
    });

    it('fails, and never reports nothing to retire, when docker cannot list containers', () => {
        const r = runBranch({ containers: [APP, TEI], defines: true, psFails: true });
        expect(r.status).not.toBe(0);
        expect(r.lines.filter((l) => l.startsWith('nothing to retire'))).toEqual([]);
        expect(r.left).toEqual([APP, TEI]);
        volumeUntouched(r);
    });

    it(`fails when a ${SERVICE} container is still present afterwards`, () => {
        const r = runBranch({ containers: [APP, TEI], defines: true, stuck: true });
        expect(r.status).toBe(1);
        expect(r.lines).toContain(`a ${SERVICE} container is still present`);
        volumeUntouched(r);
    });
});

/**
 * `retire-legacy-mcp-proving` (owner request 2026-12-10): the reverse of
 * `recreate-legacy-mcp-proving`. Its container is an orphan of the canonical
 * file, so only `rm --stop --force` of that one service removes it without
 * touching the scanner overlay's containers, which share the Compose project.
 * Its remote.sh branch is RUN against a fake `docker`, with the overlay on the
 * VM or not.
 */
describe('retire-legacy-mcp-proving removes the one proving container, and nothing else', () => {
    const ACTION = 'retire-legacy-mcp-proving';
    const SECRET = 'sekret';
    const PROVING = 'c-prov inflect-legacy-mcp-proving-1 inflect legacy-mcp-proving running';
    const OTHER_PROJECT = 'c-other scratch-legacy-mcp-proving-1 scratch legacy-mcp-proving running';
    const SCANNER = 'c-scan inflect-harness-scanner-1 inflect harness-scanner running';
    const APP = 'c-app inflect-app-1 inflect app running';
    const OVERLAY = 'docker-compose.legacy-mcp-proving.yml';

    const branch = () => {
        const lines = code(REMOTE_SH);
        const start = lines.findIndex((l) => l === `${ACTION})`);
        const end = lines.findIndex((l, i) => i > start && l.trim() === ';;');
        if (start < 0 || end < 0) throw new Error(`remote.sh has no ${ACTION} branch`);
        return lines.slice(start + 1, end);
    };

    const FAKE_DOCKER = String.raw`
docker() {
    printf '%s\n' "$*" >> "$FAKE/calls"
    local t="$FAKE/containers"
    case "$1" in
    ps)
        [ "$2" = -aq ] || { echo "fake docker: ps $*" >&2; return 2; }
        [ -e "$FAKE/psfails" ] && { echo "Cannot connect to the Docker daemon" >&2; return 1; }
        shift 2
        local proj='' svc=''
        while [ $# -gt 0 ]; do
            [ "$1" = --filter ] || { echo "fake docker: ps arg $1" >&2; return 2; }
            case "$2" in
            label=com.docker.compose.project=*) proj="${"$"}{2##*=}" ;;
            label=com.docker.compose.service=*) svc="${"$"}{2##*=}" ;;
            *) echo "fake docker: filter $2" >&2; return 2 ;;
            esac
            shift 2
        done
        awk -v p="$proj" -v s="$svc" '(p == "" || $3 == p) && (s == "" || $4 == s) { print $1 }' "$t"
        ;;
    inspect)
        [ "$2" = -f ] || return 2
        case "$3" in
        '{{.Name}}') awk -v i="$4" '$1 == i { print "/" $2 }' "$t" ;;
        '{{.State.Status}}') awk -v i="$4" '$1 == i { print $5 }' "$t" ;;
        *) echo "fake docker: inspect $3" >&2; return 2 ;;
        esac
        ;;
    rm)
        [ "$2" = --force ] || { echo "fake docker: rm without --force" >&2; return 2; }
        shift 2
        [ -e "$FAKE/stuck" ] && return 0
        local id
        for id in "$@"; do awk -v i="$id" '$1 != i' "$t" > "$t.new" && mv "$t.new" "$t"; done
        ;;
    compose)
        echo "WARN[0000] The \"PW=${SECRET}\" variable is not set. Defaulting to a blank string."
        [ "$*" = "compose --env-file .env --env-file .env.prod -f docker-compose.prod.yml -f docker-compose.legacy-mcp-proving.yml rm --stop --force legacy-mcp-proving" ] \
            || { echo "fake docker: compose $*" >&2; return 2; }
        [ -e "$FAKE/nointerp" ] && { echo "required variable LEGACY_MCP_PROVING_TOKEN is missing a value"; return 1; }
        awk '$3 == "inflect" && $4 == "legacy-mcp-proving" { print " Container " $2 "  Stopping"; print " Container " $2 "  Removed" }' "$t"
        [ -e "$FAKE/stuck" ] && return 0
        awk '!($3 == "inflect" && $4 == "legacy-mcp-proving")' "$t" > "$t.new" && mv "$t.new" "$t"
        ;;
    *) echo "fake docker: $1" >&2; return 2 ;;
    esac
}`;

    function runBranch(opts: { containers: string[]; overlay: boolean; nointerp?: boolean; stuck?: boolean; psFails?: boolean }) {
        const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vm-apply-proving-'));
        const dir = path.join(root, 'inflect');
        const fake = path.join(root, 'fake');
        fs.mkdirSync(dir);
        fs.mkdirSync(fake);
        fs.mkdirSync(path.join(dir, 'legacy-mcp-proving'));
        fs.writeFileSync(path.join(dir, 'legacy-mcp-proving', 'app.mjs'), 'bundle\n');
        if (opts.overlay) fs.writeFileSync(path.join(dir, OVERLAY), 'services: {}\n');
        fs.writeFileSync(path.join(fake, 'containers'), opts.containers.map((c) => `${c}\n`).join(''));
        fs.writeFileSync(path.join(fake, 'calls'), '');
        if (opts.nointerp) fs.writeFileSync(path.join(fake, 'nointerp'), '');
        if (opts.stuck) fs.writeFileSync(path.join(fake, 'stuck'), '');
        if (opts.psFails) fs.writeFileSync(path.join(fake, 'psfails'), '');
        const helper = code(REMOTE_SH).filter((l) => l.startsWith('compose() {'));
        expect(helper).toHaveLength(1);
        const script = [
            'set -euo pipefail',
            `FAKE='${fake}'`,
            FAKE_DOCKER,
            shellFunction(REMOTE_SH, 'shape'),
            helper[0],
            `cd '${dir}'`,
            ...branch(),
        ].join('\n');
        let status = 0;
        let out = '';
        try {
            out = execFileSync('bash', ['-c', script], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
        } catch (e) {
            const x = e as { status: number; stdout: string; stderr: string };
            status = x.status;
            out = `${x.stdout}${x.stderr}`;
        }
        const left = fs.readFileSync(path.join(fake, 'containers'), 'utf8').split('\n').filter(Boolean);
        const calls = fs.readFileSync(path.join(fake, 'calls'), 'utf8').split('\n').filter(Boolean);
        const kept = fs.existsSync(path.join(dir, OVERLAY)) === opts.overlay && fs.existsSync(path.join(dir, 'legacy-mcp-proving', 'app.mjs'));
        fs.rmSync(root, { recursive: true, force: true });
        return { status, out, lines: out.split('\n').map((l) => l.trim()), left, calls, kept };
    }

    /** Never a volume, never `down`, never `--remove-orphans`. */
    const nothingElse = (r: ReturnType<typeof runBranch>) => {
        expect(r.calls.filter((c) => /\bvolume\b|(^|\s)(-v|--volumes|down|--remove-orphans)(\s|$)/.test(c))).toEqual([]);
        expect(r.kept).toBe(true);
        expect(r.lines.filter((l) => l.includes(SECRET))).toEqual([]);
    };

    it('runs on the VM through remote.sh, with both compose files and no -v', () => {
        expect(dispatch().get(ACTION)).toBe('on_vm');
        const rm = branch().filter((l) => /\bcompose\b.*\brm\b/.test(l)).map((l) => l.trim());
        expect(rm).toEqual(['compose -f docker-compose.prod.yml -f "$OVERLAY" rm --stop --force "$SERVICE" 2>&1 | shape || rc=$?']);
        expect(branch().filter((l) => l.trim().startsWith('SERVICE=')).map((l) => l.trim())).toEqual(['SERVICE=legacy-mcp-proving']);
        // It stages nothing: the overlay the VM holds is the one it removes by.
        expect(code(VM_SH).filter((l) => l.includes(ACTION) && l.includes('files+='))).toEqual([]);
    });

    it('removes the container through compose while the overlay is on the VM', () => {
        const r = runBranch({ containers: [APP, SCANNER, PROVING, OTHER_PROJECT], overlay: true });
        expect(r.status).toBe(0);
        expect(r.left).toEqual([APP, SCANNER, OTHER_PROJECT]);
        expect(r.calls.filter((c) => c.startsWith('compose '))).toHaveLength(1);
        expect(r.calls.filter((c) => c.startsWith('rm '))).toEqual([]);
        expect(r.lines).toContain('inflect-legacy-mcp-proving-1 running');
        expect(r.lines).toContain('before: 1 legacy-mcp-proving container(s)');
        expect(r.lines).toContain('after: 0 legacy-mcp-proving container(s)');
        expect(r.lines).toContain('kept for recreate-legacy-mcp-proving: overlay file present, bundle present');
        nothingElse(r);
    });

    it('removes it by its compose labels when the overlay is absent or does not interpolate', () => {
        for (const opts of [{ overlay: false }, { overlay: true, nointerp: true }]) {
            const r = runBranch({ containers: [APP, SCANNER, PROVING, OTHER_PROJECT], ...opts });
            expect(r.status).toBe(0);
            expect(r.left).toEqual([APP, SCANNER, OTHER_PROJECT]);
            expect(r.calls.filter((c) => c.startsWith('rm '))).toEqual(['rm --force c-prov']);
            expect(r.calls.filter((c) => c.startsWith('compose '))).toHaveLength(opts.overlay ? 1 : 0);
            expect(r.lines).toContain(`compose did not remove it (overlay or exit: ${opts.overlay ? '1' : 'absent'}): removing the container by its compose project and service labels`);
            nothingElse(r);
        }
    });

    it('is a no-op when no proving container exists', () => {
        const r = runBranch({ containers: [APP, SCANNER, OTHER_PROJECT], overlay: true });
        expect(r.status).toBe(0);
        expect(r.left).toEqual([APP, SCANNER, OTHER_PROJECT]);
        expect(r.calls.filter((c) => c.startsWith('compose ') || c.startsWith('rm '))).toEqual([]);
        expect(r.lines).toContain('nothing to retire: no legacy-mcp-proving container exists');
        nothingElse(r);
    });

    it('fails, and never reports nothing to retire, when docker cannot list containers', () => {
        const r = runBranch({ containers: [APP, PROVING], overlay: true, psFails: true });
        expect(r.status).not.toBe(0);
        expect(r.lines.filter((l) => l.startsWith('nothing to retire'))).toEqual([]);
        expect(r.left).toEqual([APP, PROVING]);
    });

    it('fails when a proving container is still present afterwards', () => {
        const r = runBranch({ containers: [APP, PROVING], overlay: true, stuck: true });
        expect(r.status).toBe(1);
        expect(r.lines).toContain('a legacy-mcp-proving container is still present');
    });
});

/**
 * `prune-images` (#6178): every image no container, running or stopped, uses,
 * except Docling's, removed one reference at a time and never forced. Its
 * remote.sh branch is RUN against a fake `docker` holding a container table
 * (id, image id) and an image table (id, repository, tag, size); the fake's
 * `image rm` refuses a reference a container uses, as docker's does.
 */
describe('prune-images removes only images no container uses, and keeps Docling', () => {
    const ACTION = 'prune-images';
    const APP_IMG = 'sha256:aaaa000000000000000000000000000000000000000000000000000000000001';
    const OLD_APP = 'sha256:bbbb000000000000000000000000000000000000000000000000000000000002';
    const DOCLING = 'sha256:cccc000000000000000000000000000000000000000000000000000000000003';
    const LAYA = 'sha256:dddd000000000000000000000000000000000000000000000000000000000004';
    const STOPPED = 'sha256:eeee000000000000000000000000000000000000000000000000000000000005';
    const TWO_TAGS = 'sha256:ffff000000000000000000000000000000000000000000000000000000000006';
    const IMAGES = [
        `${APP_IMG} ghcr.io/rodnapamet/inflect-compliance latest 14.6GB`,
        `${OLD_APP} ghcr.io/rodnapamet/inflect-compliance <none> 14.5GB`,
        `${DOCLING} ghcr.io/docling-project/docling-serve-cpu <none> 7.57GB`,
        `${LAYA} inflect-laya latest 10.6GB`,
        `${STOPPED} postgres 16-alpine 400MB`,
        `${TWO_TAGS} caddy 2-alpine 50MB`,
        `${TWO_TAGS} caddy 2 50MB`,
    ];
    const CONTAINERS = [`c-app ${APP_IMG}`, `c-db-stopped ${STOPPED}`];

    const branch = () => {
        const lines = code(REMOTE_SH);
        const start = lines.findIndex((l) => l === `${ACTION})`);
        const end = lines.findIndex((l, i) => i > start && l.trim() === ';;');
        if (start < 0 || end < 0) throw new Error(`remote.sh has no ${ACTION} branch`);
        return lines.slice(start + 1, end);
    };

    const FAKE_DOCKER = String.raw`
docker() {
    printf '%s\n' "$*" >> "$FAKE/calls"
    local c="$FAKE/containers" i="$FAKE/images" p="$FAKE/parents"
    case "$1" in
    ps)
        [ "$*" = "ps -aq" ] || { echo "fake docker: $*" >&2; return 2; }
        [ -e "$FAKE/psfails" ] && { echo "Cannot connect to the Docker daemon" >&2; return 1; }
        awk '{ print $1 }' "$c"
        ;;
    inspect)
        [ "$2 $3" = "-f {{.Image}}" ] || { echo "fake docker: $*" >&2; return 2; }
        awk -v x="$4" '$1 == x { print $2 }' "$c"
        ;;
    images)
        [ "$*" = "images --all --no-trunc --format {{.ID}} {{.Repository}} {{.Tag}} {{.Size}}" ] || { echo "fake docker: $*" >&2; return 2; }
        cat "$i"
        ;;
    system)
        [ "$2" = df ] || return 2
        echo "  Images: $(wc -l < "$i") total"
        ;;
    image)
        [ "$2" = rm ] && [ $# -eq 3 ] || { echo "fake docker: $*" >&2; return 2; }
        local ref="$3" id
        id="$(awk -v r="$ref" '$1 == r || $2 ":" $3 == r { print $1; exit }' "$i")"
        [ -n "$id" ] || { echo "No such image" >&2; return 1; }
        if [ -e "$FAKE/race" ] || awk -v x="$id" '$2 == x { f = 1 } END { exit !f }' "$c"; then
            echo "conflict: unable to remove repository reference (must force)" >&2; return 1
        fi
        # A parent of an image still present: docker refuses it.
        if awk -v x="$id" '$2 == x { print $1 }' "$p" | while read -r kid; do awk -v k="$kid" '$1 == k { f = 1 } END { exit !f }' "$i" && echo y; done | grep -q y; then
            echo "conflict: unable to delete (cannot be forced) - image has dependent child images" >&2; return 1
        fi
        awk -v r="$ref" '!($1 == r || $2 ":" $3 == r)' "$i" > "$i.new" && mv "$i.new" "$i"
        # Its untagged parent goes with it once nothing else is built on it, as docker's does.
        if ! awk -v x="$id" '$1 == x { f = 1 } END { exit !f }' "$i"; then
            local par; par="$(awk -v x="$id" '$1 == x { print $2 }' "$p")"
            if [ -n "$par" ] && awk -v x="$par" '$1 == x && $3 == "<none>" { f = 1 } END { exit !f }' "$i"; then
                awk -v x="$par" '$1 != x' "$i" > "$i.new" && mv "$i.new" "$i"
            fi
        fi
        ;;
    *) echo "fake docker: $1" >&2; return 2 ;;
    esac
}`;

    function runBranch(opts: { race?: boolean; psFails?: boolean; images?: string[]; parents?: string[] } = {}) {
        const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vm-apply-prune-'));
        const fake = path.join(root, 'fake');
        fs.mkdirSync(fake);
        fs.writeFileSync(path.join(fake, 'containers'), CONTAINERS.map((c) => `${c}\n`).join(''));
        fs.writeFileSync(path.join(fake, 'images'), (opts.images ?? IMAGES).map((c) => `${c}\n`).join(''));
        fs.writeFileSync(path.join(fake, 'parents'), (opts.parents ?? []).map((c) => `${c}\n`).join(''));
        fs.writeFileSync(path.join(fake, 'calls'), '');
        if (opts.race) fs.writeFileSync(path.join(fake, 'race'), '');
        if (opts.psFails) fs.writeFileSync(path.join(fake, 'psfails'), '');
        const script = ['set -euo pipefail', `FAKE='${fake}'`, FAKE_DOCKER, `cd '${root}'`, ...branch()].join('\n');
        let status = 0;
        let out = '';
        try {
            out = execFileSync('bash', ['-c', script], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
        } catch (e) {
            const x = e as { status: number; stdout: string; stderr: string };
            status = x.status;
            out = `${x.stdout}${x.stderr}`;
        }
        const left = fs.readFileSync(path.join(fake, 'images'), 'utf8').split('\n').filter(Boolean);
        const calls = fs.readFileSync(path.join(fake, 'calls'), 'utf8').split('\n').filter(Boolean);
        fs.rmSync(root, { recursive: true, force: true });
        return { status, out, lines: out.split('\n').map((l) => l.trim()), left, calls };
    }

    it('removes the unused images, and keeps the ones a container uses, running or stopped, and Docling', () => {
        const r = runBranch();
        expect(r.status).toBe(0);
        expect(r.left).toEqual([IMAGES[0], IMAGES[2], IMAGES[4]]);
        expect(r.calls.filter((c) => c.startsWith('image ')).sort()).toEqual(
            [`image rm ${OLD_APP}`, 'image rm inflect-laya:latest', 'image rm caddy:2-alpine', 'image rm caddy:2'].sort(),
        );
        expect(r.lines).toContain('kept   ghcr.io/docling-project/docling-serve-cpu:<none> 7.57GB (Docling)');
        expect(r.lines).toContain('removed ghcr.io/rodnapamet/inflect-compliance untagged bbbb00000000 14.5GB');
        expect(r.lines).toContain('removed 4 reference(s); refused 0; kept 3; already gone 0');
    });

    it('walks the images the default listing hides: refuses a used image\'s parent, and reports one already removed with its child (#6178)', () => {
        const APP_BASE = 'sha256:1111000000000000000000000000000000000000000000000000000000000007';
        const OLD_BASE = 'sha256:2222000000000000000000000000000000000000000000000000000000000008';
        const images = [
            `${APP_IMG} ghcr.io/rodnapamet/inflect-compliance latest 14.6GB`,
            `${OLD_APP} ghcr.io/rodnapamet/inflect-compliance <none> 14.5GB`,
            `${APP_BASE} <none> <none> 14.0GB`,
            `${OLD_BASE} <none> <none> 13.9GB`,
        ];
        const r = runBranch({ images, parents: [`${APP_IMG} ${APP_BASE}`, `${OLD_APP} ${OLD_BASE}`] });
        expect(r.status).toBe(0);
        expect(r.left).toEqual([images[0], images[2]]);
        expect(r.lines).toContain('removed ghcr.io/rodnapamet/inflect-compliance untagged bbbb00000000 14.5GB');
        expect(r.lines).toContain('refused - untagged 111100000000 14.0GB');
        expect(r.lines).toContain('gone    - untagged 222200000000 13.9GB (removed with an image above)');
        expect(r.lines).toContain('removed 1 reference(s); refused 1; kept 1; already gone 1');
        expect(r.calls.filter((c) => c.startsWith('image ') && /\s(-f|--force)\b/.test(c))).toEqual([]);
    });

    it('reports a reference docker refuses, removes nothing it refused, and does not force it', () => {
        const r = runBranch({ race: true });
        expect(r.status).toBe(0);
        expect(r.left).toEqual(IMAGES);
        expect(r.lines).toContain('removed 0 reference(s); refused 4; kept 3; already gone 0');
        expect(r.calls.filter((c) => c.startsWith('image ') && /\s(-f|--force)\b/.test(c))).toEqual([]);
    });

    it('stops before removing anything when docker cannot list containers', () => {
        const r = runBranch({ psFails: true });
        expect(r.status).not.toBe(0);
        expect(r.left).toEqual(IMAGES);
        expect(r.calls.filter((c) => c.startsWith('image '))).toEqual([]);
    });
});

const AUDIT_FIRM_RUN = 'compose -f docker-compose.prod.yml exec -T app node dist/audit-firm.mjs "$@" 2>&1 | audit_firm_lines';

describe('the audit firm actions', () => {
    const branch = (action: string): string[] => {
        const lines = code(REMOTE_SH);
        const start = lines.findIndex((l) => l === `${action})`);
        const end = lines.findIndex((l, i) => i > start && l.trim() === ';;');
        return start < 0 ? [] : lines.slice(start + 1, end).map((l) => l.trim());
    };

    it('the preflight only reports, and the write reports first and changes only if that passed', () => {
        expect(branch('audit-firm-preflight')).toEqual(['audit_firm']);
        expect(branch('audit-firm')).toEqual(['audit_firm', 'audit_firm --confirm']);
        expect(shellFunction(REMOTE_SH, 'audit_firm').split('\n').slice(1, -1).map((l) => l.trim())).toEqual([AUDIT_FIRM_RUN]);
        const calls = allCallExpressionsOf(read('scripts/build-worker.mjs'), 'build').filter((c) => c.includes("outfile: 'dist/audit-firm.mjs'"));
        expect(calls).toHaveLength(1);
        expect(calls[0]).toContain("entryPoints: ['scripts/audit-firm-main.ts'],");
    });

    it('keeps the command\'s own lines, withholds the rest, and fails with no report at all', () => {
        const filter = (input: string) =>
            spawnSync('bash', ['-c', `${shellFunction(REMOTE_SH, 'audit_firm_lines')}\naudit_firm_lines`], { input, encoding: 'utf8' });
        const ok = filter('[audit-firm] organization x: edition COMPLIANCE\nError: connect postgres://u:sekret@db/x\n');
        expect(ok.status).toBe(0);
        expect(ok.stdout.split('\n').filter(Boolean)).toEqual(['[audit-firm] organization x: edition COMPLIANCE', '  [1 line(s) withheld: this log is public]']);
        const none = filter('Error: Cannot find module sekret\n');
        expect(none.status).toBe(1);
        expect(none.stdout).not.toContain('sekret');
    });
});

const ERP_ON_RUN = 'compose -f docker-compose.prod.yml exec -T app node dist/erp-on.mjs "$@" 2>&1 | erp_on_lines';

describe('the ERP switch actions', () => {
    const branch = (action: string): string[] => {
        const lines = code(REMOTE_SH);
        const start = lines.findIndex((l) => l === `${action})`);
        const end = lines.findIndex((l, i) => i > start && l.trim() === ';;');
        return start < 0 ? [] : lines.slice(start + 1, end).map((l) => l.trim());
    };

    it('the preflight only reports, and the write reports first and changes only if that passed', () => {
        expect(branch('erp-on-preflight')).toEqual(['erp_on']);
        expect(branch('erp-on')).toEqual(['erp_on', 'erp_on --confirm']);
        expect(shellFunction(REMOTE_SH, 'erp_on').split('\n').slice(1, -1).map((l) => l.trim())).toEqual([ERP_ON_RUN]);
        const calls = allCallExpressionsOf(read('scripts/build-worker.mjs'), 'build').filter((c) => c.includes("outfile: 'dist/erp-on.mjs'"));
        expect(calls).toHaveLength(1);
        expect(calls[0]).toContain("entryPoints: ['scripts/erp-on-main.ts'],");
    });

    it('keeps the command\'s own lines, withholds the rest, and fails with no report at all', () => {
        const filter = (input: string) =>
            spawnSync('bash', ['-c', `${shellFunction(REMOTE_SH, 'erp_on_lines')}\nerp_on_lines`], { input, encoding: 'utf8' });
        const ok = filter('[erp-on] workspace x: ERP open no\nError: connect postgres://u:sekret@db/x\n');
        expect(ok.status).toBe(0);
        expect(ok.stdout.split('\n').filter(Boolean)).toEqual(['[erp-on] workspace x: ERP open no', '  [1 line(s) withheld: this log is public]']);
        const none = filter('Error: Cannot find module sekret\n');
        expect(none.status).toBe(1);
        expect(none.stdout).not.toContain('sekret');
    });
});

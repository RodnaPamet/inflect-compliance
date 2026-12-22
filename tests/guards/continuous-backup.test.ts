/**
 * Continuous backup is OFF until one named action turns it on, and turning it
 * on restarts nothing (owner decision, 2026-12-22).
 *
 * What the scripts do when they run is `tests/unit/continuous-backup-rehearsal`.
 * Held here is what a run cannot show: that nothing else installs it, that the
 * units and the script agree, that no command could delete or overwrite a
 * backup, and what the two workflows say while it is off.
 */
import { spawnSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { repoRelativeFiles } from '../helpers/repo-files';

const REPO_ROOT = path.resolve(__dirname, '../..');
const DIR = 'deploy/continuous-backup';
const read = (rel: string) => fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8');
/** Code lines, continuations joined: comments and blank lines dropped. */
const code = (rel: string) =>
    read(rel)
        .split('\n')
        .filter((l) => l.trim() !== '' && !/^\s*#/.test(l))
        .join('\n')
        .replace(/\\\n\s*/g, '')
        .split('\n');

const SWITCH = `${DIR}/continuous-backup.sh`;
const RESTORE = `${DIR}/restore-to-time.sh`;
const units = fs.readdirSync(path.join(REPO_ROOT, DIR)).filter((f) => /\.(service|timer)$/.test(f)).sort();

describe('off by default', () => {
    // Everything that reaches the VM: the deploy tree and the workflows.
    const deployed = repoRelativeFiles()
        .filter((f) => /^(deploy|\.github\/workflows|infra)\//.test(f) && !f.startsWith(`${DIR}/`) && /\.(sh|ya?ml|service|timer|py)$/.test(f));

    it('only the VM apply action runs `on`', () => {
        expect(deployed.length).toBeGreaterThan(20);
        const runs = deployed.flatMap((f) => code(f).filter((l) => /continuous-backup\.sh"? on\b/.test(l)).map((l) => `${f}: ${l.trim()}`));
        expect(runs).toEqual(['deploy/vm-apply/remote.sh: bash "$STAGE/continuous-backup.sh" on']);
        const branch = code('deploy/vm-apply/remote.sh');
        expect(branch[branch.findIndex((l) => l.includes('continuous-backup.sh" on')) - 1]).toBe('continuous-backup-on)');
    });

    it('no other action carries the script or a unit to the VM', () => {
        const vm = code('deploy/vm-apply/vm.sh');
        const at = vm.findIndex((l) => l.includes('/continuous-backup/'));
        expect(vm.filter((l) => l.includes('/continuous-backup/'))).toHaveLength(1);
        expect(vm[at - 1].trim()).toBe('if [[ "$ACTION" = continuous-backup-* ]]; then');
        expect(code('deploy/apply.sh').filter((l) => l.includes('continuous-backup'))).toEqual([]);
        expect(deployed.filter((f) => /compose/.test(f) && read(f).includes('continuous-backup'))).toEqual([]);
    });
});

describe('the switch', () => {
    const lines = code(SWITCH);

    it('installs exactly the units on disk, and each runs a command the script has', () => {
        const fromScript = spawnSync('bash', ['-c', `${lines.filter((l) => /^(U|SERVICES|TIMERS|UNITS)=/.test(l)).join('\n')}\nprintf '%s\\n' "\${UNITS[@]}"`], { encoding: 'utf8' });
        expect(fromScript.stdout.trim().split('\n').sort()).toEqual(units);
        const commands = units.filter((u) => u.endsWith('.service')).map((u) => {
            const exec = read(`${DIR}/${u}`).split('\n').filter((l) => l.startsWith('ExecStart='));
            expect(exec).toHaveLength(1);
            expect(u).toBe(`inflect-continuous-backup-${exec[0].split(' ').pop()}.service`);
            return exec[0].split(' ').slice(0, 2).join(' ');
        });
        expect(new Set(commands)).toEqual(new Set(['ExecStart=/bin/bash /usr/local/lib/inflect-continuous-backup/continuous-backup.sh']));
    });

    it('changes only settings a reload applies, and restarts nothing but its own receiver', () => {
        const set = lines.flatMap((l) => [...l.matchAll(/ALTER SYSTEM (?:SET|RESET) (\w+)/g)].map((m) => m[1]));
        expect([...new Set(set)].sort()).toEqual(['archive_timeout', 'max_slot_wal_keep_size']);
        expect(lines.filter((l) => /\bdocker (compose|restart|stop|kill|start|pull)\b/.test(l))).toEqual([]);
        expect(lines.filter((l) => /systemctl restart/.test(l)).map((l) => l.trim().split(' ||')[0])).toEqual(['systemctl restart "$U-receive.service"']);
        expect(lines.filter((l) => /\bdocker rm\b/.test(l) && !l.includes('"$RECEIVER"'))).toEqual([]);
    });

    it('could not delete or overwrite a backup even with a stronger key', () => {
        const calls = [...lines, ...code(RESTORE)].filter((l) => /\bgcloud storage\b/.test(l));
        const verbs = calls.flatMap((l) => [...l.matchAll(/gcloud storage (\w+(?: (?:describe|list))?)/g)].map((m) => m[1]));
        expect([...new Set(verbs)].sort()).toEqual(['buckets describe', 'cat', 'cp', 'ls', 'objects describe', 'objects list', 'rsync']);
        const uploads = lines.filter((l) => /gcloud storage (cp|rsync)\b/.test(l));
        expect(uploads.length).toBeGreaterThanOrEqual(3);
        expect(uploads.filter((l) => !/--if-generation-match=0|--no-clobber/.test(l))).toEqual([]);
        expect(calls.filter((l) => /--delete-unmatched|--continue-on-error/.test(l))).toEqual([]);
    });

    it('its receiver has no port, no privilege and no kept log', () => {
        const runs = lines.filter((l) => /\bdocker run\b/.test(l));
        expect(runs).toHaveLength(1);
        expect(['--network "container:$PG"', '--cap-drop ALL', '--read-only', '--memory ', '--log-driver none', '--no-loop'].filter((f) => !runs[0].includes(f))).toEqual([]);
        expect(runs[0]).not.toMatch(/\s(-p|--publish|--privileged)[\s=]/);
    });

    it('the restore runs in a container with no network, and never names production’s', () => {
        const runs = code(RESTORE).filter((l) => /\bdocker run\b/.test(l));
        expect(runs).toHaveLength(1);
        expect(runs[0]).toContain('--network none');
        expect(code(RESTORE).filter((l) => /docker (exec|rm|stop)/.test(l) && !l.includes('"$CONTAINER"'))).toEqual([]);
    });
});

// ── what the two workflows say, run against fakes ────────────────────────────

const dirs: string[] = [];
afterAll(() => dirs.forEach((d) => fs.rmSync(d, { recursive: true, force: true })));
function run(script: string, arg: string, fakes: Record<string, string>, env: Record<string, string> = {}) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'continuous-backup-'));
    dirs.push(dir);
    for (const [name, body] of Object.entries(fakes)) fs.writeFileSync(path.join(dir, name), `#!/usr/bin/env bash\n${body}\n`, { mode: 0o755 });
    const p = spawnSync('bash', [path.join(REPO_ROOT, script), arg], {
        encoding: 'utf8',
        env: { ...process.env, PATH: `${dir}:${process.env.PATH}`, DRILL_WORK_ROOT: path.join(dir, 'work'), DRILL_LOCK_FILE: path.join(dir, 'lock'), DRILL_CONTINUOUS_STATE: path.join(dir, 'state'), LOG: path.join(dir, 'log'), ...env },
    });
    const log = path.join(dir, 'log');
    return { status: p.status, out: p.stdout + p.stderr, log: fs.existsSync(log) ? fs.readFileSync(log, 'utf8') : '' };
}

describe('while it is off', () => {
    const docker = (slot: string) => `echo "docker $*" >>"$LOG"; case "$1" in ps) echo id ;; exec) cat >/dev/null; printf '%s' '${slot}' ;; esac`;

    it('the VM check says OFF and passes', () => {
        const r = run('deploy/vm-check/remote.sh', 'continuous-backup', { docker: docker(''), systemctl: 'exit 1' });
        expect(r.out).toContain('Continuous backup is OFF.');
        expect(r.status).toBe(0);
    });

    it('the VM check fails on a slot left behind, which would hold the database’s log', () => {
        const r = run('deploy/vm-check/remote.sh', 'continuous-backup', { docker: docker('reserved, no receiver is connected, 900 MB not taken'), systemctl: 'exit 1' });
        expect(r.out).toContain('Part of it is left behind');
        expect(r.status).toBe(1);
    });

    it('the restore drill says OFF, fails, and restores nothing', () => {
        const r = run('deploy/restore-drill/remote.sh', 'continuous', { docker: docker(''), systemctl: 'exit 1' });
        expect(r.out).toContain('continuous backup is OFF');
        expect(r.out).not.toContain('PASSED');
        expect(r.status).toBe(1);
        expect(r.log).not.toMatch(/^docker (run|exec)/m);
    });
});

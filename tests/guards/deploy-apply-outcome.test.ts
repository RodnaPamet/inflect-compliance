/**
 * deploy/apply.sh tells the truth about what it did.
 *
 * `audit.infleqt.io` was in the repo's Caddyfile before its DNS record existed.
 * Until 2026-12-27 that one host put the whole Caddyfile back on every apply,
 * so a security limit merged days earlier never reached production; the run
 * ended in rollback advice that hid every other failure; and a container
 * crashing in a loop was reported as `Started`.
 *
 * The script is RUN here in its real modes, against a VM that is a directory:
 * fake `gcloud`, `docker`, `caddy`, `curl` and `nslookup` on PATH. The answers
 * the fake `nslookup` gives are busybox 1.36's own, recorded from the real
 * binary against a local DNS server.
 *
 * `DNS_PENDING` is empty while every host has its record, so the cases about a
 * listed host run a copy of the script that lists the audit host.
 */
import { spawnSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

// Each case runs the whole script, some through twenty looks at the containers.
jest.setTimeout(60_000);

const REPO_ROOT = path.resolve(__dirname, '../..');
const APPLY = path.join(REPO_ROOT, 'deploy/apply.sh');
const REPO_CADDYFILE = fs.readFileSync(path.join(REPO_ROOT, 'deploy/caddy/Caddyfile'), 'utf8');
const VM_IP = '34.140.180.255';
const AUDIT = 'audit.infleqt.io';
/** Listed too, until its record exists. Here it has one, so only AUDIT waits. */
const NEW_APP = 'app.infleqt.io';
/** A host the repo serves that is not in DNS_PENDING. */
const PROVING = 'legacy-mcp-proving.34-140-180-255.sslip.io';

type Dns = 'none' | 'nodata' | 'servfail' | 'half' | 'timeout' | `addr:${string}`;
const HEAD = 'Server:\t\t127.0.0.11\nAddress:\t127.0.0.11:53\n\n';
function nslookupSays(host: string, dns: Dns): string {
    const nx = `** server can't find ${host}: NXDOMAIN\n\n`;
    if (dns === 'none') return HEAD + nx + nx;
    if (dns === 'nodata') return `${HEAD}Non-authoritative answer:\n\nNon-authoritative answer:\n\n`;
    if (dns === 'servfail') return HEAD + `** server can't find ${host}: SERVFAIL\n\n`.repeat(2);
    // One of the two questions got no reply.
    if (dns === 'half') return `${HEAD}Non-authoritative answer:\n\n*** Can't find ${host}: No answer\n\n`;
    if (dns === 'timeout') return ';; connection timed out; no servers could be reached\n\n';
    return `${HEAD}Non-authoritative answer:\nName:\t${host}\nAddress: ${dns.slice(5)}\n\nNon-authoritative answer:\n\n`;
}

/** The repo's Caddyfile without one site block: from its first line to the closing brace at the line start. */
function withoutHost(host: string): string {
    const start = REPO_CADDYFILE.indexOf(`\n${host} {\n`) + 1;
    const close = '\n}\n';
    const end = REPO_CADDYFILE.indexOf(close, start);
    if (start === 0 || end === -1) throw new Error(`the Caddyfile has no block for ${host}`);
    return REPO_CADDYFILE.slice(0, start) + REPO_CADDYFILE.slice(end + close.length);
}

/** The script with the audit host on its DNS_PENDING list, and nothing else changed. */
function listingAudit(): string {
    const src = fs.readFileSync(APPLY, 'utf8');
    const list = /^DNS_PENDING=\((?:\)|[\s\S]*?\n\))$/m;
    if (!list.test(src)) throw new Error('deploy/apply.sh has no DNS_PENDING list');
    return src.replace(list, `DNS_PENDING=(\n    "${AUDIT}|2026-12-27|the owner adds its A record"\n)`);
}

const roots: string[] = [];
afterAll(() => roots.forEach((r) => fs.rmSync(r, { recursive: true, force: true })));

type Opts = {
    /** The Caddyfile the VM serves before the run. */
    live?: string;
    dns?: Record<string, Dns>;
    /** Hosts nothing answers for, and hosts that answer 503. */
    down?: string[];
    broken?: string[];
    /** The reload that fails: 1 is the push's, 2 the restore's. */
    reloadFails?: number[];
    /** `cp` of a file onto this path silently does nothing, or fails. */
    backupLost?: boolean;
    restoreCopyFails?: boolean;
    /** The move onto the live Caddyfile writes 200 bytes and fails, as on a full disk. */
    pushCutShort?: boolean;
    /** Caddy cannot list the hostnames of the file it has just loaded. */
    hostsUnreadable?: boolean;
    /** Hosts that answer only once a reload that Caddy ACTED on found their record. */
    needCertificate?: string[];
    /** `docker compose up -d` fails, as on an unhealthy dependency. */
    upFails?: boolean;
    /** Per service, what docker says at each look; the last one repeats. */
    services?: Record<string, string[]>;
    defines?: string[];
};

function fakeVm(o: Opts = {}) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'apply-outcome-'));
    roots.push(root);
    const at = (...p: string[]) => path.join(root, ...p);
    for (const d of ['bin', 'vm/caddy', 'container/etc', 'container/tmp', 'home/.ssh', 'dns', 'services', 'tmp']) fs.mkdirSync(at(d), { recursive: true });
    fs.symlinkSync(at('vm/caddy'), at('container/etc/caddy'));
    fs.writeFileSync(at('home/.ssh/google_compute_engine'), '');
    fs.writeFileSync(at('vm/caddy/Caddyfile'), o.live ?? withoutHost(AUDIT));
    fs.writeFileSync(at('loaded'), o.live ?? withoutHost(AUDIT));
    const compose = `services:\n${(o.defines ?? ['app', 'worker', 'a2a-grpc', 'collab']).map((n) => `  ${n}:\n    image: x\n`).join('')}`;
    fs.writeFileSync(at('vm/docker-compose.prod.yml'), `# live\n${compose}`);
    fs.writeFileSync(at('vm/docker-compose.prod.yml.bak.20261201-000000'), compose);
    const setDns = (host: string, dns: Dns) => fs.writeFileSync(at('dns', host), nslookupSays(host, dns));
    for (const [host, dns] of Object.entries({ [AUDIT]: 'none' as Dns, [NEW_APP]: `addr:${VM_IP}` as Dns, ...o.dns })) setDns(host, dns);
    const services: Record<string, string[]> = { worker: ['running healthy 0'], 'a2a-grpc': ['running healthy 0'], collab: ['running healthy 0'], ...o.services };
    for (const [name, looks] of Object.entries(services)) fs.writeFileSync(at('services', name), looks.map((l) => `${l}\n`).join(''));

    const exe = (name: string, body: string) => fs.writeFileSync(at('bin', name), `#!/usr/bin/env bash\n${body}\n`, { mode: 0o755 });
    exe('sudo', 'exec "$@"');
    exe('chown', 'exit 0');
    exe('sleep', 'exit 0');
    exe(
        'gcloud',
        `kind="$2"; cmd=""; args=()
while [ $# -gt 0 ]; do case "$1" in --command) cmd="$2"; shift ;; --zone) shift ;; --*|compute|ssh|scp) ;; *) args+=("$1") ;; esac; shift; done
# The staging paths are per second, so two suites at once would share them.
here() { printf %s "$1" | sed "s#/tmp/Caddyfile\\.\\(validate\\|new\\)#$ROOT&#g"; }
if [ "$kind" = scp ]; then exec cp "\${args[0]}" "$(here "\${args[1]#*:}")"; fi
cmd="$(here "$cmd")"
exec bash -c "$cmd"`,
    );
    exe(
        'cp',
        `dest="\${!#}"
${o.backupLost ? 'case "$dest" in *Caddyfile.bak.*) exit 1 ;; esac' : ''}
${o.restoreCopyFails ? 'case "$*" in *Caddyfile.bak.*" "*/Caddyfile) exit 1 ;; esac' : ''}
exec /bin/cp "$@"`,
    );
    exe('mv', `${o.pushCutShort ? 'case "$2" in */caddy/Caddyfile) head -c 200 "$1" > "$2"; rm -f "$1"; exit 1 ;; esac' : ''}\nexec /bin/mv "$@"`);
    exe(
        'docker',
        `case "$1" in
compose) ${o.upFails ? 'case "$*" in *" up -d") echo "dependency failed to start: container inflect-pgbouncer-1 is unhealthy" >&2; exit 1 ;; esac' : ''} ;;
cp) exec /bin/cp "$2" "$ROOT/container\${3#*:}" ;;
exec) shift 2; [ "$1" = rm ] && exec rm -f "$ROOT/container\${!#}"; exec "$@" ;;
ps) all="$*"; s="\${all##*service=}"; [ -s "$ROOT/services/$s" ] && echo "id-$s" ;;
inspect) s="\${!#}"; f="$ROOT/services/\${s#id-}"; head -n 1 "$f"; if [ "$(wc -l < "$f")" -gt 1 ]; then sed -i 1d "$f"; fi ;;
esac
exit 0`,
    );
    exe('nslookup', 'cat "$ROOT/dns/$1" 2>/dev/null || { echo ";; connection timed out; no servers could be reached"; exit 1; }');
    exe(
        'caddy',
        `sub="$1"; all="$*"; while [ $# -gt 0 ]; do [ "$1" = --config ] && cfg="$2"; shift; done
case "$sub" in
validate) echo "Valid configuration" ;;
adapt) ${o.hostsUnreadable ? '[ -s "$ROOT/reloads" ] && exit 1' : ':'}; grep -oE '^[a-z0-9.-]+\\.(bg|io) \\{' "$ROOT/container$cfg" | sed 's/ {//; s/.*/"&"/' ;;
reload) echo x >> "$ROOT/reloads"; case " ${(o.reloadFails ?? []).join(' ')} " in *" $(wc -l < "$ROOT/reloads" | tr -d ' ') "*) echo "Error: rejected"; exit 1 ;; esac
    # Caddy ignores a reload of the config it already runs, unless forced.
    case "$all" in *--force*) ;; *) cmp -s "$ROOT/container$cfg" "$ROOT/loaded" && exit 0 ;; esac
    cp "$ROOT/container$cfg" "$ROOT/loaded"; grep -lF ' ${VM_IP}' "$ROOT"/dns/* > "$ROOT/certificates" ;;
esac
exit 0`,
    );
    exe(
        'curl',
        `url=""; for a in "$@"; do case "$a" in http*) url="$a" ;; esac; done
case "$url" in *external-ip) printf '${VM_IP}'; exit 0 ;; esac
host="\${url#*://}"; host="\${host%%/*}"
echo "$url" >> "$ROOT/asked"
case " ${(o.down ?? []).join(' ')} " in *" $host "*) printf 000; exit 6 ;; esac
case " ${(o.broken ?? []).join(' ')} " in *" $host "*) printf 503; exit 22 ;; esac
case " ${(o.needCertificate ?? []).join(' ')} " in *" $host "*) grep -q "/$host$" "$ROOT/certificates" 2>/dev/null || { printf 000; exit 35; } ;; esac
printf 200`,
    );
    fs.mkdirSync(at('deploy'));
    for (const f of ['lib', 'caddy', 'docker-compose.prod.yml']) fs.symlinkSync(path.join(REPO_ROOT, 'deploy', f), at('deploy', f));
    fs.writeFileSync(at('deploy/apply.sh'), listingAudit());
    const list = (f: string) => (fs.existsSync(at(f)) ? fs.readFileSync(at(f), 'utf8').split('\n').filter(Boolean) : []);
    const run = (env: Record<string, string>, script = at('deploy/apply.sh')) => {
        const p = spawnSync('bash', [script], {
            encoding: 'utf8',
            env: { NODE_ENV: 'test', PATH: `${at('bin')}:/usr/bin:/bin`, HOME: at('home'), ROOT: root, REMOTE_DIR: at('vm'), APPLY_PUBLIC_LOG: '1', IAP_BACKOFF_SECONDS: '0', ...env },
        });
        const out = `${p.stdout}${p.stderr}`.replace(/\x1b\[[0-9;]*m/g, '');
        return { status: p.status, out, asked: list('asked'), caddyfile: fs.readFileSync(at('vm/caddy/Caddyfile'), 'utf8') };
    };
    return { run, at, setDns, live: o.live ?? withoutHost(AUDIT) };
}

const PREFLIGHT = { CADDY_ONLY: '1' };
const WRITE = { CADDY_ONLY: '1', CONFIRM: '1' };

describe('a hostname listed as waiting for its DNS record', () => {
    it('is named by the preflight, and does not put the Caddyfile back', () => {
        const pre = fakeVm().run(PREFLIGHT);
        expect(pre.out).toMatch(/audit\.infleqt\.io has no DNS record yet and will be left UNCHECKED \(listed 2026-12-27: /);
        expect(pre.status).toBe(0);

        const r = fakeVm({ down: [AUDIT] }).run(WRITE);
        expect(r.out).toContain(`${AUDIT} waits for its DNS record: NOT checked`);
        expect(r.status).toBe(0);
        expect(r.caddyfile).toBe(REPO_CADDYFILE);
        expect(r.asked.filter((u) => new URL(u).hostname === AUDIT)).toEqual([]);
        // Every other host is asked, as before.
        expect(r.asked).toContain('https://app.inflect.bg/');
    });

    it('a name that exists with no address counts as no record', () => {
        expect(fakeVm({ dns: { [AUDIT]: 'nodata' }, down: [AUDIT] }).run(WRITE).status).toBe(0);
    });

    it('is checked fully once it has an address: not answering puts the old file back', () => {
        const vm = fakeVm({ dns: { [AUDIT]: `addr:${VM_IP}` }, down: [AUDIT] });
        const r = vm.run(WRITE);
        expect(r.out).toContain(`did not answer after the reload: ${AUDIT}`);
        expect(r.status).toBe(1);
        expect(r.caddyfile).toBe(vm.live);
    });

    it.each(['servfail', 'half', 'timeout'] as Dns[])('a lookup that failed (%s) excuses nothing', (dns) => {
        // Served already, so only the check after the push can say anything.
        const r = fakeVm({ live: REPO_CADDYFILE.replace('import app_site', 'import app_site # older'), dns: { [AUDIT]: dns }, down: [AUDIT] }).run(WRITE);
        expect(r.out).not.toContain('NOT checked');
        expect(r.status).toBe(1);
        // Added by this push, it is refused before anything is written.
        const vm = fakeVm({ dns: { [AUDIT]: dns } });
        const added = vm.run(WRITE);
        expect(added.out).toContain('UNKNOWN, not "no record"');
        expect([added.status, added.caddyfile]).toEqual([1, vm.live]);
    });

    it('is refused before the write when its new record names another machine', () => {
        const vm = fakeVm({ dns: { [AUDIT]: 'addr:192.0.2.7' } });
        const r = vm.run(WRITE);
        expect(r.out).toContain(`names 192.0.2.7, not this VM (${VM_IP})`);
        expect([r.status, r.caddyfile]).toEqual([1, vm.live]);
    });

    it('is refused the same way when the live file already has it', () => {
        // The host answers, so only the address can tell.
        const r = fakeVm({ live: REPO_CADDYFILE, dns: { [AUDIT]: 'addr:104.21.5.9' } }).run(WRITE);
        expect(r.out).toContain(`the DNS record of ${AUDIT} names 104.21.5.9, not this VM (${VM_IP})`);
        expect([r.status, r.asked]).toEqual([1, []]);
        expect(fakeVm({ live: REPO_CADDYFILE, dns: { [AUDIT]: `addr:${VM_IP}` } }).run(WRITE).status).toBe(0);
    });

    it('gets its certificate when the unchanged file is applied again after the record appears', () => {
        const vm = fakeVm({ needCertificate: [AUDIT] });
        expect(vm.run(WRITE).status).toBe(0);
        vm.setDns(AUDIT, `addr:${VM_IP}`);
        const r = vm.run(WRITE);
        expect(r.out).toContain('unchanged');
        expect(r.out).toContain(`${AUDIT} -> 200`);
        expect(r.status).toBe(0);
    });
});

describe('a hostname that is not on the list', () => {
    it('is what the audit host is in the real script, now that it has its record', () => {
        const live = REPO_CADDYFILE.replace('import app_site', 'import app_site # older');
        const lost = fakeVm({ live, dns: { [AUDIT]: 'none' }, down: [AUDIT] });
        const r = lost.run(WRITE, APPLY);
        expect(r.out).toContain(`did not answer after the reload: ${AUDIT}`);
        expect([r.status, r.caddyfile]).toEqual([1, live]);
        expect(fakeVm({ live, dns: { [AUDIT]: `addr:${VM_IP}` } }).run(WRITE, APPLY).status).toBe(0);
    });

    it('is refused before the write when the push adds it and it has no record', () => {
        const vm = fakeVm({ live: withoutHost(PROVING), dns: { [PROVING]: 'none' } });
        const r = vm.run(WRITE);
        expect(r.out).toContain(`${PROVING} is new and has no DNS record`);
        expect([r.status, r.caddyfile]).toEqual([1, vm.live]);
        expect(fakeVm({ live: withoutHost(PROVING), dns: { [PROVING]: `addr:${VM_IP}` } }).run(WRITE).status).toBe(0);
    });

    it('is never excused after the push, whatever its record says', () => {
        const vm = fakeVm({ dns: { 'app.inflect.bg': 'none' }, down: ['app.inflect.bg'] });
        const r = vm.run(WRITE);
        expect(r.out).toContain('did not answer after the reload: app.inflect.bg');
        expect([r.status, r.caddyfile]).toEqual([1, vm.live]);
    });
});

describe('the Caddyfile restore is checked and reported', () => {
    const DOWN = { down: ['app.inflect.bg'] };

    it('says restored only when the previous file is back and reloaded', () => {
        expect(fakeVm(DOWN).run(WRITE).out).toMatch(/restored: the previous file \([0-9a-f]{12}\) is back and caddy reloaded it/);
        const rejected = fakeVm({ reloadFails: [1] });
        const r = rejected.run(WRITE);
        expect(r.out).toContain('restored: the previous file');
        expect([r.status, r.caddyfile]).toEqual([1, rejected.live]);
    });

    it.each([
        ['the copy fails', { ...DOWN, restoreCopyFails: true }, 'RESTORE FAILED: what the push wrote is still in place'],
        ['the reload fails', { ...DOWN, reloadFails: [2] }, 'RESTORE FAILED: the previous file is back, but caddy did not reload it'],
    ])('says RESTORE FAILED when %s', (_what, o, message) => {
        const r = fakeVm(o).run(WRITE);
        expect(r.out).toContain(message);
        expect(r.out).not.toContain('restored: the previous file');
        expect(r.status).toBe(1);
    });

    it.each([
        ['lands cut short', { pushCutShort: true }, 'did not land on the VM'],
        ['serves hostnames that cannot be read', { ...DOWN, hostsUnreadable: true }, 'could not be read, so none could be asked'],
    ])('puts the previous file back when the new one %s', (_what, o, message) => {
        const vm = fakeVm(o);
        const r = vm.run(WRITE);
        expect(r.out).toContain(message);
        expect(r.out).toContain('restored: the previous file');
        expect([r.status, r.caddyfile]).toEqual([1, vm.live]);
    });

    it('pushes nothing when the backup is not a copy of the live file', () => {
        const vm = fakeVm({ backupLost: true });
        const r = vm.run(WRITE);
        expect(r.out).toContain('Nothing was pushed.');
        expect([r.status, r.caddyfile]).toEqual([1, vm.live]);
    });
});

describe('the containers no origin answers for', () => {
    const rollback = (o: Opts) => fakeVm(o).run({ ROLLBACK: '1', CONFIRM: '1' });

    it('passes when all are healthy, naming each', () => {
        const r = rollback({ services: { worker: ['running starting 0', 'running healthy 0'] } });
        for (const s of ['worker', 'a2a-grpc', 'collab']) expect(r.out).toContain(`OK   ${s}: running, healthy, 0 restart(s)`);
        expect(r.status).toBe(0);
    });

    it.each([
        ['restarting', ['running starting 0', 'restarting starting 3'], 'a2a-grpc: restarting'],
        ['between two crashes at the last look', ['running starting 1', 'running starting 6'], 'a2a-grpc: running, starting, 6 restart(s), 1 at the first look'],
        ['unhealthy', ['running unhealthy 0'], 'a2a-grpc: running, unhealthy'],
        ['exited', ['exited unhealthy 0'], 'a2a-grpc: exited'],
        ['missing', [], 'a2a-grpc: missing'],
    ])('fails by name on one that is %s', (_what, looks, message) => {
        const r = rollback({ services: { 'a2a-grpc': looks } });
        expect(r.out).toContain(`FAIL ${message}`);
        expect(r.out).toContain('not running healthy: a2a-grpc.');
        expect(r.status).toBe(1);
    });

    it('calls one still in its start period not yet known, not failed', () => {
        const r = rollback({ services: { worker: ['running starting 0'] } });
        expect(r.out).toContain('worker: running and still starting. NOT YET KNOWN');
        expect(r.out).toContain("NOT YET KNOWN, still starting: worker. Run the VM check 'containers'");
        expect(r.status).toBe(0);
    });

    it('is still asked about when `up -d` fails, and the rollback names both', () => {
        const r = rollback({ upFails: true, services: { worker: ['exited none 0'] } });
        expect(r.out).toContain('docker compose up -d: FAILED');
        expect(r.out).toContain('not running healthy: worker.');
        expect(r.out).toContain('restored, but what is named above FAILED');
        expect(r.status).toBe(1);
    });

    it('does not expect a service the restored file does not define', () => {
        const r = rollback({ services: { collab: [] }, defines: ['app', 'worker', 'a2a-grpc'] });
        expect(r.out).not.toContain('collab');
        expect(r.status).toBe(0);
    });
});

describe('the closing report of a full apply', () => {
    /** The script's own definitions and its own last part, without the pushes between. */
    function closing(o: Opts, flags: string) {
        const vm = fakeVm(o);
        const src = listingAudit();
        const start = src.indexOf('\n# Every mode below but DRY_RUN reaches the VM');
        const end = src.lastIndexOf('\ncompose_up\nhealth_verify\nservices_verify\n');
        expect(start).toBeGreaterThan(0);
        expect(end).toBeGreaterThan(start);
        fs.writeFileSync(vm.at('deploy/tail.sh'), `${src.slice(0, start)}\n${flags}\n${src.slice(end)}`);
        return vm.run({}, vm.at('deploy/tail.sh'));
    }

    it('succeeds while only the listed host waits, and says it was not checked', () => {
        const r = closing({ down: [AUDIT] }, 'HOST_CONFIG_FAILED=0; CADDY_FAILED=0');
        expect(r.out).toContain(`NOT checked, waiting for a DNS record: ${AUDIT}`);
        expect(r.out).toContain('deploy OK');
        expect(r.status).toBe(0);
    });

    it('says it was checked when its record appeared during the run', () => {
        const r = closing({ dns: { [AUDIT]: `addr:${VM_IP}` } }, `HOST_CONFIG_FAILED=0; CADDY_FAILED=0; UNCHECKED=" ${PROVING} ${AUDIT}"`);
        expect(r.out).toContain(`OK   https://${AUDIT}/api/readyz`);
        expect(r.out).toContain(`NOT checked, waiting for a DNS record: ${PROVING}\n`);
    });

    it('says which container nobody could judge yet', () => {
        const r = closing({ services: { worker: ['running starting 0'] } }, 'HOST_CONFIG_FAILED=0; CADDY_FAILED=0');
        expect(r.out.slice(r.out.indexOf('── result ──'))).toContain('deploy OK');
        expect(r.out).toContain("NOT YET KNOWN, still starting: worker. Run the VM check 'containers'");
        expect(r.status).toBe(0);
    });

    it('is written when `up -d` itself fails, naming it and every other failed part', () => {
        const r = closing({ upFails: true }, 'HOST_CONFIG_FAILED=1; CADDY_FAILED=1');
        expect(r.out).toContain('error class: dependency failed to start');
        for (const part of ['docker compose up -d: FAILED', 'host config: FAILED', 'Caddyfile: FAILED', 'To roll back:']) expect(r.out).toContain(part);
        // The origins and the containers are still asked.
        expect(r.out).toContain('OK   https://app.inflect.bg/api/readyz');
        expect(r.out).toContain('OK   worker: running, healthy');
        expect(r.status).toBe(1);
    });

    it('names every part that failed, whichever failed first', () => {
        const r = closing({ broken: ['app.inflect.bg'], services: { worker: ['exited none 0'] } }, 'HOST_CONFIG_FAILED=1; CADDY_FAILED=1');
        expect(r.out).toContain('no 200 from /api/readyz on: https://app.inflect.bg');
        expect(r.out).toContain('not running healthy: worker.');
        expect(r.out).toContain('host config: FAILED');
        expect(r.out).toContain('Caddyfile: FAILED');
        expect(r.status).toBe(1);
        // The real status, once.
        expect(r.out).toContain('FAIL https://app.inflect.bg/api/readyz → 503\n');
    });

    it('advises no rollback when the containers and the origins are well', () => {
        const r = closing({}, 'HOST_CONFIG_FAILED=0; CADDY_FAILED=1');
        expect(r.out).not.toMatch(/roll back/i);
        expect(r.out).toContain('containers and origins: none failed');
        expect(r.status).toBe(1);
    });

    it('writes no answer as 000, once', () => {
        const r = closing({ down: ['app.inflect.bg'] }, 'HOST_CONFIG_FAILED=0; CADDY_FAILED=0');
        expect(r.out).toContain('FAIL https://app.inflect.bg/api/readyz → 000\n');
    });
});

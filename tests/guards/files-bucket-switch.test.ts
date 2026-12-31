/**
 * Moving production's files to the bucket (docs/runbooks/files-bucket.md): what
 * the compose file says before and after, and the `VM apply` actions that do it.
 *
 * Merging and applying must change nothing until the owner has put the bucket's
 * key on the server AND run `files-bucket-on`; every step must refuse out of
 * order; and turning it on must undo itself when the app does not come back. So
 * the compose file is RESOLVED, and `remote.sh` is RUN against a fake VM.
 */
import { spawnSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as yaml from 'js-yaml';

import { codeOf } from '../helpers/source-blocks';

const ROOT = path.resolve(__dirname, '../..');
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const DAY = 86_400_000;

describe('the compose file', () => {
    type EnvFile = string | { path: string; required?: boolean };
    const services = Object.entries(
        (yaml.load(read('deploy/docker-compose.prod.yml')) as { services: Record<string, { env_file?: EnvFile[]; environment?: Record<string, unknown> }> }).services,
    ).filter(([, s]) => s.env_file?.some((f) => f === './.env.prod'))
        // js-yaml leaves a merge key as it is written; compose merges it.
        .map(([name, s]) => [name, { ...s, environment: { ...(s.environment?.['<<'] as object), ...s.environment } as Record<string, unknown> }] as const);

    it('gives every container of the app the bucket’s settings, empty until the key is on the server', () => {
        expect(services.map(([name]) => name).sort()).toEqual(['a2a-grpc', 'app', 'collab', 'worker']);
        for (const [name, { environment }] of services) {
            expect([name, environment.S3_BUCKET, environment.S3_ENDPOINT, environment.S3_REGION])
                .toEqual([name, '${S3_ACCESS_KEY_ID:+inflect-files-hazel}', 'https://storage.googleapis.com', 'auto']);
        }
    });

    it('names no store itself: .env.prod does, and .env.file-store after it, when that file exists', () => {
        for (const [name, { env_file: files, environment }] of services) {
            expect([name, 'STORAGE_PROVIDER' in environment]).toEqual([name, false]);
            expect([name, files]).toEqual([name, ['./.env.prod', { path: './.env.file-store', required: false }]]);
        }
    });

    it('its bucket is the one VM check proves, and the actions recreate exactly these containers', () => {
        expect(/^FILES_BUCKET=(\S+)$/m.exec(read('deploy/vm-check/remote.sh'))?.[1]).toBe('inflect-files-hazel');
        const recreated = /^FILE_STORE_SERVICES=\(([^)]*)\)$/m.exec(read('deploy/vm-apply/remote.sh'))?.[1].split(' ');
        expect(recreated?.sort()).toEqual(services.map(([name]) => name).sort());
    });

    it('the build ships the program the actions run', () => {
        expect(codeOf(read('scripts/build-worker.mjs'))).toMatch(/entryPoints: \['scripts\/files-to-bucket-main\.ts'\],\s*outfile: 'dist\/files-to-bucket\.mjs'/);
    });
});

/** The containers of the app that write files. */
const ALL = ['app', 'worker', 'a2a-grpc', 'collab'];

interface Vm {
    /** What .env.file-store holds; absent: the bucket was never turned on. */
    store?: string;
    /** The containers that write to the bucket now; absent: as the file says, so all or none. */
    running?: string[];
    /** The running containers have no bucket settings. */
    notConnected?: boolean;
    /** The app comes back ready with these stores only. */
    readyWith?: Array<'s3' | 'local'>;
    /** Programs that fail: `probe`, `copy`, `rows`, … (`copy --confirm` for the write alone). */
    failing?: string[];
    notConfigured?: boolean;
    /** The compose file is from before this existed. */
    oldCompose?: boolean;
}

function act(action: string, vm: Vm = {}) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'files-bucket-switch-'));
    try {
        const file = path.join(root, '.env.file-store');
        if (vm.store !== undefined) fs.writeFileSync(file, vm.store);
        fs.writeFileSync(path.join(root, 'docker-compose.prod.yml'), vm.oldCompose ? 'services: {}\n' : read('deploy/docker-compose.prod.yml'));
        const bin = path.join(root, 'bin');
        fs.mkdirSync(bin);
        const onS3 = vm.running ?? (/^STORAGE_PROVIDER=s3$/m.test(vm.store ?? '') ? ALL : []);
        fs.writeFileSync(path.join(root, 'running'), onS3.join('\n'));
        fs.writeFileSync(path.join(bin, 'sleep'), '#!/usr/bin/env bash\n', { mode: 0o755 });
        fs.writeFileSync(
            path.join(bin, 'docker'),
            `#!/usr/bin/env bash
args="$*"
fails() { case "|${(vm.failing ?? []).join('|')}|" in *"|$1|"*) return 0 ;; esac; return 1; }
case "$args" in
    *" up -d "*) echo "up \${args##* up -d }" >> "${root}/did"
        if grep -qx STORAGE_PROVIDER=s3 "${file}"; then printf '%s\\n' ${ALL.join(' ')}; fi > "${root}/running"
        echo "Container inflect-app-1 Started"; echo "SECRET=in a warning" ;;
    *"api/readyz"*)
        store="$(sed -n 's/^STORAGE_PROVIDER=//p' "${file}")"
        [ "$store" = s3 ] && want=ok || want=skipped
        case " ${(vm.readyWith ?? ['s3', 'local']).join(' ')} " in *" $store "*) [ "\${args##* }" = "$want" ] ;; *) exit 1 ;; esac ;;
    *'"$STORAGE_PROVIDER" = s3'*) service="\${args#* exec -T }"; grep -qx "\${service%% *}" "${root}/running" ;;
    *" exec -T "*) exit ${vm.notConnected ? 1 : 0} ;;
    *" run --rm "*)
        what="\${args#*dist/}"; what="\${what#files-to-bucket.mjs }"; echo "$what" >> "${root}/did"
        echo '{"level":30,"key":"tenants/t1/evidence"}'
        case "$what" in
            file-store-probe.mjs) if [ -n "${vm.notConfigured ? 1 : ''}" ]; then echo "[file-store-probe] NOT CONFIGURED: S3_BUCKET not set."; exit 0; fi; what=probe; name=file-store-probe ;;
            *) name=files-to-bucket ;;
        esac
        if fails "$what"; then echo "[$name] RESULT: it failed"; exit 1; fi
        echo "[$name] RESULT: it worked" ;;
esac
`,
            { mode: 0o755 },
        );
        const script = read('deploy/vm-apply/remote.sh').split('/opt/inflect').join(root);
        const r = spawnSync('bash', ['-c', script, 'remote.sh', action, root], { env: { NODE_ENV: 'test', PATH: `${bin}:/usr/bin:/bin` }, encoding: 'utf8' });
        const did = fs.existsSync(path.join(root, 'did')) ? fs.readFileSync(path.join(root, 'did'), 'utf8').trim().split('\n') : [];
        const after = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null;
        const mode = fs.existsSync(file) ? fs.statSync(file).mode & 0o777 : null;
        return { status: r.status, out: r.stdout + r.stderr, did, after, mode, store: after === null ? null : /^STORAGE_PROVIDER=(.*)$/m.exec(after)?.[1] };
    } finally {
        fs.rmSync(root, { recursive: true, force: true });
    }
}

const UP = 'up --no-deps --pull never app worker a2a-grpc collab';
const ON = 'STORAGE_PROVIDER=s3\n';
const movedDaysAgo = (days: number) => `${ON}# every record moved ${new Date(Date.now() - days * DAY).toISOString().replace(/\.\d+Z$/, 'Z')}\n`;

describe('files-copy', () => {
    it('reports, then copies; its preflight only reports', () => {
        expect(act('files-copy')).toMatchObject({ status: 0, did: ['copy', 'copy --confirm'], store: null });
        expect(act('files-copy-preflight')).toMatchObject({ status: 0, did: ['copy'] });
    });

    it('refuses while the running app could not delete a copy from the bucket', () => {
        const r = act('files-copy', { notConnected: true });
        expect(r).toMatchObject({ status: 1, did: [] });
        expect(r.out).toContain('Nothing was changed');
    });

    it('shows the program’s own lines and withholds every other', () => {
        const { out } = act('files-copy-preflight');
        expect(out.split('\n').filter(Boolean)).toEqual(['  RESULT: it worked', '  [1 line(s) withheld: this log is public]']);
    });
});

describe('files-bucket-on', () => {
    it('proves the bucket first, then sends new files there by one line and a recreate on the same image', () => {
        const r = act('files-bucket-on');
        expect(r).toMatchObject({ status: 0, store: 's3', did: ['file-store-probe.mjs', UP], mode: 0o600 });
        expect(r.out).not.toContain('SECRET');
    });

    it('its preflight changes nothing', () => {
        expect(act('files-bucket-on-preflight')).toMatchObject({ status: 0, store: null, did: ['file-store-probe.mjs'] });
    });

    it.each<[string, Vm]>([
        ['the bucket fails its check', { failing: ['probe'] }],
        ['the bucket is not configured', { notConfigured: true }],
        ['the running app has no bucket settings', { notConnected: true }],
        ['the compose file on the VM is older than this', { oldCompose: true }],
    ])('refuses, and changes nothing, when %s', (_why, vm) => {
        const r = act('files-bucket-on', vm);
        expect(r.status).toBe(1);
        expect(r.store).toBeNull();
        expect(r.did.filter((d) => d.startsWith('up'))).toEqual([]);
    });

    it('undoes itself when the app does not come back ready with the bucket', () => {
        const r = act('files-bucket-on', { readyWith: ['local'] });
        expect(r).toMatchObject({ status: 1, store: 'local', did: ['file-store-probe.mjs', UP, UP] });
        expect(r.out).toContain('undoing it');
    });

    it('does nothing when it is on already, and keeps the day the records moved', () => {
        const before = movedDaysAgo(3);
        expect(act('files-bucket-on', { store: before })).toMatchObject({ status: 0, after: before, did: [] });
    });

    it.each([[[]], [['app']], [['worker', 'a2a-grpc', 'collab']]])('finishes a run that was cut after it wrote the file (on the bucket so far: %j)', (running) => {
        const r = act('files-bucket-on', { store: ON, running });
        expect(r).toMatchObject({ status: 0, store: 's3', did: ['file-store-probe.mjs', UP] });
        expect(r.out).not.toContain('nothing to do');
        expect(act('files-bucket-on', { store: ON, running, readyWith: ['local'] })).toMatchObject({ status: 1, store: 'local', did: ['file-store-probe.mjs', UP, UP] });
    });

    it('does not say it is done while the app is not ready with the bucket', () => {
        expect(act('files-bucket-on', { store: ON, readyWith: ['local'] })).toMatchObject({ status: 1, store: 'local' });
    });
});

describe('files-bucket-off', () => {
    it('sends new files to the disk again, and says it was once on', () => {
        // The file stays: `rollback` reads it to refuse a compose file without a bucket.
        expect(act('files-bucket-off', { store: movedDaysAgo(3) })).toMatchObject({ status: 0, store: 'local', did: [UP], after: expect.not.stringContaining('moved') });
    });
    it('does nothing when it is not on', () => {
        expect(act('files-bucket-off')).toMatchObject({ status: 0, store: null, did: [] });
    });
    it('finishes a run that was cut after it wrote the file', () => {
        expect(act('files-bucket-off', { store: 'STORAGE_PROVIDER=local\n', running: ['worker'] })).toMatchObject({ status: 0, store: 'local', did: [UP] });
    });
});

describe('files-rows', () => {
    it('copies the difference first, then moves the records, and notes the day once', () => {
        const r = act('files-rows', { store: ON });
        expect(r).toMatchObject({ status: 0, did: ['copy --confirm', 'rows --confirm'], store: 's3' });
        expect(r.after?.match(/^# every record moved \d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/gm)).toHaveLength(1);
        const before = movedDaysAgo(12);
        expect(act('files-rows', { store: before }).after).toBe(before);
    });

    it.each(['copy --confirm', 'rows --confirm'])('still tries the records, but notes no day, when `%s` left something', (failing) => {
        expect(act('files-rows', { store: ON, failing: [failing] })).toMatchObject({ status: 1, after: ON, did: ['copy --confirm', 'rows --confirm'] });
    });

    it.each<[string, Vm]>([['never on', {}], ['off again', { store: 'STORAGE_PROVIDER=local\n' }]])('refuses while new files go to the disk (%s)', (_name, vm) => {
        for (const action of ['files-rows-preflight', 'files-rows']) expect(act(action, vm)).toMatchObject({ status: 1, did: [] });
    });

    it('it and files-remove-local refuse while one container still writes to the disk, whatever the file says', () => {
        for (const action of ['files-rows-preflight', 'files-rows', 'files-remove-local-preflight', 'files-remove-local']) {
            expect(act(action, { store: movedDaysAgo(40), running: ALL.filter((s) => s !== 'worker') }))
                .toMatchObject({ status: 1, did: [], out: expect.stringContaining('only 3 of the app\'s 4 containers') });
        }
    });
});

describe('files-remove-local', () => {
    it('refuses before 30 days have passed since every record named the bucket', () => {
        for (const action of ['files-remove-local-preflight', 'files-remove-local']) {
            expect(act(action, { store: movedDaysAgo(29) })).toMatchObject({ status: 1, did: [], out: expect.stringContaining('29 day(s)') });
            expect(act(action, { store: ON })).toMatchObject({ status: 1, did: [] });
            expect(act(action, { store: 'STORAGE_PROVIDER=local\n' })).toMatchObject({ status: 1, did: [] });
        }
    });

    it('then reports, and removes only if the report found nothing in the way', () => {
        expect(act('files-remove-local', { store: movedDaysAgo(30) })).toMatchObject({ status: 0, did: ['remove-local', 'remove-local --confirm'] });
        expect(act('files-remove-local', { store: movedDaysAgo(30), failing: ['remove-local'] })).toMatchObject({ status: 1, did: ['remove-local'] });
        expect(act('files-remove-local-preflight', { store: movedDaysAgo(30) })).toMatchObject({ status: 0, did: ['remove-local'] });
    });
});

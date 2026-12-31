/**
 * What the owner sets the files bucket up with (docs/runbooks/files-bucket.md).
 *
 * The CORS file decides which sites a browser may upload from, so it has to name
 * the hostnames production is served on, and nothing wider. The bucket's name is
 * written in three places that must be one name. And `store-key.sh` handles the
 * one secret of the whole set-up: it is RUN here, against a fake VM, because
 * what matters is what reaches the file, the screen and a command line.
 */
import { spawnSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

const ROOT = path.resolve(__dirname, '../..');
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const json = (rel: string) => JSON.parse(read(rel));

describe('the bucket’s settings', () => {
    it('a browser may upload from the real hostnames Caddy serves, and from nowhere else', () => {
        const vhosts = [...read('deploy/caddy/Caddyfile').matchAll(/^([a-z0-9.-]+\.[a-z]+) \{$/gm)].map((m) => m[1]);
        // The IP-derived names are a fallback and a fixture; nobody works on them.
        const real = vhosts.filter((h) => !h.endsWith('.sslip.io'));
        expect(real.length).toBeGreaterThan(0);
        const cors = json('deploy/files-bucket/cors.json');
        expect(cors).toHaveLength(1);
        expect([...cors[0].origin].sort()).toEqual(real.map((h) => `https://${h}`).sort());
        expect(cors[0].method).toEqual(['PUT']);
    });

    it('the only lifecycle rule ends unfinished uploads: none deletes a stored file', () => {
        expect(json('deploy/files-bucket/lifecycle.json')).toEqual({
            rule: [{ action: { type: 'AbortIncompleteMultipartUpload' }, condition: { age: 8 } }],
        });
    });

    it('the size alert watches the bucket the check proves', () => {
        const bucket = /^FILES_BUCKET=(\S+)$/m.exec(read('deploy/vm-check/remote.sh'))?.[1];
        expect(bucket).toBeTruthy();
        const [{ conditionThreshold }] = json('infra/alerts/policies/files-bucket-size.json').conditions;
        expect(/bucket_name="([^"]+)"/.exec(conditionThreshold.filter)?.[1]).toBe(bucket);
    });
});

describe('store-key.sh', () => {
    /** What Google shows once, with the characters a real one has. */
    const SHOWN_ONCE = 'aB3/cD+eF==';
    const NEW_ID = 'GOOG1ENEWKEY';
    /** The VM is a directory; `gcloud` logs its arguments and runs what it would send there. */
    interface Fake {
        env: string;
        args?: string[];
        /** What becomes of sending the key: refused, or written and then the connection breaks. */
        sending?: 'refused' | 'cut';
        /** The VM answers nothing after that. */
        thenSilent?: boolean;
    }
    function run(opts: Fake) {
        const root = fs.mkdtempSync(path.join(os.tmpdir(), 'files-bucket-key-'));
        try {
            const vm = path.join(root, 'vm');
            const bin = path.join(root, 'bin');
            fs.mkdirSync(vm);
            fs.mkdirSync(bin);
            fs.writeFileSync(path.join(vm, '.env.prod'), opts.env, { mode: 0o600 });
            fs.writeFileSync(path.join(bin, 'sudo'), '#!/usr/bin/env bash\nexec "$@"\n', { mode: 0o755 });
            fs.writeFileSync(path.join(bin, 'sleep'), '#!/usr/bin/env bash\n', { mode: 0o755 });
            fs.writeFileSync(
                path.join(bin, 'gcloud'),
                `#!/usr/bin/env bash
printf '%s\\n' "$*" >> "${root}/calls"
case "$1 $2 $3" in
    "storage hmac create") printf '%s\\t%s\\n' '${NEW_ID}' '${SHOWN_ONCE}' ;;
    "storage hmac "*) ;;
    "compute ssh "*)
        for a in "$@"; do cmd="$a"; done
        [ ! -e "${root}/silent" ] || exit 255
        case "$cmd" in *"read -r id"*)
            ${opts.thenSilent ? `touch "${root}/silent"` : ''}
            ${{ refused: 'cat >/dev/null; exit 1', cut: 'bash -c "$cmd"; exit 255', none: '' }[opts.sending ?? 'none']} ;;
        esac
        exec bash -c "$cmd" ;;
esac
`,
                { mode: 0o755 },
            );
            const script = read('deploy/files-bucket/store-key.sh').split('/opt/inflect').join(vm);
            const r = spawnSync('bash', ['-c', script, 'store-key.sh', ...(opts.args ?? [])], {
                env: { NODE_ENV: 'test', PATH: `${bin}:/usr/bin:/bin`, HOME: root }, encoding: 'utf8', input: '',
            });
            const files = fs.readdirSync(vm).sort();
            return {
                status: r.status,
                shown: r.stdout + r.stderr,
                calls: fs.readFileSync(path.join(root, 'calls'), 'utf8'),
                env: fs.readFileSync(path.join(vm, '.env.prod'), 'utf8'),
                modes: files.map((f) => fs.statSync(path.join(vm, f)).mode & 0o777),
                backups: files.filter((f) => f.startsWith('.env.prod.bak.')).map((f) => fs.readFileSync(path.join(vm, f), 'utf8')),
                files,
            };
        } finally {
            fs.rmSync(root, { recursive: true, force: true });
        }
    }

    const BEFORE = 'DATA_ENCRYPTION_KEY=keep-me\nSTORAGE_PROVIDER=local';

    it('adds the two lines, keeps every other, and never shows the secret or puts it on a command line', () => {
        const r = run({ env: BEFORE });
        expect(r.status).toBe(0);
        expect(r.env).toBe(`${BEFORE}\nS3_ACCESS_KEY_ID=${NEW_ID}\nS3_SECRET_ACCESS_KEY=${SHOWN_ONCE}\n`);
        expect(r.shown).not.toContain(SHOWN_ONCE);
        expect(r.shown).not.toContain('keep-me');
        expect(r.calls).not.toContain(SHOWN_ONCE);
        // The live file and its backup, both for root alone.
        expect(r.backups).toEqual([BEFORE]);
        expect(r.files).toHaveLength(2);
        expect(r.modes).toEqual([0o600, 0o600]);
    });

    it('refuses when a key is set, before making another', () => {
        const env = `${BEFORE}\nS3_ACCESS_KEY_ID=OLD\nS3_SECRET_ACCESS_KEY=OLDSECRET\n`;
        const r = run({ env });
        expect(r.status).toBe(1);
        expect(r.env).toBe(env);
        expect(r.calls).not.toContain('hmac');
    });

    it('--replace puts the new key in place of the old one, once', () => {
        const r = run({ env: `S3_ACCESS_KEY_ID=OLD\nS3_SECRET_ACCESS_KEY=OLDSECRET\n${BEFORE}\n`, args: ['--replace'] });
        expect(r.status).toBe(0);
        expect(r.env).toBe(`${BEFORE}\nS3_ACCESS_KEY_ID=${NEW_ID}\nS3_SECRET_ACCESS_KEY=${SHOWN_ONCE}\n`);
        expect(r.calls).not.toContain('--deactivate');
    });

    const keyCalls = (calls: string) => calls.split('\n').filter((l) => l.startsWith('storage hmac')).map((l) => l.split(' ').slice(2, 4).join(' '));
    const OLD = `${BEFORE}\nS3_ACCESS_KEY_ID=GOOG1EOLDKEY\nS3_SECRET_ACCESS_KEY=OLDSECRET\n`;
    const NEW_LINES = `S3_ACCESS_KEY_ID=${NEW_ID}\nS3_SECRET_ACCESS_KEY=${SHOWN_ONCE}\n`;
    const SCRIPT = 'bash deploy/files-bucket/store-key.sh';

    it('deletes the key again when the VM did not take it, and names the command that works next', () => {
        const first = run({ env: BEFORE, sending: 'refused' });
        expect(first).toMatchObject({ status: 1, env: BEFORE });
        expect(keyCalls(first.calls)).toEqual([expect.stringContaining('create'), `update ${NEW_ID}`, `delete ${NEW_ID}`]);
        expect(first.shown).toMatch(new RegExp(`Run this again: ${SCRIPT}$`, 'm'));

        const replacing = run({ env: OLD, args: ['--replace'], sending: 'refused' });
        expect(replacing).toMatchObject({ status: 1, env: OLD });
        expect(replacing.shown).toMatch(new RegExp(`Run this again: ${SCRIPT} --replace$`, 'm'));
    });

    it('keeps the key when the connection broke after the VM had written it', () => {
        for (const [env, args] of [[BEFORE, []], [OLD, ['--replace']]] as const) {
            const r = run({ env, args: [...args], sending: 'cut' });
            expect(r).toMatchObject({ status: 0, env: `${BEFORE}\n${NEW_LINES}` });
            expect(keyCalls(r.calls)).toEqual([expect.stringContaining('create')]);
            expect(r.shown).toContain(`The key to keep: ${NEW_ID}`);
            expect(r.shown).not.toContain(SHOWN_ONCE);
        }
    });

    it('deletes nothing when the VM cannot say whether it has the key', () => {
        for (const sending of ['cut', 'refused'] as const) {
            const r = run({ env: OLD, args: ['--replace'], sending, thenSilent: true });
            expect(r.status).toBe(1);
            expect(keyCalls(r.calls)).toEqual([expect.stringContaining('create')]);
            expect(r.shown).toContain('NOT KNOWN');
            expect(r.shown).toContain(`${SCRIPT} --replace`);
        }
    });

    it('--replace names the key to turn off, and when', () => {
        const r = run({ env: OLD, args: ['--replace'] });
        expect(r.shown).toContain(`The key to keep: ${NEW_ID}`);
        expect(r.shown).toContain('GOOG1EOLDKEY, until the next `VM apply`');
        expect(r.shown).not.toContain('OLDSECRET');
    });
});

/**
 * These are read a year after the set-up, in a Cloud Shell that remembers none of
 * its names, and turning off the wrong key makes every file unreadable. So each
 * section's commands are RUN from nothing, against a `gcloud` that writes down
 * what it was asked.
 */
describe('looking after the bucket, from a new Cloud Shell', () => {
    it.each(['Changing the key', 'Turning the key off', 'Bringing back a deleted file'])('%s: its commands name the project, the account and the bucket', (title) => {
        const section = read('docs/runbooks/files-bucket.md').split(`\n## ${title}\n`)[1].split(/\n##? /)[0];
        const commands = [...section.matchAll(/```bash\n([\s\S]*?)```/g)].map((m) => m[1]).join('');
        const home = fs.mkdtempSync(path.join(os.tmpdir(), 'files-bucket-later-'));
        try {
            const bin = path.join(home, 'bin');
            fs.mkdirSync(bin);
            fs.writeFileSync(path.join(bin, 'git'), `#!/usr/bin/env bash\nmkdir -p "\${@: -1}/deploy/files-bucket"; echo 'echo "script $*" >> ${home}/calls' > "\${@: -1}/deploy/files-bucket/store-key.sh"\n`, { mode: 0o755 });
            fs.writeFileSync(path.join(bin, 'gcloud'), `#!/usr/bin/env bash\necho "$*" >> ${home}/calls\n`, { mode: 0o755 });
            const r = spawnSync('bash', ['--norc', '-euc', commands], { env: { NODE_ENV: 'test', PATH: `${bin}:/usr/bin:/bin`, HOME: home }, encoding: 'utf8' });
            expect([r.status, r.stderr]).toEqual([0, '']);
            const calls = fs.readFileSync(path.join(home, 'calls'), 'utf8').trim().split('\n');
            expect(calls[0]).toBe('config set project hazel-design-419410');
            expect(calls.filter((c) => /@\.|gs:\/\/\//.test(c))).toEqual([]);
            // Without --long, gcloud leaves the date it is asked to print empty.
            expect(calls.filter((c) => c.includes('timeCreated') && !c.includes(' --long '))).toEqual([]);
        } finally {
            fs.rmSync(home, { recursive: true, force: true });
        }
    });
});

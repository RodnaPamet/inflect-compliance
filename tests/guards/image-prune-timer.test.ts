/**
 * The unnamed-image prune (#6178): a daily host timer that removes the images
 * an app update leaves behind.
 *
 * Watchtower replaces the app image on every update. The replaced image loses
 * its name, and when Watchtower's own cleanup does not remove it, a 14.6 GB
 * copy stays. On 2026-12-08 three of them held 43 GB of the VM's disk.
 *
 * The timer runs unattended, so what it may remove is narrower than the
 * owner-approved `prune-images` action: only an image whose repository AND tag
 * are both `<none>`, that no container uses. Each assertion below is a property
 * one careless edit would undo with nothing failing at deploy time:
 *   - removing a named image (a pull just made, not yet started);
 *   - removing a digest-pinned image, which lists with tag `<none>`;
 *   - removing what a stopped container uses;
 *   - forcing;
 *   - carrying on when the container list cannot be read.
 *
 * The script is RUN here, against a fake `docker` on PATH, so its assertions
 * are on what it does.
 */
import { spawnSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

const REPO_ROOT = path.resolve(__dirname, '../..');
const SCRIPT = 'deploy/images/inflect-prune-unnamed.sh';
const SERVICE = 'deploy/images/inflect-prune-unnamed.service';
const TIMER = 'deploy/images/inflect-prune-unnamed.timer';
const read = (rel: string) => fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8');

/** Every value of `key=` in a unit file, comments skipped. */
function unitValues(rel: string, key: string): string[] {
    return read(rel)
        .split('\n')
        .filter((l) => !l.startsWith('#'))
        .map((l) => new RegExp(`^${key}=(.*)$`).exec(l)?.[1])
        .filter((v): v is string => v !== undefined);
}

const id = (n: number) => `sha256:${String(n).repeat(64).slice(0, 64)}`;

type Image = { id: string; repo: string; tag: string; size: string };
type Opts = {
    images: Image[];
    /** Containers, running or stopped, by the image id each uses. */
    containers?: string[];
    /** Ids docker refuses to remove (a parent of a used image). */
    refuse?: string[];
    /** `docker ps` fails. */
    psFails?: boolean;
};

function run(opts: Opts) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'image-prune-'));
    const bin = path.join(root, 'bin');
    fs.mkdirSync(bin);
    const calls = path.join(root, 'calls');
    const images = path.join(root, 'images');
    fs.writeFileSync(images, opts.images.map((i) => `${i.id} ${i.repo} ${i.tag} ${i.size}`).join('\n') + '\n');
    const containers = opts.containers ?? [];
    fs.writeFileSync(
        path.join(bin, 'docker'),
        [
            '#!/usr/bin/env bash',
            'printf "%s\\n" "$*" >> "$FAKE_CALLS"',
            'case "$1 $2" in',
            '  "ps -aq") [ -z "${FAKE_PS_FAILS:-}" ] || exit 1; for i in $(seq 1 "$FAKE_NCONT"); do echo "c$i"; done ;;',
            '  "inspect -f") n="${4#c}"; echo "$FAKE_CONTAINERS" | tr " " "\\n" | sed -n "${n}p" ;;',
            '  "images --all") [ "$*" = "images --all --no-trunc --format {{.ID}} {{.Repository}} {{.Tag}} {{.Size}}" ] || exit 9; cat "$FAKE_IMAGES" ;;',
            '  "system df") echo "Images 3 30GB 14GB (46%)" ;;',
            '  "image rm")',
            '    [ $# -eq 3 ] || exit 9',
            '    case " $FAKE_REFUSE " in *" $3 "*) echo "conflict: image has dependent child images" >&2; exit 1 ;; esac',
            '    grep -q "^$3 " "$FAKE_IMAGES" || { echo "Error: No such image: $3" >&2; exit 1; }',
            '    grep -v "^$3 " "$FAKE_IMAGES" > "$FAKE_IMAGES.n"; mv "$FAKE_IMAGES.n" "$FAKE_IMAGES" ;;',
            '  *) exit 9 ;;',
            'esac',
            '',
        ].join('\n'),
        { mode: 0o755 },
    );
    const p = spawnSync('bash', [path.join(REPO_ROOT, SCRIPT)], {
        env: {
            NODE_ENV: 'test',
            PATH: `${bin}:/usr/bin:/bin`,
            FAKE_CALLS: calls,
            FAKE_IMAGES: images,
            FAKE_NCONT: String(containers.length),
            FAKE_CONTAINERS: containers.join(' '),
            FAKE_REFUSE: (opts.refuse ?? []).join(' '),
            ...(opts.psFails ? { FAKE_PS_FAILS: '1' } : {}),
        },
        encoding: 'utf8',
    });
    const made = fs.existsSync(calls) ? fs.readFileSync(calls, 'utf8').split('\n').filter(Boolean) : [];
    fs.rmSync(root, { recursive: true, force: true });
    return {
        status: p.status,
        out: p.stdout.split('\n').filter(Boolean),
        removals: made.filter((c) => c.startsWith('image rm ')).map((c) => c.slice('image rm '.length)),
        calls: made,
    };
}

const APP_NEW: Image = { id: id(1), repo: 'ghcr.io/rodnapamet/inflect-compliance', tag: 'latest', size: '14.6GB' };
const APP_OLD: Image = { id: id(2), repo: '<none>', tag: '<none>', size: '14.6GB' };
const APP_OLDER: Image = { id: id(3), repo: '<none>', tag: '<none>', size: '14GB' };
const TEI_PINNED: Image = { id: id(4), repo: 'ghcr.io/rodnapamet/tei-embed', tag: '<none>', size: '1.2GB' };
const PULLED_NOT_STARTED: Image = { id: id(5), repo: 'redis', tag: '7-alpine', size: '60MB' };

describe('the unnamed-image prune, run against a fake docker', () => {
    it('removes the unnamed images no container uses, and nothing named', () => {
        const r = run({
            images: [APP_NEW, APP_OLD, APP_OLDER, TEI_PINNED, PULLED_NOT_STARTED],
            containers: [APP_NEW.id],
        });
        expect(r.status).toBe(0);
        expect(r.removals).toEqual([APP_OLD.id, APP_OLDER.id]);
        expect(r.out.filter((l) => l.includes(' summary: '))).toEqual([
            'image-prune: summary: removed 2; refused 0; kept 3; already gone 0',
        ]);
    });

    it('keeps an unnamed image a stopped container uses', () => {
        // `docker ps -aq` lists stopped containers too; the fake answers for
        // every container it lists, so this is the same path as a running one.
        const r = run({ images: [APP_OLD, APP_OLDER], containers: [APP_OLD.id] });
        expect(r.removals).toEqual([APP_OLDER.id]);
        expect(r.calls).toContain('ps -aq');
    });

    it('keeps a digest-pinned image even when nothing uses it (tag <none>, repository named)', () => {
        const r = run({ images: [TEI_PINNED] });
        expect(r.removals).toEqual([]);
    });

    it('counts a parent docker refuses as refused, and never forces', () => {
        const r = run({ images: [APP_OLD, APP_OLDER], refuse: [APP_OLD.id] });
        expect(r.removals).toEqual([APP_OLD.id, APP_OLDER.id]);
        expect(r.calls.filter((c) => /--force|\s-f(\s|$)|prune/.test(c) && !c.startsWith('inspect -f'))).toEqual([]);
        expect(r.out.filter((l) => l.includes(' summary: '))).toEqual([
            'image-prune: summary: removed 1; refused 1; kept 0; already gone 0',
        ]);
    });

    it('removes an id listed twice once', () => {
        const r = run({ images: [APP_OLD, APP_OLD] });
        expect(r.removals).toEqual([APP_OLD.id]);
    });

    it('removes nothing when the container list cannot be read', () => {
        const r = run({ images: [APP_OLD], psFails: true });
        expect(r.status).not.toBe(0);
        expect(r.removals).toEqual([]);
    });

    it('prints short ids, sizes and counts, never a repository name', () => {
        const r = run({ images: [APP_NEW, APP_OLD], containers: [APP_NEW.id] });
        expect(r.out.filter((l) => l.startsWith('image-prune: removed '))).toEqual([`image-prune: removed ${APP_OLD.id.slice(7, 19)} 14.6GB`]);
        expect(r.out.every((l) => l.startsWith('image-prune: '))).toBe(true);
        expect(r.out.filter((l) => l.includes('rodnapamet'))).toEqual([]);
    });
});

describe('the units', () => {
    it('the service runs the installed script through bash, once', () => {
        expect(unitValues(SERVICE, 'Type')).toEqual(['oneshot']);
        expect(unitValues(SERVICE, 'ExecStart')).toEqual(['/bin/bash /usr/local/lib/inflect-images/inflect-prune-unnamed.sh']);
        expect(unitValues(SERVICE, 'After')).toEqual(['docker.service']);
        expect(unitValues(SERVICE, 'NoNewPrivileges')).toEqual(['yes']);
    });

    it('the timer starts that service daily at 11:47 UTC, and catches up after downtime', () => {
        expect(unitValues(TIMER, 'OnCalendar')).toEqual(['*-*-* 11:47:00 UTC']);
        expect(unitValues(TIMER, 'Persistent')).toEqual(['true']);
        expect(unitValues(TIMER, 'Unit')).toEqual(['inflect-prune-unnamed.service']);
        expect(unitValues(TIMER, 'WantedBy')).toEqual(['timers.target']);
    });
});

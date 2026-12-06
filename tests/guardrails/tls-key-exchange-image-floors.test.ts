/**
 * The images that terminate and originate TLS stay at or above the release that
 * offers the hybrid post-quantum key exchange by default (#6086, step 1 of
 * #6085, docs/post-quantum-cryptography-design.md).
 *
 * WHY A FLOOR AND NOT A SETTING. Nothing in this repository chooses a TLS key
 * exchange group: the Caddyfile has no `tls` block and no code sets `ecdhCurve`.
 * `X25519MLKEM768` is offered because the upstream DEFAULTS offer it:
 *
 *   - Caddy 2.10.0 is the first release whose `defaultCurves`
 *     (modules/caddytls/values.go) lists `tls.X25519MLKEM768` first; 2.9.1 does
 *     not list it at all. Caddy terminates every browser connection.
 *   - Node 24.5.0 moved the bundled OpenSSL to 3.5, whose default groups
 *     include `X25519MLKEM768`; 24.7.0 added ML-KEM (`crypto.encapsulate`) and
 *     ML-DSA (`crypto.sign`), which later steps of #6085 use. Node makes every
 *     outbound call (webhooks, identity providers, integrations).
 *
 * A floating `caddy:2-alpine` or `node:24-alpine` cannot fall below those today,
 * but it says nothing about which release is meant, and an image built from a
 * stale cache or a mirror can be older than the tag's current target. So each
 * reference names an explicit minor, and this guard fails when that minor is
 * below the floor, or when a reference stops naming one.
 *
 * WHAT IT DOES NOT PROVE. A floor is a claim about SHAPE. That production
 * actually negotiates the hybrid group is a claim about CONDUCT, and only a
 * handshake can make it: `.github/workflows/tls-key-exchange.yml` offers the
 * edge `X25519MLKEM768` and nothing else, weekly. The last block below holds
 * that workflow's shape, not its result.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';

import { REPO_ROOT, repoRelativeFiles } from '../helpers/repo-files';

/** The lowest minor of each image that offers the hybrid group by default. */
const FLOORS = {
    caddy: { major: 2, minor: 10 },
    node: { major: 24, minor: 7 },
} as const;

type Repo = keyof typeof FLOORS;

interface Ref {
    readonly file: string;
    readonly repo: Repo;
    readonly tag: string;
}

/** Every `node:` / `caddy:` reference in a tracked Dockerfile or Compose file. */
function tlsImageRefs(): readonly Ref[] {
    const out: Ref[] = [];
    for (const rel of repoRelativeFiles()) {
        const isDockerfile = /(^|\/)Dockerfile($|\.)/.test(rel);
        const isCompose = /(^|\/)docker-compose[^/]*\.ya?ml$/.test(rel);
        if (!isDockerfile && !isCompose) continue;
        const text = fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8');
        for (const raw of text.split('\n')) {
            const line = raw.replace(/\s+#.*$/, '');
            const m = isDockerfile
                ? /^FROM\s+(node|caddy):(\S+?)(?:@\S+)?(?:\s+AS\s+\S+)?\s*$/i.exec(line)
                : /^\s*image:\s*["']?(node|caddy):([^\s"'@]+)/.exec(line);
            if (m) out.push({ file: rel, repo: m[1].toLowerCase() as Repo, tag: m[2] });
        }
    }
    return out;
}

/** `2.11-alpine` → {2, 11}; `24.23.0-alpine3.24` → {24, 23}; `2-alpine` → null. */
function minorOf(tag: string): { major: number; minor: number } | null {
    const m = /^(\d+)\.(\d+)(?:\.\d+)?(?:-|$)/.exec(tag);
    return m ? { major: Number(m[1]), minor: Number(m[2]) } : null;
}

function atOrAbove(v: { major: number; minor: number }, floor: { major: number; minor: number }): boolean {
    return v.major > floor.major || (v.major === floor.major && v.minor >= floor.minor);
}

describe('TLS images stay at or above the hybrid key-exchange floor (#6086)', () => {
    const refs = tlsImageRefs();

    it('finds the edge and the application images at all', () => {
        // The denominator. Every assertion below is green over an empty set.
        expect(refs.some((r) => r.repo === 'caddy' && r.file === 'deploy/docker-compose.prod.yml')).toBe(true);
        expect(refs.filter((r) => r.repo === 'node' && r.file === 'Dockerfile')).toHaveLength(3);
    });

    it('every reference names an explicit minor', () => {
        const floating = refs.filter((r) => minorOf(r.tag) === null).map((r) => `${r.file}: ${r.repo}:${r.tag}`);
        expect(floating).toEqual([]);
    });

    it('no reference is below its floor', () => {
        const below = refs
            .filter((r) => {
                const v = minorOf(r.tag);
                return v !== null && !atOrAbove(v, FLOORS[r.repo]);
            })
            .map((r) => `${r.file}: ${r.repo}:${r.tag} (floor ${FLOORS[r.repo].major}.${FLOORS[r.repo].minor})`);
        expect(below).toEqual([]);
    });

    it('reads tags the way the registry spells them', () => {
        // Positive and negative controls for the parser, so a regex that
        // matched nothing could not pass the floor check vacuously.
        expect(minorOf('2.11-alpine')).toEqual({ major: 2, minor: 11 });
        expect(minorOf('2.9.1-alpine')).toEqual({ major: 2, minor: 9 });
        expect(minorOf('24.23.0-alpine3.24')).toEqual({ major: 24, minor: 23 });
        expect(minorOf('2-alpine')).toBeNull();
        expect(minorOf('24-alpine')).toBeNull();
        expect(minorOf('latest')).toBeNull();
        expect(atOrAbove({ major: 2, minor: 9 }, FLOORS.caddy)).toBe(false);
        expect(atOrAbove({ major: 24, minor: 6 }, FLOORS.node)).toBe(false);
        expect(atOrAbove({ major: 26, minor: 0 }, FLOORS.node)).toBe(true);
    });
});

const ROOT = path.resolve(__dirname, '../..');
const WF = '.github/workflows/tls-key-exchange.yml';
const src = fs.readFileSync(path.join(ROOT, WF), 'utf8');

describe('the weekly handshake check exists and offers only the hybrid group', () => {

    it('is scheduled, not dispatch-only', () => {
        expect(src).toMatch(/^\s+schedule:\s*$/m);
        expect(src).toMatch(/^\s+- cron:\s*'[^']+'/m);
        expect(src).toMatch(/^\s+workflow_dispatch:/m);
    });

    it('offers X25519MLKEM768 and no other group', () => {
        const groups = [...src.matchAll(/-groups\s+(\S+)/g)].map((m) => m[1]);
        expect(groups).toEqual(['X25519MLKEM768']);
    });

    it('runs its client in a digest-pinned image', () => {
        expect(src).toMatch(/image:\s*alpine:\d+\.\d+@sha256:[0-9a-f]{64}/);
    });

    it('raises an issue when it fails or is cancelled', () => {
        expect(src).toMatch(/if:\s*\$\{\{\s*failure\(\)\s*\|\|\s*cancelled\(\)\s*\}\}/);
        expect(src).toMatch(/issues:\s*write/);
    });
});

/**
 * The code sandbox's image agrees with the policy, the staging protocol, the
 * publish workflow and the pin.
 *
 * Agent code execution, Step 1 (`docs/agent-code-execution-design.md`). Five
 * files describe one sandbox, and nothing but this holds them together:
 *
 *   deploy/code-runner/Dockerfile          the image: the uid, /work, no pip
 *   deploy/code-runner/code-runner         the entrypoint: the caps it enforces
 *   deploy/code-runner/smoke.sh            how the image is proved before push
 *   src/lib/agentic/openshell/code-policy.ts    the uid and the writable path
 *   src/lib/agentic/openshell/code-staging.ts   the caps and the protocol
 *
 * A disagreement between them surfaces only inside a real sandbox, where it
 * reads as a gateway problem — the lesson of the collector image (#6200,
 * #6208, #6275), whose guard this follows.
 *
 * @module guards/code-runner-image
 */
import * as fs from 'node:fs';
import * as path from 'node:path';

import {
    CODE_RUNNER_IMAGE_REPO,
    PINNED_CODE_RUNNER_IMAGE,
    codeRunnerSandboxTemplate,
} from '@/lib/agentic/openshell/code-runner-image';
import { CODE_INPUT_DIR, CODE_OUTPUT_DIR, CODE_RUN_AS_USER, CODE_WORK_DIR } from '@/lib/agentic/openshell/code-policy';
import {
    CODE_INPUT_MAX_BYTES,
    CODE_INPUT_MAX_FILES,
    CODE_INPUT_NAME,
    CODE_OUTPUT_MAX_BYTES,
    CODE_OUTPUT_MAX_FILES,
    CODE_OUTPUT_NAME,
    CODE_PROGRAM_MAX_BYTES,
    CODE_RUNNER_COLLECT_ARGS,
    CODE_RUNNER_ENTRYPOINT,
    CODE_RUNNER_RUN_ARGS,
    CODE_STAGING_MAX_BYTES,
    READBACK_TRUNCATED_MARKER,
} from '@/lib/agentic/openshell/code-staging';
import { REPO_ROOT } from '../helpers/repo-files';

const DOCKERFILE = 'deploy/code-runner/Dockerfile';
const ENTRYPOINT = 'deploy/code-runner/code-runner';
const SMOKE = 'deploy/code-runner/smoke.sh';
const REQUIREMENTS = 'deploy/code-runner/requirements.txt';
const WORKFLOW = '.github/workflows/code-runner-image.yml';

const read = (rel: string): string => fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8');

/** Dockerfile instructions with their continuation lines joined and comments dropped. */
function instructions(df: string): string[] {
    const out: string[] = [];
    let cur = '';
    for (const raw of df.split('\n')) {
        const line = raw.trim();
        if (cur === '' && (line === '' || line.startsWith('#'))) continue;
        cur += (cur ? ' ' : '') + line.replace(/\\$/, '').trim();
        if (!line.endsWith('\\')) {
            out.push(cur);
            cur = '';
        }
    }
    return out;
}

/** `NAME = <int>` and `NAME = '<str>'` / `r'<str>'` assignments at the top of the entrypoint. */
function pythonConstants(src: string): Record<string, string | number> {
    const out: Record<string, string | number> = {};
    for (const line of src.split('\n')) {
        const num = /^([A-Z_]+) = (\d+)$/.exec(line);
        if (num) out[num[1]] = Number(num[2]);
        const str = /^([A-Z_]+) = '([^']*)'$/.exec(line);
        if (str) out[str[1]] = str[2];
        const re = /^([A-Z_]+) = re\.compile\(r'([^']*)'\)$/.exec(line);
        if (re) out[re[1]] = re[2];
    }
    return out;
}

describe('the image is the one the policy describes', () => {
    const df = read(DOCKERFILE);
    const steps = instructions(df);

    it('the base is Python 3.12, pinned by DIGEST', () => {
        const from = steps.find((s) => s.startsWith('FROM '))?.slice(5) ?? '';
        expect({
            python312: /^python:3\.12-slim@/.test(from),
            byDigest: /@sha256:[0-9a-f]{64}$/.test(from),
            onlyOneStage: steps.filter((s) => s.startsWith('FROM ')).length,
        }).toEqual({ python312: true, byDigest: true, onlyOneStage: 1 });
    });

    it('bakes a passwd entry for the policy\'s uid and creates /work owned by it', () => {
        const uid = /^ARG CODE_UID=(\d+)$/m.exec(df)?.[1];
        const users = steps.join('\n');
        expect({
            uidMatchesThePolicy: uid === CODE_RUN_AS_USER,
            passwdEntry: /useradd --uid "\$\{CODE_UID\}"/.test(users),
            workCreatedForTheUid: users.includes(`install -d -m 0700 -o "\${CODE_UID}" -g coderunner ${CODE_WORK_DIR};`),
        }).toEqual({ uidMatchesThePolicy: true, passwdEntry: true, workCreatedForTheUid: true });
    });

    it('installs only hashed wheels, then removes every package manager', () => {
        const run = steps.filter((s) => s.startsWith('RUN ')).join('\n');
        expect({
            requireHashes: /pip install [^\n]*--require-hashes/.test(run),
            onlyBinary: /pip install [^\n]*--only-binary ':all:'/.test(run),
            uninstallsPip: /pip uninstall -y pip/.test(run),
            deletesEnsurepip: run.includes('rm -rf /usr/local/lib/python3.12/ensurepip'),
            assertsPipGone: run.includes("! python3 -c 'import pip'"),
        }).toEqual({ requireHashes: true, onlyBinary: true, uninstallsPip: true, deletesEnsurepip: true, assertsPipGone: true });
    });

    it('every requirement is pinned to one version and carries a hash', () => {
        const req = read(REQUIREMENTS);
        const blocks = req.split(/\n(?=[a-z0-9])/i).filter((b) => /^[a-z0-9]/i.test(b));
        const names = blocks.map((b) => b.split(/\s/)[0]);
        expect({
            count: blocks.length > 5,
            allPinned: names.every((n) => /^[a-z0-9._-]+==[0-9][0-9a-z.]*$/i.test(n)),
            allHashed: blocks.every((b) => /--hash=sha256:[0-9a-f]{64}/.test(b)),
            analysisSet: ['pandas', 'numpy', 'scipy', 'matplotlib', 'openpyxl'].filter(
                (p) => !names.some((n) => n.startsWith(`${p}==`)),
            ),
        }).toEqual({ count: true, allPinned: true, allHashed: true, analysisSet: [] });
    });

    it('declares a command, clears the entrypoint, and sets no USER (#6200)', () => {
        expect({
            entrypointCleared: steps.includes('ENTRYPOINT []'),
            command: steps.includes('CMD ["/bin/bash"]'),
            noUser: steps.some((s) => s.startsWith('USER ')),
        }).toEqual({ entrypointCleared: true, command: true, noUser: false });
    });

    it('copies the entrypoint to the path the staging protocol execs', () => {
        expect(steps).toContain(`COPY code-runner ${CODE_RUNNER_ENTRYPOINT}`);
        expect({ run: [...CODE_RUNNER_RUN_ARGS], collect: [...CODE_RUNNER_COLLECT_ARGS] }).toEqual({
            run: ['run'],
            collect: ['collect'],
        });
    });
});

describe('the entrypoint enforces the caps the TypeScript side assumes', () => {
    const src = read(ENTRYPOINT);
    const c = pythonConstants(src);

    it('runs isolated, so nothing the program left in /work is imported by the next call', () => {
        expect(src.split('\n')[0]).toBe('#!/usr/local/bin/python3 -I');
    });

    it('the sizes and counts are the same numbers on both sides', () => {
        expect({
            PROGRAM_MAX_BYTES: c.PROGRAM_MAX_BYTES,
            INPUT_MAX_FILES: c.INPUT_MAX_FILES,
            INPUT_MAX_BYTES: c.INPUT_MAX_BYTES,
            STAGING_MAX_BYTES: c.STAGING_MAX_BYTES,
            OUTPUT_MAX_FILES: c.OUTPUT_MAX_FILES,
            OUTPUT_MAX_BYTES: c.OUTPUT_MAX_BYTES,
        }).toEqual({
            PROGRAM_MAX_BYTES: CODE_PROGRAM_MAX_BYTES,
            INPUT_MAX_FILES: CODE_INPUT_MAX_FILES,
            INPUT_MAX_BYTES: CODE_INPUT_MAX_BYTES,
            STAGING_MAX_BYTES: CODE_STAGING_MAX_BYTES,
            OUTPUT_MAX_FILES: CODE_OUTPUT_MAX_FILES,
            OUTPUT_MAX_BYTES: CODE_OUTPUT_MAX_BYTES,
        });
    });

    it('the paths, the marker and the name rules are the same on both sides', () => {
        expect({
            WORK: c.WORK,
            IN_DIR: c.IN_DIR,
            OUT_DIR: c.OUT_DIR,
            TRUNCATED_MARKER: c.TRUNCATED_MARKER,
            INPUT_MEMBER: c.INPUT_MEMBER,
            OUTPUT_NAME: c.OUTPUT_NAME,
        }).toEqual({
            WORK: CODE_WORK_DIR,
            IN_DIR: CODE_INPUT_DIR,
            OUT_DIR: CODE_OUTPUT_DIR,
            TRUNCATED_MARKER: READBACK_TRUNCATED_MARKER,
            // `buildStagingTar` writes `in/<name>.json` for a name passing CODE_INPUT_NAME.
            INPUT_MEMBER: `^in/${CODE_INPUT_NAME.source.slice(1, -1)}\\.json$`,
            OUTPUT_NAME: CODE_OUTPUT_NAME.source,
        });
    });

    it('the marker can never be a file the program wrote', () => {
        expect(CODE_OUTPUT_NAME.test(READBACK_TRUNCATED_MARKER)).toBe(false);
    });
});

describe('the smoke test runs the image the way the sandbox does', () => {
    const smoke = read(SMOKE);

    it('read-only root, /work the one writable path, the policy\'s uid, no network, no /dev/shm', () => {
        expect({
            uid: /^UID_PINNED=(\d+)$/m.exec(smoke)?.[1],
            readOnly: smoke.includes('--read-only'),
            workTmpfs: smoke.includes(`--tmpfs "${CODE_WORK_DIR}:rw,`),
            user: smoke.includes('--user "${UID_PINNED}:${UID_PINNED}"'),
            noNetwork: smoke.includes('--network none'),
            noShm: smoke.includes('--ipc none'),
        }).toEqual({
            uid: CODE_RUN_AS_USER,
            readOnly: true,
            workTmpfs: true,
            user: true,
            noNetwork: true,
            noShm: true,
        });
    });

    it('the workflow runs the smoke test, then the gate, then the push', () => {
        const wf = read(WORKFLOW);
        const at = (s: string) => wf.indexOf(s);
        expect({
            imageName: /IMAGE_NAME:\s*(\S+)/.exec(wf)?.[1] ?? '',
            order:
                at('deploy/code-runner/smoke.sh') > 0 &&
                at('deploy/code-runner/smoke.sh') < at('aquasecurity/trivy-action') &&
                at('aquasecurity/trivy-action') < at('docker push'),
            mainOnly: wf.includes("if: github.ref == 'refs/heads/main'"),
        }).toEqual({
            imageName: CODE_RUNNER_IMAGE_REPO.replace(/^ghcr\.io\//, ''),
            order: true,
            mainOnly: true,
        });
    });
});

describe('the pin', () => {
    it('is a digest of the image the publish workflow scanned on main, and boots by that digest', () => {
        /*
            The pin is set from the first `code-runner-image.yml` run on
            `main` (run 50437800138), read back from the registry. Moving it
            changes these two literals in the same diff, which is the point:
            a different image is a reviewed change, never a tag drifting.
        */
        expect(PINNED_CODE_RUNNER_IMAGE).toEqual({
            digest: 'sha256:2ad1096754a87bfeac88486eea0230a9bce754e9301a16a90eeeb50af62d9de0',
            tag: 'py3.12-20261219-cf9c67a99',
        });
        expect(codeRunnerSandboxTemplate(PINNED_CODE_RUNNER_IMAGE)).toEqual({
            image: `${CODE_RUNNER_IMAGE_REPO}@${PINNED_CODE_RUNNER_IMAGE.digest}`,
            environment: {},
        });
    });

    it('a template is built only from a sha256 digest, and sends it by digest', () => {
        const digest = `sha256:${'a'.repeat(64)}`;
        expect(codeRunnerSandboxTemplate({ digest, tag: 'py3.12-x' })).toEqual({
            image: `${CODE_RUNNER_IMAGE_REPO}@${digest}`,
            environment: {},
        });
        expect(() => codeRunnerSandboxTemplate({ digest: 'py3.12-latest', tag: 'x' })).toThrow(/not a sha256 digest/);
    });
});

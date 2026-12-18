/**
 * The collector image's instruction set, and its agreement with the POLICY.
 *
 * `deploy/collector/Dockerfile` builds the sandbox image the cloud-posture
 * collector runs in (#5331). Four of the assertions below exist because the
 * thing they hold was WRONG when this image was first built and running it is
 * what found each one — a Dockerfile that builds is not a Dockerfile that works:
 *
 *   ENTRYPOINT []   `postgres:15` ships `docker-entrypoint.sh`, which exists to
 *                   bootstrap a server and then `exec "$@"`. Inherited, it took
 *                   the collector's own arguments as its own:
 *                   `exec: benchmark: not found`. The gateway hands a sandbox
 *                   `command: [file, ...args]`, so the entrypoint is interposed
 *                   in front of the collector's exec.
 *   PATH            an earlier version replaced the whole PATH to put
 *                   /usr/local/bin first and dropped
 *                   /usr/lib/postgresql/15/bin with it, so `initdb` was not
 *                   found and the wrapper died at its first stage.
 *   a passwd entry  `initdb` refuses a UID with no name, and the sandbox's root
 *                   filesystem is read-only, so the entry cannot be added at run
 *                   time.
 *   ltree           the full `IMPORT FOREIGN SCHEMA` fails without it —
 *                   `type "ltree" does not exist` — because at least one table
 *                   declares an ltree column.
 *
 * THE CROSS-FILE HALF IS THE POINT. The image and `collector-policy.ts` must
 * agree on the writable path and the UID, and nothing else makes them: the
 * policy names `/var/tmp/powerpipe` as the one `read_write` entry and `65532`
 * as `process.run_as_user`, and an image that writes elsewhere or runs as
 * another UID fails only inside a real sandbox, where the failure reads as a
 * gateway problem.
 *
 * @module guards/collector-image
 */
import * as fs from 'node:fs';
import * as path from 'node:path';

import { COLLECTOR_EGRESS_BINARIES } from '@/lib/agentic/openshell/collector-egress-binaries';
import { COLLECTOR_IMAGE_REPO, PINNED_COLLECTOR_IMAGES, collectorSandboxTemplate } from '@/lib/agentic/openshell/collector-image';
import { COLLECTOR_PROVIDERS, COLLECTOR_RUN_AS_USER, COLLECTOR_SCRATCH_DIR } from '@/lib/agentic/openshell/collector-policy';
import { REPO_ROOT } from '../helpers/repo-files';

const DOCKERFILE = 'deploy/collector/Dockerfile';
const WRAPPER = 'deploy/collector/powerpipe-wrapper';
const SMOKE = 'deploy/collector/smoke.sh';

const read = (rel: string): string => fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8');

/** Every `ARG NAME=value` the Dockerfile declares, as a map. */
function dockerArgs(df: string): Record<string, string> {
    const out: Record<string, string> = {};
    for (const line of df.split('\n')) {
        const m = /^ARG\s+([A-Za-z_][A-Za-z0-9_]*)=(.*)$/.exec(line.trim());
        if (m) out[m[1]] = m[2].trim();
    }
    return out;
}

describe('the collector image is built the way the sandbox will run it', () => {
    it('every provider has a DISTINCT digest pin whose tag names that same provider', () => {
        /*
            The pins are the record of what was scanned (#5331). Four ways this
            goes wrong silently, each asserted:

              a provider added to the policy with no pin  -> boots the gateway's
                  generic image, which has no powerpipe;
              a pin written as a TAG -> resolved by whoever pulls it, so "it ran
                  in the image we scanned" stops being checkable;
              one digest copy-pasted across providers -> an AWS collection runs
                  the GCP FDW and every query fails on a missing table;
              a digest filed under the wrong provider -> the same, but harder to
                  see. The TAG beside it carries the provider name, so the two
                  are cross-checked against each other.

            The repository is held equal to the publish workflow's IMAGE_NAME,
            because a pin pointing at a package nothing publishes to is a pin
            that can never be refreshed.
        */
        const digests = COLLECTOR_PROVIDERS.map((p) => PINNED_COLLECTOR_IMAGES[p]?.digest ?? '');
        const wf = read('.github/workflows/collector-image.yml');
        const imageName = /IMAGE_NAME:\s*(\S+)/.exec(wf)?.[1] ?? '';
        expect({
            missing: COLLECTOR_PROVIDERS.filter((p) => !PINNED_COLLECTOR_IMAGES[p]),
            allDigests: digests.every((d) => /^sha256:[0-9a-f]{64}$/.test(d)),
            allDistinct: new Set(digests).size === digests.length,
            tagNamesItsProvider: COLLECTOR_PROVIDERS.filter(
                (p) => !(PINNED_COLLECTOR_IMAGES[p]?.tag ?? '').startsWith(`${p}-`),
            ),
            repoMatchesTheWorkflow: COLLECTOR_IMAGE_REPO.endsWith(imageName),
        }).toEqual({
            missing: [],
            allDigests: true,
            allDistinct: true,
            tagNamesItsProvider: [],
            repoMatchesTheWorkflow: true,
        });
    });

    it('the binaries list names the image\'s postgres, not powerpipe', () => {
        // The cross-file agreement that makes the egress rule work at all: the
        // path must be the one THIS image provides. `postgres:15` puts it under
        // /usr/lib/postgresql/15/, and the Dockerfile is held to major 15 above
        // because the FDW ships only for pg14 and pg15 — so a base bump that
        // moved the major would strand this path.
        const df = read(DOCKERFILE);
        const major = /^FROM\s+postgres:(\d+)[@:]/m.exec(df)?.[1] ?? '';
        expect({
            isAbsolute: COLLECTOR_EGRESS_BINARIES.every((b) => b.startsWith('/')),
            namesPowerpipe: COLLECTOR_EGRESS_BINARIES.some((b) => b.endsWith('/powerpipe')),
            everyPathMatchesTheBaseMajor: COLLECTOR_EGRESS_BINARIES.every((b) =>
                b.includes(`/postgresql/${major}/`),
            ),
            notEmpty: COLLECTOR_EGRESS_BINARIES.length > 0,
        }).toEqual({
            isAbsolute: true,
            namesPowerpipe: false,
            everyPathMatchesTheBaseMajor: true,
            notEmpty: true,
        });
    });

    it('the base is pinned by DIGEST, not by a tag that moves', () => {
        const df = read(DOCKERFILE);
        const from = /^FROM\s+(\S+)/m.exec(df);
        expect({
            found: from !== null,
            // `postgres:15@sha256:…` — the tag is kept for readability and the
            // digest is what is fetched.
            pinnedByDigest: from !== null && /@sha256:[0-9a-f]{64}$/.test(from[1]),
            // The FDW assets are built for one Postgres MAJOR and their own
            // installer refuses a different one, so the major is not free.
            isPg15: from !== null && /^postgres:15[@:]/.test(from[1]),
        }).toEqual({ found: true, pinnedByDigest: true, isPg15: true });
    });

    it('every artefact it downloads is checksum-verified', () => {
        /*
            Two kinds of checksum, and the difference is recorded in the
            Dockerfile rather than smoothed over: powerpipe's is
            UPSTREAM-PUBLISHED (`checksums.txt` in its release), while the FDW
            releases publish none, so those three were recorded by this
            repository from the bytes it fetched. The weaker claim still pins
            the artefact against silent replacement.

            The assertion is on COUNTS: one `curl` that fetches an artefact must
            be matched by one `sha256sum -c`.
        */
        const df = read(DOCKERFILE);
        const fetches = (df.match(/curl -fsSLO/g) ?? []).length;
        const verifies = (df.match(/sha256sum -c -/g) ?? []).length;
        expect({ fetches, verifies, verifiedAll: fetches > 0 && fetches === verifies }).toEqual({
            fetches,
            verifies,
            verifiedAll: true,
        });
    });

    it('the FDW and the mod are pinned for EVERY provider the policy knows', () => {
        // `COLLECTOR_PROVIDERS` is the policy's list. A provider added there
        // with no pin here builds an image with no FDW, which fails only when
        // somebody runs that provider's benchmark.
        const args = dockerArgs(read(DOCKERFILE));
        const missing = COLLECTOR_PROVIDERS.flatMap((p) =>
            [`FDW_VERSION_${p}`, `FDW_SHA256_${p}`, `MOD_VERSION_${p}`].filter((k) => !args[k]),
        );
        const badSha = COLLECTOR_PROVIDERS.filter(
            (p) => !/^[0-9a-f]{64}$/.test(args[`FDW_SHA256_${p}`] ?? ''),
        );
        expect({ missing, badSha }).toEqual({ missing: [], badSha: [] });
    });

    it('the GCP pins are the ones the Vertex AI removal was measured at (#5331)', () => {
        /*
            The GCP policy drops `aiplatform.googleapis.com` on a MEASUREMENT of
            these two versions (2026-12-17): the mod queries no
            `gcp_vertex_ai_*` table, and the FDW dials Vertex AI only on
            regional `<location>-aiplatform.googleapis.com` hosts. Both are
            facts about a version. A bump re-opens them: re-run the measurement
            in `collector-policy.ts`'s note against the new pair (grep the mod
            for `gcp_vertex_ai`, read the FDW's `gcp/service.go`), then move
            these two values with it. If the new mod does query Vertex AI, the
            GCP collection fails closed until the policy admits what it dials.
        */
        const args = dockerArgs(read(DOCKERFILE));
        expect({ fdw: args.FDW_VERSION_gcp, mod: args.MOD_VERSION_gcp }).toEqual({
            fdw: 'v1.15.0',
            mod: 'v1.3.2',
        });
    });

    it('the image and the POLICY agree on the writable path and the UID', () => {
        /*
            The cross-file assertion. Nothing else holds these together, and a
            disagreement surfaces only inside a real sandbox:

              - the policy's single `read_write` entry is the scratch directory,
                and the wrapper creates PGDATA under it because the root
                filesystem is read-only there;
              - the policy's `process.run_as_user` is the UID the image bakes a
                passwd entry for, because `initdb` refuses a nameless UID.
        */
        const df = read(DOCKERFILE);
        const args = dockerArgs(df);
        const wrapper = read(WRAPPER);
        expect({
            dockerfileScratch: /COLLECTOR_SCRATCH=(\S+)/.exec(df)?.[1],
            wrapperDefaultScratch: /COLLECTOR_SCRATCH:-([^}]+)/.exec(wrapper)?.[1],
            uid: args.COLLECTOR_UID,
        }).toEqual({
            dockerfileScratch: COLLECTOR_SCRATCH_DIR,
            wrapperDefaultScratch: COLLECTOR_SCRATCH_DIR,
            uid: COLLECTOR_RUN_AS_USER,
        });
    });

    it('the TEMPLATE injects the environment the sandbox does not inherit', () => {
        /*
            A SANDBOX PROPAGATES NONE OF THE IMAGE'S `ENV` — #6275, measured
            2026-12-10 inside a real one. The supervisor builds the environment
            from scratch; exec'ing `/usr/bin/env` returned fifteen variables,
            all its own, and the wrapper died on its first line:

                /usr/local/bin/powerpipe: line 26: COLLECTOR_PROVIDER:
                        the image must set COLLECTOR_PROVIDER

            The image does set it. `docker run` propagates `ENV` and a sandbox
            does not, which is the one condition `smoke.sh` cannot reproduce —
            the third defect of this shape after #6200 and #6208.

            So the template restates them, and THIS is the cross-file assertion
            that keeps the restatement honest: the same job the writable-path
            and UID case does, because a drift between the Dockerfile's `ENV`
            and the template surfaces only inside a sandbox.
        */
        const df = read(DOCKERFILE);
        // Every `KEY=VALUE` the Dockerfile's ENV instructions declare, across
        // their line continuations.
        const envInDockerfile: Record<string, string> = {};
        for (const m of df.matchAll(/^ENV\s+([\s\S]*?)(?=\n(?:[A-Z]{3,}\s|#|$))/gm)) {
            for (const pair of m[1].matchAll(/([A-Z_][A-Z0-9_]*)=(\S+)/g)) {
                envInDockerfile[pair[1]] = pair[2];
            }
        }
        const template = collectorSandboxTemplate('aws');

        expect({
            // Each value the wrapper reads, as the IMAGE declares it.
            scratch: template.environment.COLLECTOR_SCRATCH,
            real: template.environment.POWERPIPE_REAL,
            modDir: template.environment.COLLECTOR_MOD_DIR,
            // And the provider comes from the argument, so the image and the
            // cloud it is told it is collecting for cannot disagree.
            provider: template.environment.COLLECTOR_PROVIDER,
        }).toEqual({
            scratch: envInDockerfile.COLLECTOR_SCRATCH,
            real: envInDockerfile.POWERPIPE_REAL,
            modDir: envInDockerfile.COLLECTOR_MOD_DIR,
            provider: 'aws',
        });

        // The denominator: the Dockerfile really was parsed. An empty map would
        // make every comparison above pass against `undefined`.
        expect(Object.keys(envInDockerfile).sort()).toEqual(
            expect.arrayContaining([
                'COLLECTOR_MOD_DIR',
                'COLLECTOR_SCRATCH',
                'PATH',
                'POWERPIPE_REAL',
            ]),
        );
    });

    it('the WRAPPER owns its PATH, and the template does not pretend to — #6279', () => {
        /*
            THE INJECTED PATH DID NOTHING, AND A GUARD CERTIFIED IT.

            Measured 2026-12-10 inside a real sandbox: of the five values
            `collectorSandboxTemplate` injected, four arrived and `PATH` alone
            was overridden by the supervisor's own

                PATH=/usr/local/bin:/usr/bin:/bin:/usr/local/games:/usr/games

            so `/usr/lib/postgresql/15/bin` stayed absent and the wrapper still
            died — `initdb: command not found`, one line past where it had
            failed before. The previous version of this case asserted the
            injected PATH carried that directory, which was true of the value
            and false of the sandbox: a guard over a field with no effect.

            So the assertion moves to the component that can actually fix it.
            The wrapper prepends the directory itself, and the template is held
            NOT to claim PATH — because re-adding it would restore a value that
            looks like a fix and is not.
        */
        const wrapper = read(WRAPPER);
        expect({
            wrapperPrependsPostgresBin:
                /^PATH="\/usr\/lib\/postgresql\/15\/bin:\$\{PATH\}"$/m.test(wrapper),
            andExportsIt: /^export PATH$/m.test(wrapper),
            // Prepended, not replaced: `${REAL}` and the mod install still
            // resolve through whatever the caller's PATH offers.
            keepsTheCallersPath: /\$\{PATH\}"$/m.test(wrapper),
        }).toEqual({
            wrapperPrependsPostgresBin: true,
            andExportsIt: true,
            keepsTheCallersPath: true,
        });

        // And the template claims no PATH, for every provider.
        for (const provider of COLLECTOR_PROVIDERS) {
            expect(collectorSandboxTemplate(provider).environment).not.toHaveProperty('PATH');
        }
    });

    it('the image CREATES the scratch directory it names, owned by the pinned UID', () => {
        /*
            NAMING THE PATH IS NOT PROVIDING IT — #6208, measured inside a real
            sandbox on 2026-12-09.

            The policy's `read_write` grant is a Landlock rule over a PATH, so it
            grants nothing when the path does not exist, and `read_only: ['/']`
            means nothing in the sandbox can create it:

                test -d /var/tmp/powerpipe   -> DIR_ABSENT
                test -w /var/tmp             -> PARENT_WRITABLE   (the mode bits lie)
                mkdir -p /var/tmp/powerpipe  -> Permission denied (Landlock refuses)

            The collector therefore had NO writable directory at all, and the
            wrapper's `initdb` into it fails at its first stage. The case above
            asserts the image and the policy AGREE on the path; this one asserts
            the path is actually there.

            Owned by the UID the policy pins, because the sandbox runs as that UID
            and a root-owned directory under a read-only root is the same failure
            one step later.
        */
        const df = read(DOCKERFILE);
        const install = /install -d -m 0700 -o "\$\{COLLECTOR_UID\}" -g \S+ "\$\{COLLECTOR_SCRATCH\}"/.test(df);
        expect({
            createsTheScratchDir: install,
            // Not a bare `mkdir`: the mode and the owner are the point, and
            // `install -d` is the one call that sets all three.
            usesABareMkdir: /mkdir\s+-p\s+"?\$\{COLLECTOR_SCRATCH\}/.test(df),
        }).toEqual({ createsTheScratchDir: true, usesABareMkdir: false });
    });

    it('the smoke test probes the scratch dir as the pinned UID, by WRITING', () => {
        /*
            #6208's runtime half, and the reason the static assertion above is not
            enough: every other check in `smoke.sh` runs as ROOT on a WRITABLE
            root filesystem, where the directory is created on demand by whatever
            needs it. That is exactly how an image shipping without it passed all
            of them.

            `test -w` is what lied under Landlock — it passed on `/var/tmp` while
            `mkdir` was denied — so the probe has to WRITE, and it has to run as
            the UID the policy pins rather than as root, which can write anywhere.
        */
        const smoke = read('deploy/collector/smoke.sh');
        expect({
            pinsTheSameUid: new RegExp(`UID_PINNED=${COLLECTOR_RUN_AS_USER}\\b`).test(smoke),
            runsAsThatUid: /--user "\$\{UID_PINNED\}"/.test(smoke),
            writes: /touch '\$\{SCRATCH\}\/\.smoke'/.test(smoke),
            andCleansUp: /rm -f '\$\{SCRATCH\}\/\.smoke'/.test(smoke),
        }).toEqual({ pinsTheSameUid: true, runsAsThatUid: true, writes: true, andCleansUp: true });
    });

    it('the base ENTRYPOINT is cleared, a COMMAND is declared, and no USER is', () => {
        /*
            All measured. The inherited entrypoint swallowed the command; and a
            `USER` directive would be a claim this image cannot keep, because
            the sandbox decides the UID through `process.run_as_user` and the
            image must work as whatever it is handed — the passwd entry is the
            agreement, not a `USER` line.

            THE CLEARED ENTRYPOINT AND THE DECLARED COMMAND ARE ONE ASSERTION,
            not two that happen to sit together — #6200. Clearing the first
            without the second leaves `Entrypoint=null Cmd=null`, and Docker
            refuses to create a container from such an image at all:

                docker create <image>
                Error response from daemon: no command specified

            The gateway's Docker driver creates its OWN container from the
            sandbox image to resolve the workload identity, so on 2026-12-09
            every sandbox booted from this image reached
            `IdentityResolutionFailed … no command specified`, `CreateSandbox`
            having already returned SUCCESS, and the `ExecSandbox` after it
            answered NOT_FOUND. A command on the spec does not help: the
            resolver's container is created independently of it.

            This guard is why the pair cannot drift apart again. The smoke test
            carries the runtime half (`docker create` with no command); every
            other check there hands the image a command, which is exactly how
            an image that declares none passed all of them.
        */
        const df = read(DOCKERFILE);
        const lines = df.split('\n').map((l) => l.trim());
        expect({
            clearsEntrypoint: lines.includes('ENTRYPOINT []'),
            declaresACommand: lines.some((l) => /^CMD\s*\[/.test(l)),
            declaresUser: lines.some((l) => /^USER\s/.test(l)),
            keepsPostgresOnPath: /^ENV PATH=.*\/usr\/lib\/postgresql\/15\/bin/m.test(df),
            bakesAPasswdEntry: /useradd --uid "\$\{COLLECTOR_UID\}"/.test(df),
        }).toEqual({
            clearsEntrypoint: true,
            declaresACommand: true,
            declaresUser: false,
            keepsPostgresOnPath: true,
            bakesAPasswdEntry: true,
        });
    });

    it('the smoke test creates a container with NO command — the check that was missing', () => {
        /*
            #6200's runtime half. A static `CMD` line is a claim about the
            Dockerfile; this is the claim about the IMAGE, and it is the only
            check in the smoke test that passes no command. Without it the
            suite is back to proving only that an explicitly-commanded run
            works, which it did throughout the defect.
        */
        const smoke = read('deploy/collector/smoke.sh');
        expect({
            createsWithNoCommand: /docker create "\$\{IMAGE\}"\)/.test(smoke),
            failsLoudly: /the image declares no command/.test(smoke),
            removesTheContainer: /docker rm -f "\$\{CID\}"/.test(smoke),
        }).toEqual({
            createsWithNoCommand: true,
            failsLoudly: true,
            removesTheContainer: true,
        });
    });

    it('it upgrades the base packages and removes gosu — without both, it cannot ship', () => {
        /*
            MEASURED on the first build of this image, 2026-12-08, with the
            publish workflow's exact Trivy settings (CRITICAL,HIGH,
            --ignore-unfixed, os+library):

                debian 13.8          HIGH 8                 openssl, zstd
                usr/local/bin/gosu   CRITICAL 1, HIGH 25    all stdlib v1.24.6

            With neither line the gate blocks and the image can never be
            published — so these two instructions are load-bearing, not hygiene.
            After both: zero findings, gate exit 0.

            `gosu` is the whole of the CRITICAL. It exists in the postgres base
            for one purpose — `docker-entrypoint.sh` drops from root to the
            `postgres` user with it — and this image clears that entrypoint and
            runs as the UID the policy pins, so nothing can reach it. Deleting
            an unused privilege-dropping binary from a sandbox image is the
            right answer on its own merits; the scan is what made it visible.

            Held together with the entrypoint assertion ABOVE on purpose: if
            somebody restores the base entrypoint, gosu stops being unreachable
            and the argument for deleting it collapses. Two cases failing at
            once is the signal to re-read both.
        */
        const df = read(DOCKERFILE);
        expect({
            upgradesBasePackages: /apt-get upgrade -y/.test(df),
            removesGosu: /rm -f \/usr\/local\/bin\/gosu/.test(df),
            // The removal is VERIFIED in the same layer, because the base could
            // reintroduce it at another path and `rm -f` on a missing file is
            // silent.
            verifiesTheRemoval: /! command -v gosu/.test(df),
        }).toEqual({ upgradesBasePackages: true, removesGosu: true, verifiesTheRemoval: true });
    });

    it('the mod is baked at BUILD time, so a run needs no github.com', () => {
        // A sandbox whose egress policy allows only the cloud API hosts cannot
        // reach github.com. A mod fetched at run time would make every
        // collection depend on an endpoint the policy does not list — and the
        // failure would look like a broken benchmark.
        const df = read(DOCKERFILE);
        const wrapper = read(WRAPPER);
        expect({
            installsAtBuild: /powerpipe mod install/.test(df),
            wrapperInstallsNothing: /powerpipe mod install/.test(wrapper),
            smokeRunsWithNoNetwork: /--network none/.test(read(SMOKE)),
        }).toEqual({ installsAtBuild: true, wrapperInstallsNothing: false, smokeRunsWithNoNetwork: true });
    });

    it('the wrapper keeps STDOUT for the collector and execs the real binary', () => {
        /*
            `powerpipe-core.ts` parses `--output json` from STDOUT. Every line
            the wrapper prints goes to stderr, and the smoke test proves it: a
            single stray stdout line, with every stage intact and 589 foreign
            tables imported, fails that test.

            `exec` matters too — without it the wrapper stays as the parent and
            the collector's timeout and signal handling apply to a shell rather
            than to powerpipe.
        */
        const wrapper = read(WRAPPER);
        const say = /^say\(\)\s*\{([^}]*)\}/m.exec(wrapper);
        expect({
            sayFound: say !== null,
            sayGoesToStderr: say !== null && />&2/.test(say[1]),
            execsTheRealBinary: /^exec "\$\{REAL\}" "\$@"$/m.test(wrapper),
            // The real binary stays reachable under its own name, which the
            // wrapper's docblock promises and the smoke test checks.
            realBinaryUnderItsOwnPrefix: /POWERPIPE_REAL=\/opt\/powerpipe\/bin\/powerpipe/.test(read(DOCKERFILE)),
        }).toEqual({
            sayFound: true,
            sayGoesToStderr: true,
            execsTheRealBinary: true,
            realBinaryUnderItsOwnPrefix: true,
        });
    });

    it('the wrapper creates ltree before importing the foreign schema', () => {
        // Order matters: the import fails on the first table with an ltree
        // column, and a partial import is what "589 foreign tables" becomes if
        // the extension is created afterwards.
        /*
            COMMENTS STRIPPED FIRST. The first draft compared raw positions and
            failed on a working wrapper: the comment ABOVE the ltree statement
            explains itself with the words "the full IMPORT FOREIGN SCHEMA fails
            without it", so the import appeared to come first. A comment hit is
            not a code hit — the same trap as a guard that reads a docblock
            describing what a file must not do.
        */
        const code = read(WRAPPER)
            .split('\n')
            .filter((l) => !/^\s*#/.test(l))
            .join('\n');
        const ltreeAt = code.indexOf('CREATE EXTENSION IF NOT EXISTS ltree');
        const importAt = code.indexOf('IMPORT FOREIGN SCHEMA');
        expect({
            ltreeFound: ltreeAt >= 0,
            importFound: importAt >= 0,
            ltreeComesFirst: ltreeAt >= 0 && importAt >= 0 && ltreeAt < importAt,
        }).toEqual({ ltreeFound: true, importFound: true, ltreeComesFirst: true });
    });

    it('postgres listens on NO tcp port — the sandbox is not a database server', () => {
        // The FDW dials out; nothing dials in. `listen_addresses=''` plus a
        // socket directory under the scratch path means there is no port to
        // reach even from inside the sandbox's own namespace.
        const wrapper = read(WRAPPER);
        expect({
            noTcpListener: /listen_addresses=''/.test(wrapper),
            socketUnderScratch: /unix_socket_directories=\$\{SOCKET\}/.test(wrapper),
            trustIsSocketOnly: /--auth=trust/.test(wrapper) && /listen_addresses=''/.test(wrapper),
        }).toEqual({ noTcpListener: true, socketUnderScratch: true, trustIsSocketOnly: true });
    });
});

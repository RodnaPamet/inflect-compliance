/**
 * The collector's sandbox image, pinned by DIGEST per provider — #5331.
 *
 * ═══ WHY A PIN AND NOT A TAG ═══
 *
 * `SandboxTemplate.image` is a fully-qualified OCI reference the gateway boots
 * the sandbox from. A tag is a moving target resolved by whoever pulls it, so
 * pinning the digest is what makes "the collection ran in the image we scanned"
 * a statement anybody can check — the same reason `gateway.toml` pins the
 * sandbox and supervisor images, and the reason the publish workflow reports a
 * digest rather than a tag to adopt.
 *
 * The tag is kept beside each digest for a reader, and is NOT what is sent.
 *
 * ═══ WHERE THESE CAME FROM ═══
 *
 * `.github/workflows/collector-image.yml`, run on `main` 2026-12-08 at commit
 * `e75c35ff4`. Each matrix leg built from `deploy/collector/Dockerfile`,
 * smoke-tested the image the way the sandbox runs it (read-only root, the one
 * writable scratch path, the UID the policy pins, no network, no credentials),
 * passed the blocking Trivy gate at CRITICAL,HIGH with zero findings, and then
 * pushed the bytes Trivy saw. The digests were read back from the registry
 * rather than from the build log.
 *
 * ═══ MOVING A PIN ═══
 *
 * Dispatch the workflow, take the digest it reports, change it here. Do not
 * edit a digest to match an image somebody pulled: the pin is the record of
 * what was scanned, and a digest that was never gated is worth less than none.
 *
 * @module lib/agentic/openshell/collector-image
 */
import { COLLECTOR_SCRATCH_DIR, type CollectorProvider } from './collector-policy';

/** The GHCR package the publish workflow writes to. */
export const COLLECTOR_IMAGE_REPO = 'ghcr.io/rodnapamet/inflect-collector';

interface PinnedImage {
    /** The digest the sandbox boots. This is what travels. */
    readonly digest: string;
    /** The tag that digest was published under, for a human reading a diff. */
    readonly tag: string;
}

/**
 * One image per provider, because the FDW shared library is ~800 MB and a
 * collection uses exactly one cloud. `collectorSandboxPolicy` is already
 * per-provider and `providerOfBenchmark` already derives it, so this follows a
 * seam that exists.
 */
const PINNED: Readonly<Record<CollectorProvider, PinnedImage>> = {
    aws: {
        digest: 'sha256:3a8fc16b258433ad457dab041f189460f2e94c710e4277da1448319ccf3e8ece',
        tag: 'aws-v1.38.0-20261209-63316b0b5',
    },
    gcp: {
        digest: 'sha256:489c538c86271e1b9839ad53962c84d73a88ad586e1740400a5ffd8842589a28',
        tag: 'gcp-v1.15.0-20261209-63316b0b5',
    },
    azure: {
        digest: 'sha256:a116913be9ffec41f80d5df1006e0d1c3b5e1ebf9cd2f3bb83453174dd30df5a',
        tag: 'azure-v1.19.0-20261209-63316b0b5',
    },
};

/** `SandboxSpec.template` — the proto's field name, sent with `keepCase: true`. */
export interface GatewaySandboxTemplate {
    readonly image: string;
    /**
     * `SandboxTemplate.environment` — "Additional environment variables injected
     * by the template".
     *
     * Required, not optional, because a template that omits it produces a
     * sandbox the collector cannot run in — see `COLLECTOR_SANDBOX_ENV`.
     */
    readonly environment: Readonly<Record<string, string>>;
}

/**
 * THE ENVIRONMENT A SANDBOX DOES NOT INHERIT — #6275.
 *
 * MEASURED 2026-12-10 inside a real sandbox: the supervisor builds the
 * environment from scratch and propagates NONE of the image's `ENV`. Exec'ing
 * `/usr/bin/env` returned fifteen variables, every one of them the supervisor's
 * own (`OPENSHELL_SANDBOX`, `HOME=/sandbox`, four CA-bundle paths, …), and the
 * collector's wrapper died on its first line:
 *
 *     /usr/local/bin/powerpipe: line 26: COLLECTOR_PROVIDER:
 *             the image must set COLLECTOR_PROVIDER
 *
 * The image DOES set it. `docker run` propagates `ENV`; a sandbox does not, and
 * that is the one condition `smoke.sh` cannot reproduce — which is why this is
 * the third defect of the same shape after #6200 and #6208.
 *
 * PATH IS DELIBERATELY NOT HERE — #6279. It was, and it did nothing: measured
 * 2026-12-10, of the five values this injected the other four arrived and the
 * supervisor's own PATH won, so `initdb` stayed unfound and the wrapper still
 * died. An injected value with no effect is worse than none, because the next
 * reader believes it works — and a guard asserting it carried
 * `/usr/lib/postgresql/15/bin` was certifying exactly that. `powerpipe-wrapper`
 * prepends the directory itself, which is the component that needs those
 * binaries; do not add PATH back here.
 *
 * These values RESTATE the image's `ENV` block, and
 * `tests/guards/collector-image.test.ts` holds the two in agreement — the same
 * cross-file assertion it already makes for the writable path and the UID,
 * because a drift here surfaces only inside a sandbox.
 */
export const COLLECTOR_SANDBOX_ENV: Readonly<Record<string, string>> = {
    COLLECTOR_SCRATCH: COLLECTOR_SCRATCH_DIR,
    POWERPIPE_REAL: '/opt/powerpipe/bin/powerpipe',
    COLLECTOR_MOD_DIR: '/opt/collector/mod',
};

/**
 * The template for one provider's collection.
 *
 * Returns the DIGEST reference. A caller that cannot name a provider gets no
 * template and the gateway falls back to its own default image — which contains
 * no powerpipe, so the exec fails on a missing binary. That is the correct
 * direction: a collection that cannot say which cloud it is for should not run
 * in an image chosen by accident.
 */
export function collectorSandboxTemplate(provider: CollectorProvider): GatewaySandboxTemplate {
    return {
        image: `${COLLECTOR_IMAGE_REPO}@${PINNED[provider].digest}`,
        /*
            `COLLECTOR_PROVIDER` comes from the SAME argument the digest does, so
            the image and the provider it is told it is collecting for cannot
            disagree — the property `collectorSandboxPolicy` keeps for the egress
            allowlist, kept here for the environment.
        */
        environment: { ...COLLECTOR_SANDBOX_ENV, COLLECTOR_PROVIDER: provider },
    };
}

/** The pinned pairs, for the guard that holds them to the Dockerfile's providers. */
export const PINNED_COLLECTOR_IMAGES = PINNED;

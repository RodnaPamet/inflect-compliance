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
import { type CollectorProvider } from './collector-policy';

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
        digest: 'sha256:089511e355760f09b3eac270f218eb0746c99ed8686b8f9a6d75516483336b3b',
        tag: 'aws-v1.38.0-20261208-e75c35ff4',
    },
    gcp: {
        digest: 'sha256:66927c0b0b808bf0db719ec94fbdbd1ef6d84053f681267b51a38f4ce584317e',
        tag: 'gcp-v1.15.0-20261208-e75c35ff4',
    },
    azure: {
        digest: 'sha256:3cf519d2ff8119eca327e5a253a5b0ffd49b551a5ab1a8e3830abcd3b422d35d',
        tag: 'azure-v1.19.0-20261208-e75c35ff4',
    },
};

/** `SandboxSpec.template` — the proto's field name, sent with `keepCase: true`. */
export interface GatewaySandboxTemplate {
    readonly image: string;
}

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
    return { image: `${COLLECTOR_IMAGE_REPO}@${PINNED[provider].digest}` };
}

/** The pinned pairs, for the guard that holds them to the Dockerfile's providers. */
export const PINNED_COLLECTOR_IMAGES = PINNED;

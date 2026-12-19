/**
 * The code sandbox's image, pinned by DIGEST — agent code execution, Step 1.
 *
 * The collector's pin (`collector-image.ts`) carries the long form of why a
 * pin and not a tag: `SandboxTemplate.image` is resolved by whoever pulls it,
 * so only a digest makes "the program ran in the image we scanned" a statement
 * anybody can check.
 *
 * ═══ NOT PINNED YET, AND UNUSABLE UNTIL IT IS ═══
 *
 * A digest exists only once `.github/workflows/code-runner-image.yml` has run
 * on `main` — built `deploy/code-runner/Dockerfile`, smoke-tested it the way
 * the sandbox runs it, passed the Trivy gate at CRITICAL,HIGH and pushed the
 * bytes Trivy saw. That cannot happen in the pull request that adds the
 * workflow, so this module ships with NO digest, in a form nothing can boot:
 *
 *   - `PINNED_CODE_RUNNER_IMAGE` is the literal `null`, so its TYPE is `null`;
 *   - `codeRunnerSandboxTemplate` takes a `PinnedCodeRunnerImage`, which `null`
 *     is not, so a call with the shipped pin does not COMPILE;
 *   - and a test holds the value null until the pin lands, so a digest cannot
 *     appear here without that test changing in the same diff.
 *
 * No caller exists yet (Step 2 adds the run's sandbox), so nothing can start
 * an unpinned image either way.
 *
 * ═══ MOVING THE PIN ═══
 *
 * Dispatch the workflow on `main`, read the digest back from the registry
 * (never from a build log), and set it here with its tag and provenance. Do
 * not set a digest for an image somebody pulled: the pin is the record of
 * what was scanned.
 *
 * @module lib/agentic/openshell/code-runner-image
 */
import type { GatewaySandboxTemplate } from './collector-image';

/** The GHCR package the publish workflow writes to. */
export const CODE_RUNNER_IMAGE_REPO = 'ghcr.io/rodnapamet/inflect-code-runner';

export interface PinnedCodeRunnerImage {
    /** `sha256:<64 hex>`. The digest the sandbox boots; this is what travels. */
    readonly digest: string;
    /** The tag that digest was published under, for a human reading a diff. */
    readonly tag: string;
}

/**
 * The pin. NULL until the workflow has run on `main` — see the module notes.
 * Typed by inference as `null`, deliberately: an annotation widening it to
 * `PinnedCodeRunnerImage | null` would let a caller narrow it and compile.
 */
export const PINNED_CODE_RUNNER_IMAGE = null;

/**
 * The template a code sandbox is created from.
 *
 * Returns the DIGEST reference and an EMPTY environment. A sandbox does not
 * inherit the image's `ENV` (#6275), and the entrypoint sets what the program
 * needs for itself, so nothing here depends on the image's `ENV` arriving.
 */
export function codeRunnerSandboxTemplate(pin: PinnedCodeRunnerImage): GatewaySandboxTemplate {
    if (!/^sha256:[0-9a-f]{64}$/.test(pin.digest)) {
        throw new Error(`the code-runner pin is not a sha256 digest: ${pin.digest}`);
    }
    return { image: `${CODE_RUNNER_IMAGE_REPO}@${pin.digest}`, environment: {} };
}

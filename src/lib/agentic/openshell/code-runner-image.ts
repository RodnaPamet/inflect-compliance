/**
 * The code sandbox's image, pinned by DIGEST — agent code execution, Step 1.
 *
 * The collector's pin (`collector-image.ts`) carries the long form of why a
 * pin and not a tag: `SandboxTemplate.image` is resolved by whoever pulls it,
 * so only a digest makes "the program ran in the image we scanned" a statement
 * anybody can check.
 *
 * ═══ HOW THE PIN WAS SET ═══
 *
 * A digest exists only once `.github/workflows/code-runner-image.yml` has run
 * on `main` — built `deploy/code-runner/Dockerfile`, smoke-tested it the way
 * the sandbox runs it, passed the Trivy gate at CRITICAL,HIGH and pushed the
 * bytes Trivy saw. The pull request that added the workflow could not do that,
 * so it shipped this module with the pin `null` (a type nothing could boot)
 * and a test holding it there. The pin below is the first run on `main`.
 *
 * No caller exists yet (Step 2 adds the run's sandbox), so pinning it starts
 * nothing; it only makes the image available to the step that does.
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
 * The pin.
 *
 * Provenance: `code-runner-image.yml` run 50437800138, dispatched on `main` at
 * cf9c67a9905e3d111bdb4a31900a8efee3c068a3 (the merge of #6558), 2026-12-19:
 * build, smoke (`[smoke] OK`), Trivy CRITICAL,HIGH (0 findings), push. The
 * digest was read back from `ghcr.io` by the tag's manifest
 * (`docker-content-digest`), not copied from the build log, and equals the
 * digest the push step reported.
 */
export const PINNED_CODE_RUNNER_IMAGE = {
    digest: 'sha256:2ad1096754a87bfeac88486eea0230a9bce754e9301a16a90eeeb50af62d9de0',
    tag: 'py3.12-20261219-cf9c67a99',
} as const satisfies PinnedCodeRunnerImage;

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

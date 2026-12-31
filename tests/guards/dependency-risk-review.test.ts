/**
 * Dependency risk-review ratchet.
 *
 * `docs/dependency-risk-review.md` is a periodic security review of
 * dependencies with CVE-active history or a large blast radius. The
 * review verdict for each package is: which `package.json` section
 * it belongs in, and which major it must stay on.
 *
 * This guard locks that verdict structurally. If a future change:
 *
 *   - moves a reviewed runtime package into `devDependencies`
 *     (the `Dockerfile`'s `npm prune --omit=dev` would strip it
 *     from the production image → prod crash CI can't catch), or
 *   - drops a reviewed package entirely, or
 *   - downgrades it below the reviewed major,
 *
 * the guard fails and points the author back at the review doc.
 *
 * It does NOT pin exact versions — in-major patch/minor bumps stay
 * free. It only enforces the section + the major floor, which is
 * the part the review actually reasoned about.
 *
 * When a new package is audited, add it to REVIEWED in the same
 * diff that adds its section to docs/dependency-risk-review.md.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';

const ROOT = path.resolve(__dirname, '../..');
const pkg = JSON.parse(
    fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'),
) as {
    dependencies?: Record<string, string>;
    devDependencies?: Record<string, string>;
};

/**
 * The reviewed runtime dependencies, with the major they must stay
 * on. Section is always `dependencies` — every entry here was proven
 * to be runtime-needed in docs/dependency-risk-review.md, so moving
 * any to devDependencies is a production-image regression.
 */
const REVIEWED: Record<string, { major: number }> = {
    // Reviewed 2026-06-23 for the 4→5 major bump (dependabot). Every call
    // site is a bare `yaml.load(content)` (no options object), so v5's option
    // removals don't apply; v5 keeps the CommonJS `require` export so
    // `import * as yaml` is unchanged. The behavioural v5 changes (`load('')`
    // now throws; default schema YAML 1.1 → 1.2 CORE_SCHEMA) don't affect our
    // non-empty, first-party, 1.2-compatible YAML — verified by the full test
    // sweep. See docs/dependency-risk-review.md.
    // Reviewed 2026-09-20 when the Flue tools adapter added it. Qualifies on
    // two of the three criteria at once: it PARSES UNTRUSTED INPUT (model
    // output and tool results) and performs NETWORK EGRESS to model providers.
    //
    // Pinned EXACTLY at 2.1.0, not a caret — a runtime that executes agents
    // should not cross a minor version without somebody reading the diff.
    //
    // The `dependencies` classification is the deliberate answer, not the
    // automatic one: today the ONLY import is `import type` (tools-adapter.ts,
    // the never-called compile-time contract check), which is erased, so on
    // present usage alone it would belong in devDependencies. It is runtime
    // because the adapter exists to be executed — the day DRIVER_IMPLEMENTED
    // .flue flips, `npm prune --omit=dev` stripping it would be a production
    // crash in a path CI cannot see. The reclassification safety rule in
    // docs/dependency-risk-review.md names that direction as the dangerous one.
    // Reviewed 2026-09-22 when the Flue driver's execution half began
    // constructing its own pi providers. Qualifies on two of the three
    // criteria at once: it PERFORMS THE NETWORK EGRESS to model providers and
    // resolves their credentials, and it PARSES UNTRUSTED INPUT — every model
    // response, tool-call arguments included, is decoded here first.
    //
    // Already present transitively at the same 0.83.0 (@flue/runtime and
    // @earendil-works/pi-agent-core both require ^0.83.0); declaring it turns
    // a phantom import into a real one rather than adding a package to the
    // image, exactly as the valibot entry below did. An undeclared direct
    // import resolves only by hoisting luck.
    //
    // Pinned EXACTLY at 1.4.0, for the same reason the 0.83.0 pin was exact:
    // this is the layer that talks to the providers, and inheriting tightness
    // from semver's 0.x rule is not the same as stating it — which matters more
    // now, because on 1.x a caret would admit every future minor by default.
    //
    // Major 1 since 2026-10-23, reviewed in docs/dependency-risk-review.md.
    // NOT a discretionary upgrade: @flue/runtime 2.3.0 requires ^1.1.0, so
    // holding 0.83.0 does not keep us on the reviewed major — it makes npm
    // install BOTH, and two copies of this package are two nominally distinct
    // `Provider` types (#4010). The review covers where the major actually
    // lands, which is pi-ai's own pinned SDKs: openai 6->7 and the two
    // proxy-agents 7->9 sit under the egress path this entry exists for.
    //
    // The guard is exact major EQUALITY, not a floor — see "Why these
    // packages" in the review doc. So 2.x will fail CI until somebody repeats
    // the exercise, which is the intent for a credential-resolving layer.
    '@earendil-works/pi-ai': { major: 1 },
    // Reviewed 2026-10-29 on adoption (Step 2a, #4148), the Tool Runner
    // engine's client. Qualifies on two criteria at once: it PERFORMS THE
    // NETWORK EGRESS to Anthropic with the API key, and it DECODES every model
    // response, tool-call arguments included. Exact pin, as for pi-ai.
    // pi-ai keeps its own nested 0.129.0; that copy is not this entry's.
    // `src/lib/agentic/tool-runner/client.ts` is the only file allowed to load
    // it (local/anthropic-client-single-seam). Read the API version any bump
    // speaks: 1.x sends 2026-10-21, which changes what a request may carry.
    '@anthropic-ai/sdk': { major: 1 },
    '@flue/runtime': { major: 2 },
    // Reviewed in the same diff. Qualifies because it VALIDATES MODEL-SUPPLIED
    // TOOL ARGUMENTS — untrusted input by construction. Already present
    // transitively (@t3-oss/env-nextjs, @prisma/dev, @hookform/resolvers);
    // declaring it turns a phantom import into a real one rather than adding a
    // package to the image. Its blast radius is bounded by position: a defect
    // in a converted schema cannot weaken enforcement, because runReadTool
    // validates against the tool's ZOD schema on a path valibot is not on.
    valibot: { major: 1 },
    'js-yaml': { major: 5 },
    jszip: { major: 3 },
    pdfkit: { major: 0 },
    // Reviewed 2026-09-17 for the 9→10 major bump (dependabot). Our ENTIRE
    // usage is two calls —
    // `nodemailer.createTransport({host,port,secure,auth})` and
    // `transporter.sendMail(...)` — in src/lib/mailer.ts, plus a `Transporter`
    // type import; `grep -rn nodemailer src/` returns those and one comment.
    // v10's ONLY documented breaking change is the runtime floor: "Node.js 20
    // or newer is required. The Node.js 6 syntax compatibility check and the
    // .npmignore file are gone." No signature, export or type change to either
    // call we make.
    //
    // The floor is satisfied three times over, checked rather than assumed:
    // package.json `engines.node` is ">=24.7.0 <25.0.0", ci.yml sets
    // NODE_VERSION "24", and the Dockerfile is node:24-alpine in all three
    // stages (deps, builder, runner). Typecheck passes against v10 in CI on
    // the bump PR itself — note `@types/nodemailer` v2 is a DEPRECATED STUB,
    // because v10 ships its own types.
    //
    // Previously (2026-06-18, 8→9): same two call sites, same conclusion; v9's
    // breaking change was dropping Node < 18.
    nodemailer: { major: 10 },
    // Reviewed 2026-09-29 on adoption (#2960). READ THE DIRECTION: every other
    // entry here is a FLOOR — "do not fall below the major we reviewed". This
    // one is a CEILING, and the assertion below happens to enforce both because
    // it is exact equality.
    //
    // The reason is a LICENCE, not a CVE. tldraw's terms flip at 4.0.0: the 3.x
    // line permits "use the Software in your commercial or non-commercial
    // projects" provided the Watermark is not removed, and needs no key. From
    // 4.0.0 production use is banned outright without a paid commercial key,
    // and the SDK ships technical measures that detect deployment environments.
    // So a bump to 4.x is not a version change, it is a licence breach — see
    // #2958 for the per-tag comparison that locates the boundary.
    //
    // A caret range already cannot cross a major, so `^3.15.6` is safe on its
    // own; this entry is what makes the constraint VISIBLE and what fails a
    // deliberate bump. It also keeps tldraw in `dependencies`, which matters
    // separately: the Dockerfile's `npm prune --omit=dev` would strip it.
    //
    // Staying on 3.x keeps tiptap on the 2.x line, held at its 2.27.3
    // backport floor by tests/guards/tiptap-proto-merge-is-fixed.test.ts
    // (GHSA-cp6q-959q-f8rh; its audit exemption was removed 2026-12-01).
    tldraw: { major: 3 },
    // Reviewed 2026-10-24 on adoption, for the personal MFA page's enrolment
    // QR code. Qualifies because it HANDLES A CREDENTIAL: its one input is the
    // otpauth:// URI, which carries the TOTP shared secret. It encodes that
    // string in the browser and makes no network call, so the secret never
    // leaves the page. Runtime, not dev: the page's client bundle needs it, and
    // so does the server render of the same page.
    qrcode: { major: 1 },
    // Reviewed 2026-10-24 on adoption, when OIDC sign-in began verifying the
    // ID token's signature (src/lib/security/oidc-client.ts, `verifyIdToken`).
    // Qualifies on two of the three criteria at once: it PARSES UNTRUSTED INPUT
    // (an ID token is attacker-reachable text until its signature checks out)
    // and it performs NETWORK EGRESS (it fetches the IdP's JSON Web Key Set).
    //
    // Already in the tree at the same 6.2.12 (@modelcontextprotocol/client
    // requires it), so declaring it turns a phantom resolution into a real one
    // rather than adding a package to the image. next-auth keeps its own
    // nested jose 4, untouched.
    //
    // The floor matters in one direction: the call site passes an explicit
    // `algorithms` allowlist to `jwtVerify`, and an older major's defaults are
    // not what this review read.
    jose: { major: 6 },
    // Reviewed 2026-12-22 on adoption, for passkeys as a second factor
    // (src/app-layer/usecases/passkeys.ts and src/lib/auth/passkey-client.ts).
    // The server half PARSES UNTRUSTED INPUT and its verdict lets somebody
    // through the sign-in challenge, so a major of it is read before it is
    // taken: a changed default for user verification, origin or counter checks
    // would weaken sign-in with no call site changing. The browser half stays
    // on the same major, because the two exchange one JSON shape.
    '@simplewebauthn/server': { major: 14 },
    '@simplewebauthn/browser': { major: 14 },
    // Reviewed 2026-12-22 on adoption, for the PM timeline's chart, and again
    // 2026-12-24 (#6753) and 2026-12-29 (#6897, at 2.8.6). The reason is a LICENCE, as with tldraw: the
    // MIT core is what was read, at the exact version, beside a PRO edition and
    // a GPL-3.0 predecessor. The exact versions and the one importing file are
    // held by tests/guards/pm-svar-core-only.test.ts; this entry keeps it in
    // `dependencies` and makes a move of major a reviewed change.
    '@svar-ui/react-gantt': { major: 2 },
    // Reviewed 2026-12-22 for the PM page editor (Islestone module A25): every
    // byte an editor sends is a Yjs update, so these two parse untrusted input
    // on the server. pm-tiptap-through-react.test.ts holds the exact pins.
    yjs: { major: 13 },
    'y-protocols': { major: 1 },
    '@tiptap/y-tiptap': { major: 3 },
    '@hocuspocus/server': { major: 4 },
    '@hocuspocus/provider': { major: 4 },
    // Reviewed 2026-12-22 for the PM module's time export (Islestone module
    // A20g): it writes a file from users' own text, and reads none.
    'write-excel-file': { major: 4 },
    // Reviewed 2026-12-22 on adoption (Islestone module A31a, the PM module's
    // files): each reads a person's upload. Exact pins, Islestone's versions.
    'file-type': { major: 22 },
    '@tus/server': { major: 2 },
    '@tus/file-store': { major: 2 },
    // Reviewed 2026-12-22 (Islestone module A31b): it decodes a person's image,
    // in the worker alone. Before, only `next`'s optional dependency.
    sharp: { major: 0 },
    // Reviewed 2026-12-22 (Islestone module A31c): the browser's upload client,
    // and the PDF preview's library, which parses a person's file there alone.
    '@uppy/core': { major: 6 },
    '@uppy/tus': { major: 6 },
    'pdfjs-dist': { major: 6 },
};

/** Major of a caret/tilde/plain semver range (`^8.0.7` → 8). */
function rangeMajor(range: string): number {
    const m = range.match(/(\d+)\./);
    if (!m) throw new Error(`unparseable version range: ${range}`);
    return Number(m[1]);
}

describe('dependency risk review — reviewed packages stay classified', () => {
    for (const [name, { major }] of Object.entries(REVIEWED)) {
        it(`${name} stays a runtime dependency`, () => {
            expect(pkg.dependencies?.[name]).toBeDefined();
            // Must NOT have leaked into devDependencies — npm prune
            // --omit=dev in the Dockerfile would strip it from prod.
            expect(pkg.devDependencies?.[name]).toBeUndefined();
        });

        it(`${name} stays on its reviewed major (${major})`, () => {
            const range = pkg.dependencies?.[name];
            expect(range).toBeDefined();
            expect(rangeMajor(range as string)).toBe(major);
        });
    }

    it('the review doc exists alongside this guard', () => {
        expect(
            fs.existsSync(path.join(ROOT, 'docs/dependency-risk-review.md')),
        ).toBe(true);
    });
});

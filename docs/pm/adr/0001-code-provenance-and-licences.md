# 0001 — Code provenance and licences

> **Status: historical record, kept as a decision record of the PM module.**
>
> - **From:** Islestone, `docs/adr/0001-code-provenance-and-licences.md` at commit `6c37e76` (2026-12-18). The text below is Islestone's, unchanged but for what is marked "Left out". [How to read these records](../README.md#how-to-read-a-citation).
> - **Here:** **D3 holds**: the canvas is drawn with tldraw 3.15.6 exactly, with its watermark visible and unaltered, and no 4.x or 5.x without a licence. Owner decision 828 made the version exact for the process canvas too. What the module took from others is in [PROVENANCE.md](../../../PROVENANCE.md).
> - **No longer applies:** the block on tldraw's tracking request (decision 383): this repository's Content-Security-Policy allows the request, and [docs/sub-processors.md](../../sub-processors.md) says so. The licence gate with its allowlist and exemptions is Islestone's own; this repository runs `npm run license:check` (decision 829). The copy rule's rows for files taken from this repository have no meaning here, where that code is home.
> - **Left out:** D1, D2 and D4 and the parts of the context they rest on. They concern Islestone's own copy of this repository's code and its licence. The original record is in Islestone's archive.

Status: Accepted (owner decisions, 2026-11-18; D3's note for 4.2 and open questions 3 to 5 by owner decisions 379 to 386, 2026-12-03, ADR 0016)

## Context

Islestone took a large part of its base from inflect-compliance. Before any of that code could enter Islestone's repository, four things had to be settled. The third is kept here:

- **D3.** The canvas library: tldraw, which is proprietary, or Excalidraw.

[Left out: D1, D2 and D4, and what was read for them.]

How to read this ADR: a line marked **Verified** was read in the named file on 2026-11-18. Everything else is a decision, an inference or an open question, and is labelled as one. This ADR is not legal advice.

### The canvas library

**Verified**: what the parent uses.

- `package.json` line 205: `"tldraw": "^3.15.6"`.
- `package-lock.json` resolves `tldraw` 3.15.6 and `@tldraw/editor` 3.15.6, both with licence "SEE LICENSE IN LICENSE.md". `@tldraw/state`, `@tldraw/store` and `@tldraw/tlschema` 3.15.6 are recorded as MIT.
- 27 files under `src/` import from `tldraw` or `@tldraw/*`, mostly under `src/components/processes/`. `docs/dependency-risk-review.md` lines 394–398 say there are zero import sites. That was true when the review was written on 2026-09-29, before adoption. It is no longer current.
- No `licenseKey` prop or licence-key variable appears in `src/`. Two source comments say the watermark is left where tldraw puts it: `src/components/processes/agent-view/AgentCanvasView.tsx` line 23 and `src/components/processes/agent-flow/AgentFlowCanvas.tsx` line 8. No guard was found that asserts the watermark stays visible.

**Verified**: tldraw's licence text. The npm packages hold only a 104-byte `LICENSE.md` that points to the licence on tldraw's GitHub `main` branch. This pointer is identical in `tldraw` and `@tldraw/editor` at 3.15.6, 4.0.0 and 5.6.1. The text itself was read at each git tag from `raw.githubusercontent.com/tldraw/tldraw/<tag>/LICENSE.md`:

| | v3.15.6 | v4.0.0 and v5.6.1 (identical) |
|---|---|---|
| sha256 | `a051565874fd424cc9c19049d425ead719b9b7cf214546f31a368b4a3822755d` | `9578fcddc20e404b6a29f44b6fea81d8b331698c0e7e9be34132d6f4394fa533` |
| Grant | "Use the Software in your commercial or non-commercial projects." | "Use the Software in Development Environments." |
| Production | Allowed | "Not to use the Software in Production Environments", except under a trial or a commercial licence, each "for the specified period" |
| Watermark | "Not to disable, hide, remove, or alter the Watermark", or the key validation that governs it | No watermark clause; "License Key enforcement" instead |
| Data | No data clause | "The Software may collect and transmit usage data to tldraw for license compliance purposes." |
| Paid option | A "Business License" to use the SDK without the watermark | A commercial agreement; contact the vendor |

Both versions also require a verbatim copy of the licence in any distribution. They forbid distributing the software as a standalone product, and forbid putting it under a licence that "supersedes or negates" theirs.

**Verified**: release history, from the npm registry on 2026-11-18.

- The latest stable release is 5.6.1, published 2026-11-16.
- The last 3.x release is 3.15.6, published 2026-02-11.
- The first 4.x release is 4.0.0, published 2025-09-18.
- So 3.x received a maintenance release after 4.0.0. No statement about future 3.x releases was found.
- `tldraw` 3.15.6 declares `@tiptap/*` at `^2.9.1`. `tldraw` 5.6.1 declares `@tiptap/*` at `^3.12.1`.

**Verified**: how the parent holds the 3.x ceiling today. Three mechanisms:

1. `tests/guards/dependency-risk-review.test.ts` line 158 lists `tldraw: { major: 3 }` in its `REVIEWED` map. The tests at lines 191–203 assert that `tldraw` stays in `dependencies` and that the major of its declared range in `package.json` equals 3. This is exact equality, so it is a ceiling as well as a floor. It reads `package.json`, not the lockfile.
2. `.github/dependabot.yml` lines 165–166 ignore `tldraw` `>=4.0.0`. Lines 203–204 ignore `@tiptap/core` `>=3.0.0`, because a security update to tiptap would otherwise move tldraw two majors (lines 171–183).
3. `tests/guards/tiptap-proto-merge-is-fixed.test.ts` lines 131–153 expect tldraw's own tiptap copy to be among those it checks. `.github/dependabot.yml` lines 154–158 count this as the second guard that refuses a 4.x tree.

The ceiling costs one audit exemption.

- `security/audit-allowlist.json` lines 50–59 exempt GHSA-cp6q-959q-f8rh on `@tiptap/core`, with `reviewBy` 2026-12-31. The exemption exists because tldraw 3.x depends on tiptap 2.x.
- `docs/dependency-risk-review.md` lines 454–458 say the ceiling, the Dependabot hold and the exemption retire together on the day a commercial licence exists.
- Lines 460–464 say that forcing tiptap 3 under tldraw 3 through `overrides` was tested. It silently broke the second rich-text edit session.

**Verified**: Excalidraw.

- `@excalidraw/excalidraw` 0.18.1 is the latest release (npm, published 2026-04-20). Its `package.json` says `"license": "MIT"`.
- The npm tarball holds no LICENSE file. The `LICENSE` at the repository tag `v0.18.1` is the MIT licence, "Copyright (c) 2020 Excalidraw".
- It is still a 0.x release.
- **Not checked:** the licences of its dependencies.

**Not verified:** tldraw's prices, and what its commercial licence includes. This environment's network proxy refused `tldraw.dev`. Under D3 neither matters today.

## Decision

[Left out: D1 and D2.]

### D3 — The canvas library: tldraw 3.x with the watermark

**Decision: option 3a. The canvas stays on tldraw 3.x (3.15.6), in commercial production, with the watermark visible.** Owner decision, 2026-11-18. [Left out: the owner's words.] The draft had recommended against 3a (it preferred 3c, Excalidraw, unless a tldraw quote was acceptable).

What the decision relies on is the v3.15.6 licence text (Context, **Verified**): it grants use "in your commercial or non-commercial projects" and forbids disabling, hiding, removing or altering the watermark. That licence is tldraw's own, not an OSI open-source licence; roadmap 2.1 calls tldraw proprietary. Its terms are what bind.

Rules that follow:

- tldraw and `@tldraw/*` stay at 3.15.6, or a later 3.x release whose licence text is re-read and found unchanged. No 4.x or 5.x: their licence forbids production use without a paid key.
- The watermark stays visible. Nobody disables, hides, removes or alters it, or the key validation that governs it.
- Any distribution carries a verbatim copy of tldraw's licence.
- These follow when roadmap 4.2 ports the canvas, not before (nothing from tldraw is in the tree today):
  - a guard that pins the canvas library's major at 3 (H4), on the parent's pattern;
  - a Dependabot hold on `tldraw` `>=4.0.0` and on transitive `@tiptap/core` `>=3.0.0`;
  - an audit exemption for tiptap 2.x under tldraw, re-justified on its own evidence;
  - a licence-gate exemption for each package that declares `SEE LICENSE IN LICENSE.md` at 3.15.6: `tldraw`, `@tldraw/editor`, `@tldraw/utils`, `@tldraw/validate` and `@tldraw/assets` (decision 379). Each entry pins `version` and cites this ADR.
- The roadmap's own Tiptap editor (sub-phase 4.1) is Tiptap 3, as in the parent (`package.json` lines 141–142 declare `@tiptap/react` and `@tiptap/starter-kit` at `^3.33.1`). It sits beside tldraw's tiptap 2.x in the same tree, as it does in the parent. **Note for roadmap 4.1** (owner decisions 338 to 367, 2026-11-27; ADR 0015): 4.1 installs Tiptap 3 only and declares no `@tiptap/core` directly (its API comes through `@tiptap/react` and the extensions' peers), so the hold on transitive `@tiptap/core` `>=3.0.0` that 4.2 brings stays harmless, and 4.1 needs no tiptap 2.x audit exemption (GHSA-cp6q-959q-f8rh is fixed below the pinned 3.x). Under D1, 4.1 copies inflect-compliance's `RichTextEditor.tsx`, its `richtext` copy, its rendered test and `VersionDiff.tsx`, each with a `PROVENANCE.md` row (decision 366); the licence gate gains no deny-list entry for Tiptap's paid `@tiptap-pro/*` packages.
- **Note for roadmap 4.2** (owner decisions 379 to 386, 2026-12-03; ADR 0016). The five packages that carry tldraw's licence at 3.15.6 (`tldraw`, `@tldraw/editor`, `@tldraw/utils`, `@tldraw/validate`, `@tldraw/assets`; the rest of `@tldraw/*` is MIT) are pinned exactly at 3.15.6, each with an exemption citing this ADR; any upgrade, even a patch, is a pull request that re-reads the licence and the trademark policy (decision 379). tldraw's CC0-1.0 dependency `fractional-indexing-jittered` 1.1.0 passes under ADR 0007 E11 (decision 380). The audit exemption for tiptap 2.x under tldraw is inflect-compliance's audit gate, ported (decision 386). **tldraw's tracking request is blocked by the Content-Security-Policy's `connect-src`** (decision 383, a departure from the 4.2 map's recommendation to allow and disclose it): tldraw's code, `LicenseManager` and the watermark are untouched and no licence key is used; the owner reads blocking the browser's request as not interfering with the key validation this section forbids touching. **No watermark guard test is built** (decision 385, a departure from the map's recommendation), and **the rule above is unchanged and still binds**: the watermark stays visible, and nobody disables, hides, removes or alters it, or the key validation that governs it.

Options considered and not chosen: **3b** (a commercial tldraw key: time-limited, with a usage-data clause and renewals), **3c** (Excalidraw, MIT, at the cost of rewriting the parent's editor layer).

[Left out: D4.]

### The copy rule

[Left out: rules 1 to 4, on code taken from inflect-compliance.]

5. **Never copy code from a project the roadmap marks "inspiration only"** (roadmap 2.2), whatever D1 says.
6. **A roadmap port candidate other than inflect-compliance** follows H0: its LICENSE is re-read at the commit used and that commit is pinned in `PROVENANCE.md` before first use.
7. **A pattern learned by reading, with no code copied,** still gets a `PROVENANCE.md` row that says "pattern only, no code copied". The rows written under the interim rule stay as they are: those components were written fresh.

### Third-party licence facts (H0)

The third-party licence facts in the roadmap were checked on 2026-11-18. Re-read each one at the pinned commit at first use, and pin that commit in `PROVENANCE.md`, as hardening gate H0 requires. The tldraw and Excalidraw readings in this ADR are pinned to the tags and hashes given in the Context. The port candidates' licence checks are in `docs/porting/oss/<project>.md`, section "Licence check", and `PROVENANCE.md` lists each with the commit it was read at.

### Open questions for the owner

[Left out: questions 1 and 2, on D1 and D2.]

3. Does tldraw 3.15.6's watermark or key check contact tldraw's servers? Not tested. Under D3 this matters for privacy. **Answered** (the 4.2 map, by reading; owner decision 383, 2026-12-03): yes, one `GET https://cdn.tldraw.com/3.15.6/watermarks/watermark-track.svg` per production mount of an unlicensed editor, its response neither awaited nor read; Islestone's `connect-src` blocks it (ADR 0016 §6).
4. `elkjs` (`EPL-2.0 OR GPL-3.0-or-later`) is not on the 0.3 allowlist. The parent's canvas uses elk for auto-layout (roadmap 4.2). Add an EPL-2.0 entry, or use dagre (MIT) only? **Answered** (owner decision 381, 2026-12-03): dagre only; elk is not taken, and ADR 0007 E7's `elkjs` entry stays as it is.
5. Should 4.2 add a test that the tldraw watermark stays visible? The parent has none (Context). **Answered** (owner decision 385, 2026-12-03): no; neither a rendered check nor a source guard is built. The D3 rule still binds and review holds it.

## Consequences

[Left out: the consequences of D1, D2 and D4.]

- Under D3, production shows tldraw's watermark, and the canvas gets no upgrades past 3.x. If a security fix is published only for 4.x or later, D3 has to be reopened to take it. Sub-phase 4.2 adds the H4 guard on major 3, the Dependabot hold, the tiptap 2.x audit exemption and the tldraw licence-gate exemptions; it adds no watermark test (decision 385).
- The licence gate accepts an exemption only when the ADR it cites names the package and has an Accepted status line. This ADR names `tldraw`, `@tldraw/editor`, `@tldraw/utils`, `@tldraw/validate` and `@tldraw/assets` (decision 379), so their 4.2 exemptions can cite it.

## What would change this decision

[Left out: what would change D1, D2 and D4.]

- tldraw changes its 3.x licence, a security fix arrives only for 4.x or later, or the canvas needs a feature only a later major has. Options 3b and 3c are the alternatives.
- Excalidraw changes its licence or stops being maintained.

## References

- inflect-compliance at commit `5528464fc54a8681956f3b9ce23ca9c075f0420e`: `package.json` and `package-lock.json`, `docs/dependency-risk-review.md`, `tests/guards/dependency-risk-review.test.ts`, `tests/guards/tiptap-proto-merge-is-fixed.test.ts`, `.github/dependabot.yml`, `security/audit-allowlist.json`, `src/components/processes/agent-view/AgentCanvasView.tsx`, `src/components/processes/agent-flow/AgentFlowCanvas.tsx`.
- tldraw licence text at tags `v3.15.6`, `v4.0.0` and `v5.6.1`: `https://github.com/tldraw/tldraw/blob/<tag>/LICENSE.md`.
- Excalidraw licence at tag `v0.18.1`: `https://github.com/excalidraw/excalidraw/blob/v0.18.1/LICENSE`.
- npm registry, read 2026-11-18: `tldraw` and `@tldraw/editor` at 3.15.6, 4.0.0 and 5.6.1; `@excalidraw/excalidraw` at 0.18.1.

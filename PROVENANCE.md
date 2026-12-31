# Provenance

What the PM module (Islestone) took from others: the packages it installs, the files it carries, and the designs it learned from. It came with the module from Islestone's own `PROVENANCE.md` (owner decisions 829 and 835), cut to what is in this repository and checked against it.

It holds the module's rows only. Other records keep their own:

- [NOTICE](NOTICE): the notices that licences ask this product to carry.
- [docs/attributions.md](docs/attributions.md): content reused in the framework libraries, and the Bulgarian dictionary in full.
- [docs/dependency-risk-review.md](docs/dependency-risk-review.md): why a package was adopted, how its licence was read, and what holds its version.
- `package-lock.json`: the version and declared licence of every package.
- [LICENSING.md](LICENSING.md): this product's own licence.

Rows for files that Islestone had copied from this repository did not come: that code is home.

## Adding a row

1. Read the licence file at the exact version or commit you use, not the project's front page. `npm run license:check` refuses named licences and nothing else, so it does not replace the reading.
2. A package gets a row in "Packages", with its exact version in `package.json`.
3. A file or a piece of code taken from elsewhere gets a row in "Files" with its source, commit, licence and what was changed, and an entry in `NOTICE` where the licence asks for one.
4. A design learned by reading, with nothing copied, gets a row in "Designs". Say "pattern only".
5. The module takes nothing from a project under a network copyleft or a non-compete licence, neither its code nor a translation of it.

## Packages

Installed for the module and pinned exactly. Each licence is the one in the installed package.

| Package | Version | Licence | Where it is used |
|---|---|---|---|
| `@svar-ui/react-gantt`, with the `@svar-ui` packages it brings | 2.8.6 | MIT, Copyright (c) 2025 XB Software Sp. z o.o | The timeline and the roadmap, through `src/components/pm/work-items/timeline/svar-adapter.tsx` alone. The free core only: never the paid edition, never a version before 2.4.3 (GPL-3.0 until then), never the vendor's hosted fonts (`tests/guards/pm-svar-core-only.test.ts`). `patches/` changes five lines of its grid for screen readers. |
| `@atlaskit/pragmatic-drag-and-drop`, `-hitbox`, `-auto-scroll` | 4.0.2, 3.0.1, 3.2.3 | Apache-2.0, Copyright 2022 Atlassian Pty Ltd | Dragging on the board and in the checklist editor |
| `yjs`, `y-protocols` | 13.6.33, 1.0.7 | MIT, Copyright (c) 2023 and 2019 Kevin Jahns | The documents of pages and canvases |
| `@hocuspocus/server`, `@hocuspocus/provider` | 4.11.0 | MIT, Copyright (c) 2023 Tiptap GmbH | The collaboration server and its client |
| `@tiptap/y-tiptap` and the extensions `collaboration`, `collaboration-caret`, `details`, `table`, `table-of-contents` | 3.3.3; 3.35.3 | MIT, Tiptap GmbH; `y-tiptap` also Kevin Jahns | The page editor. The paid `@tiptap-pro` packages are not used. |
| `@uppy/core`, `@uppy/tus`, with `tus-js-client` and `combine-errors` | 6.5.0, 6.0.3 | MIT, Copyright (c) 2018 Transloadit; `combine-errors` declares no licence and ships the MIT text ([NOTICE](NOTICE)) | Uploading a file, loaded when a person chooses one |
| `@tus/server`, `@tus/file-store` | 2.4.11, 2.1.4 | MIT, Copyright (c) 2015 tus | Receiving an upload in pieces (`src/lib/pm/files/tus.ts`) |
| `file-type` | 22.4.0 | MIT, Sindre Sorhus | A file's type, read from its bytes (`src/lib/pm/files/detect.ts`) |
| `sharp` | 0.35.6 | Apache-2.0; its libvips binaries LGPL-3.0-or-later, a separate library loaded unmodified | Thumbnails and pictures in a PDF. It was in the tree before, through `next`. |
| `pdfjs-dist` | 6.5.438 | Apache-2.0 ([NOTICE](NOTICE)) | The preview of a PDF |
| `write-excel-file`, with `fflate`, `archiver-node` and what they bring | 4.1.23 | MIT; under `archiver-node` also Apache-2.0, BSD-3-Clause and BlueOak-1.0.0 | Exporting time as a workbook (`src/lib/pm/time/export-xlsx.ts`) |

Already in this product and used by the module too: `tldraw` (below), `@dagrejs/dagre` (MIT; "Tidy up" on a canvas and the drawing of a rule; `elkjs` is not used by the module, decision 381), `@xyflow/react` (MIT; the drawing of a rule, its attribution shown), `pdfkit` (MIT), `diff` (BSD-3-Clause), `@visx/*` (MIT) and `jose` (MIT).

### tldraw

| | |
|---|---|
| Packages | `tldraw`, `@tldraw/editor` and what they depend on, 3.15.6 exactly (decision 828) |
| Licence | The tldraw license, not an open source one: `tldraw` and `@tldraw/editor`. MIT: `@tldraw/utils`, `@tldraw/validate`, `@tldraw/state`, `@tldraw/store`, `@tldraw/tlschema`. CC0-1.0: `fractional-indexing-jittered` 1.1.0, reached through them. |
| Its text | [`public/vendor/tldraw/3.15.6/LICENSE-3.15.6.md`](public/vendor/tldraw/3.15.6/LICENSE-3.15.6.md), verbatim from the tag `v3.15.6` (sha256 `a051565874fd424cc9c19049d425ead719b9b7cf214546f31a368b4a3822755d`). The packages carry only a link, and the link now leads to the text of a later version. |
| What it asks | The watermark stays visible, and neither it nor the key check behind it is altered. A copy of the licence goes with every distribution. From 4.0.0 on, production needs a paid key. |
| What holds it | `tests/guards/tldraw-pinned.test.ts`, the hold in `.github/dependabot.yml`, and [docs/dependency-risk-review.md](docs/dependency-risk-review.md) |
| Decision | [ADR 0001](docs/pm/adr/0001-code-provenance-and-licences.md) D3; owner decisions 379 to 386 and 828 |

What tldraw asks of its own host in production is in [docs/sub-processors.md](docs/sub-processors.md).

## Files

| Files | Source | Licence | Changed |
|---|---|---|---|
| `public/vendor/tldraw/3.15.6/`: fonts, icons, message files | `@tldraw/assets` 3.15.6 | The tldraw license; the fonts OFL-1.1 (`fonts/NOTICE.txt`) | No |
| `public/vendor/pdfjs/6.5.438/`: the worker and its licence | `pdfjs-dist` 6.5.438, by `npm run pdfjs:vendor` | Apache-2.0 | Renamed |
| `deploy/postgres/tsearch_data/`: the Bulgarian dictionary | bgOffice OOo-spell-bg 4.3 | MPL-2.0, through MPL-1.1 | Re-encoded and renamed; in full in [docs/attributions.md](docs/attributions.md) |
| `src/data/fonts/`: Noto Sans, regular and bold | The Noto Project | OFL-1.1 | No. The product had it before the module, whose PDFs use it. |

Islestone's record names no source code copied from another project in what the module brought here.

## Designs

Pattern only, no code copied: what each project does was read, and the module's code was written fresh. "Through a study" means that only Islestone's written study of the project was read when the code was written.

| Project | Commit or version | Licence | What was learned | Where |
|---|---|---|---|---|
| Teable, `github.com/teableio/teable`, its `packages/` only | `bd8cfc054f521f6f9019f62dec2f9fcb1273ecec` | MIT, Copyright (c) 2023-2025 Teable, Inc. | Field types, how a value is read, the conditions each type takes, limits | `src/lib/pm/work-items/custom-fields.ts`, `src/lib/pm/work-items/saved-view.ts`, `src/app-layer/domain/pm/custom-field.ts` |
| Kaneo, `github.com/usekaneo/kaneo` | `fb890b4974e6dd6c232f1de6a6b70a591dfca0a3` | MIT, Copyright (c) 2024 Andrej Acevski | Looking a key up, claiming numbers in a batch, relations, moving between projects, deleting a label, options of a field, repeats; through a study: a timer as an entry with no length yet | `src/app-layer/domain/pm/work-item-key.ts`, `workflow-state.ts` and `recurrence.ts`; `src/app-layer/repositories/pm/ProjectRepository.ts` and `LabelRepository.ts`; `src/app-layer/usecases/pm/label.ts`, `custom-field.ts` and `time-entry.ts` |
| Paperclip, `github.com/paperclipai/paperclip` | `8285a81280db17898f38827a9f3c90221a82f23c` | MIT, Copyright (c) 2025 Paperclip AI | Walking a chain of parents with a cap; checking a parent's workspace under a lock | `src/app-layer/repositories/pm/GoalRepository.ts`, `InitiativeRepository.ts` and `WorkItemRepository.ts` |
| jira-auto-scheduler, `github.com/bitovi/jira-auto-scheduler` | `39323ed28d7d7e2223853f67a098dd9a23f2773f` | MIT, Copyright (c) 2021 Bitovi | Through a study: counting the outcomes of many trials, and the chance to finish by a date | `src/app-layer/domain/pm/forecast/simulate.ts` |
| Cal.diy, `github.com/calcom/cal.diy` | `ae027bb70e694e2d2c44569f398d6cbcee0389b1` | MIT, Copyright (c) 2020-present Cal.com, Inc., since `ab21c7f805a089fa3a11ffd61c4a9aecc349c16c`; AGPL-3.0 and commercial before | Through a study: a day's capacity from a week's hours, holidays and time off. Nothing older than that commit may be used. | `src/app-layer/domain/pm/workload/capacity.ts` |
| Paca, `github.com/Paca-AI/paca` | `5913718b6aaa81815085f1805dd764dbc5f55cce` | Apache-2.0 | Through a study: an empty set of values matches nothing, an unknown field is refused at the save, how a rule is drawn | `src/lib/pm/automation/filters.ts` and `rule-graph.ts`, `src/app-layer/usecases/pm/automation-rule.ts` |
| SVAR React Gantt's own source | 2.8.3 (`24f381a37e1e7175ef690aa3f1079a4bf5ad4004`, `ba701283bc4f982f758a6b37fd2d63e6324c5424`) | MIT | The names of its actions and the shape of what they carry | `src/components/pm/work-items/timeline/svar-adapter.tsx` |
| tldraw's own source and examples | 3.15.6 | The tldraw license | A tool of two states; a binding that keeps an end on its target | `src/components/pm/canvas/electrical/electrical-tldraw.tsx` |
| Slack's API reference; `slackapi/bolt-js`, `slackapi/node-slack-sdk`, `vercel/chat` | `4f2a0b8c57b0e1fcc24dd03adb474a9f4cfe993e`, `c6a7613141ae006d05d03e41f6e7616c45fad8a9`, `3d7ac6f85c8fc8f1b79c0a54f246652e8d25f63b` | MIT, all three | How a request is signed, and the fields of what Slack sends. No Slack package is installed. | `src/lib/pm/chat/slack/`, `src/app-layer/integrations/providers/pm-chat/` |
| Standard Webhooks and Svix, their public descriptions | Read 2026-11 and 2026-12 | A specification | How a delivery is signed and checked; their published test vector is in the tests | `src/lib/pm/webhooks/signature.ts`, `src/lib/pm/intake/email/svix.ts` |
| `@linear/sdk`, its type declarations | 103.0.0 | MIT, Copyright (c) 2019 Linear | The states of an agent's session and the kinds of its entries | `prisma/schema/pm-agents.prisma` |
| IEC 60617, as its symbols are publicly described | No file of the standard was used | Protected by IEC | What a symbol of an electrical drawing shows. Every symbol is drawn by the module's own code. | `src/components/pm/canvas/electrical/symbols.tsx` |

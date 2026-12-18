# 2026-12-18 — Evidence-gap panel (F2)

**Commit:** see the pull request from `claude/inflect-evidence-gap-panel` (base `d987d051`).

## Design

The owner's decisions of 2026-12-18 unpark F2 of `docs/reasoning/ROADMAP.md`:

- "evidence gap" is an advisory policy the product states beside coverage, never as coverage;
- "current" is the coverage predicate (`isCoverageQualifyingEvidence`) — the one `projectEvidenceGaps` already uses —
  not the freshness bucket;
- the horizon is 30 days;
- the panel is read-only, on a framework's Coverage tab beside `InheritedCoveragePanel`;
- admins only;
- behind a per-tenant switch, default off.

```
Admin → Security ── PUT admin/security-settings { evidenceGapPanelEnabled } ──▶ TenantSecuritySettings
                    (admin.manage; EVIDENCE_GAP_PANEL_SWITCH_CHANGED, both values)

Framework → Coverage tab
  EvidenceGapPanel ── appPermissions.admin.view? ── no ──▶ renders nothing, requests nothing
                          │ yes
                          ▼
  GET frameworks/{key}/evidence-gaps   requirePermission('admin.view')  (AUTHZ_DENIED on refusal)
                          ▼
  getFrameworkEvidenceGaps   asserts admin.view again
     switch off ─────────────────────────────────▶ { enabled: false }   (nothing read)
     catalogue → the framework's family (frameworkFamilyId)
     projectEvidenceGaps(horizon 30)   (asserts evidence + framework reads)
     INCOMPLETE ─▶ { truncated, truncatedReads, cap }     → TruncationBanner, no list
     NOT_ASSESSED (tenant) / no current evidence on the framework → NOT_ASSESSED, worded
     requirements of the family, controls reaching them ─▶ NO_GAPS | GAPS (+ titles)
```

The usecase only narrows the tenant-wide projection to one framework family and adds names (requirement titles and
sections, evidence titles, the linked requirement of an inherited route). It decides nothing the projection did not.

## Files

| File | Role |
| --- | --- |
| `prisma/schema/auth.prisma`, `prisma/migrations/20261218150000_evidence_gap_panel_switch/` | `TenantSecuritySettings.evidenceGapPanelEnabled`, boolean, default false |
| `src/app-layer/schemas/tenant-security-settings.schemas.ts`, `src/app-layer/usecases/tenant-security-settings.ts` | The switch in the patch, the config read, and its own audit event with both values |
| `src/app-layer/usecases/framework/evidence-gaps.ts` | `getFrameworkEvidenceGaps`: switch, family narrowing, the four states |
| `src/app-layer/repositories/EvidenceGapRepository.ts` | Three reads: the framework population check, requirement names, evidence titles |
| `src/app/api/t/[tenantSlug]/frameworks/[frameworkKey]/evidence-gaps/route.ts`, `src/lib/security/route-permissions.ts` | The route and its `admin.view` rule |
| `src/components/frameworks/EvidenceGapPanel.tsx`, the framework detail page | The read-only panel, mounted after the inherited panel |
| `src/app/t/[tenantSlug]/(app)/admin/security/EvidenceGapPanelCard.tsx` | The switch on Admin → Security |
| `messages/en.json`, `messages/bg.json`, `public/openapi.json` | Copy (both locales), the audit label, the stub path |
| `tests/integration/framework-evidence-gap-panel.test.ts`, `tests/rendered/evidence-gap-panel.test.tsx` | Route, usecase and switch against a real database; the panel's states |

## Decisions

- **Switch off answers `{ enabled: false }`, never 404 or 403.** An admin is entitled to know the panel is off; a 404
  would read as a missing framework and a 403 as a permission they lack. Off is checked before the catalogue is read,
  so a missing framework is not even a 404 then: nothing is computed.
- **Admins are `admin.view`, asked three times.** The route's literal `requirePermission` writes `AUTHZ_DENIED` on a
  refusal; the usecase asks again so no other caller skips it; and the panel asks the viewer's `appPermissions`
  before requesting, so an EDITOR or AUDITOR opening the Coverage tab sends nothing and writes no denial row. The
  route sits under `frameworks/`, not `admin/`, so the edge's admin-console role gate does not apply and the key
  alone decides, which is what lets the page ask the key.
- **The switch is written through the security-settings patch.** It is one boolean on that row and the patch is
  already `admin.manage`, `.strict()` and audited; a second writer is what the patch semantics exist to avoid. It
  gets its own event with both values beside the field-names-only `SECURITY_SETTINGS_UPDATED`, as the rotation age
  and the incident authority do. Writing needs `admin.manage`; reading the panel needs `admin.view` — both OWNER and
  ADMIN today.
- **Narrowed by family, not by key.** A tenant's links may hang off either representation of a framework (library
  row and seed twin); the panel takes every requirement whose framework shares the family of the page's framework,
  as `computeCoverage` does.
- **Four states, and zero is never complete.** `NOT_ASSESSED` has two reasons: no current evidence in the workspace
  (the projection's own), and none on a control linked to this framework (one new `findFirst`): without it a
  framework nobody had evidence for would read "no evidence gap". `NO_GAPS` is shown only when that population is
  non-empty. An inherited gap is still shown when the direct population is empty, because the projection found it.
- **A cut claims nothing.** `INCOMPLETE` carries the reads named and the limit of the first, and the panel shows the
  house `TruncationBanner` with a hint saying no gap is claimed; there is no partial list. A catalogue past its cap is
  reported the same way rather than as a 404 that may be false.
- **Requirements reached, not requirements uncovered.** A requirement listed INHERITED may also be linked directly
  to a control that keeps its evidence; the projection reports reach, and so does the panel. The labels say "reached"
  and "through a mapping", never "covered".
- **The projection's caps are the production caps.** `caps` on the usecase is a test seam, as on the projection; no
  production caller passes it.
- **No reviewer-time measurement.** F2's gate asks for one; it needs real reviewers and stays parked as its own item.

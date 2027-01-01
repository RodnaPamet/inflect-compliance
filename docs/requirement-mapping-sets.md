# Requirement Mapping Sets

> Cross-framework traceability architecture for mapping requirements across compliance frameworks.

## Overview

The Requirement Mapping Set system provides data-driven cross-framework traceability.
It enables questions like:

- "If I'm compliant with ISO 27001 A.5.1, what does that imply for NIST CSF 2.0?"
- "Which SOC 2 requirements still need attention given my ISO 27001 posture?"

Mappings are **structural guidance**, not guarantees of compliance.

### Architecture

```
YAML Mapping Files (src/data/libraries/mappings/)
    │
    ▼
┌── Mapping Set Importer ───────────────────────┐
│ Parse → Validate (Zod) → Resolve refs → Upsert│
│ Output: RequirementMappingSet + RequirementMapping rows│
└────────────────────┬───────────────────────────┘
                     │
        ┌────────────┼───────────────────────┐
        ▼            ▼                       ▼
  Mapping        Resolution Engine   Traceability/Gap Analysis
  Repository     (BFS traversal)     (Business semantics)
  ┌──────────┐   ┌──────────────┐   ┌──────────────────────┐
  │ upsert   │   │ direct       │   │ Coverage confidence  │
  │ query    │   │ transitive   │   │ Gap status           │
  │ resolve  │   │ depth-limit  │   │ Explanations         │
  │ bulk ops │   │ cycle detect │   │ Conservative claims  │
  └──────────┘   └──────────────┘   └──────────────────────┘
```

## Domain Model

### Prisma Schema

```prisma
model RequirementMappingSet {
  id                String              @id @default(cuid())
  sourceFrameworkId String
  targetFrameworkId String
  name              String
  description       String?
  version           Int                 @default(1)
  sourceUrn         String?
  contentHash       String?
  createdAt         DateTime            @default(now())
  updatedAt         DateTime            @updatedAt

  sourceFramework   Framework           @relation("MappingSetSource")
  targetFramework   Framework           @relation("MappingSetTarget")
  mappings          RequirementMapping[]

  @@unique([sourceFrameworkId, targetFrameworkId])
}

model RequirementMapping {
  id                    String              @id @default(cuid())
  mappingSetId          String
  sourceRequirementId   String
  targetRequirementId   String
  strength              MappingStrength     @default(RELATED)
  rationale             String?
  metadataJson          String?
  createdAt             DateTime            @default(now())

  mappingSet            RequirementMappingSet
  sourceRequirement     FrameworkRequirement @relation("MappingSource")
  targetRequirement     FrameworkRequirement @relation("MappingTarget")

  @@unique([mappingSetId, sourceRequirementId, targetRequirementId])
}
```

### Mapping Strength Semantics

| Strength | Rank | Meaning |
|----------|------|---------|
| `EQUAL` | 5 | Semantically equivalent. Implementing source fully satisfies target and vice versa. |
| `SUPERSET` | 4 | Source fully covers target. Implementing source satisfies target, but target may not fully satisfy source. |
| `SUBSET` | 3 | Source partially covers target. Implementing source only partially satisfies target. |
| `INTERSECT` | 2 | Partial overlap. Shared ground but neither fully covers the other. |
| `RELATED` | 1 | Conceptually related. Useful for awareness, not for coverage claims. |

## YAML Mapping File Format

Mapping-set files live in `src/data/libraries/mappings/` and use a standalone schema
(separate from framework library files):

```yaml
urn: urn:inflect:mappingset:<source>-to-<target>
name: "Source → Target"
description: >
  Cross-framework traceability mapping description.
  Mappings are structural guidance — not guarantees of compliance.
version: 1
source_framework_ref: ISO27001-2022       # Must match Framework.key in DB
target_framework_ref: NIST-CSF-2.0        # Must match Framework.key in DB

mapping_entries:
  - source_ref: A.5.1                     # FrameworkRequirement.code
    target_ref: GV.OC-01                  # FrameworkRequirement.code
    strength: RELATED                      # EQUAL|SUPERSET|SUBSET|INTERSECT|RELATED
    rationale: Free-text explanation
```

### Validation Rules

| Condition | Behavior |
|-----------|----------|
| Invalid YAML syntax | `MappingSetParseError` (fast fail) |
| Schema violation (bad version, empty entries) | `MappingSetValidationError` (fast fail) |
| Invalid strength value | `MappingSetValidationError` (fast fail) |
| Source framework not in DB | `MappingSetReferenceError` (fast fail) |
| Target framework not in DB | `MappingSetReferenceError` (fast fail) |
| Source requirement code not found | Error recorded, entry skipped, import continues |
| Target requirement code not found | Error recorded, entry skipped, import continues |
| Content hash matches existing set | Import skipped (unless `force: true`) |
| An active mapping's pair is no longer named by any entry | Mapping retired (`validTo = now`), row kept; reads exclude it through `activeMappingWindow` |
| A retired mapping's pair is named again | Mapping revived (`validTo` cleared), same row |

### Adding a New Mapping File

1. Create `src/data/libraries/mappings/<source>-to-<target>.yaml`
2. Follow the YAML schema above
3. Ensure both frameworks are already imported into the database
4. Use conservative strength values — avoid `EQUAL` unless semantically justified
5. Call `importAllMappingSets(db)` or import individually

## Ingestion Pipeline

```
YAML File → Zod Parse → SHA-256 Hash → Dedup Check
                                          │
                                   ┌──────┴──────┐
                                   │ Hash Match   │ Hash Changed
                                   │ → Skip       │ → Continue
                                   └──────────────┘
                                          │
                              Resolve Framework Keys
                                          │
                              Resolve Requirement Codes
                                          │
                              Upsert MappingSet
                                          │
                              Upsert Mappings (bulk)
                                          │
                              Retire mappings the file no longer names
                                          │
                              Report {created, updated, retired, errors}
```

### Entrypoints

| Function | Module | Purpose |
|----------|--------|---------|
| `importMappingSet(db, stored, hash)` | `mapping-set-importer.ts` | Import one mapping set |
| `importAllMappingSets(db, dir?)` | `mapping-set-importer.ts` | Scan + import all mapping YAMLs |
| `parseMappingSetFile(path)` | `mapping-set-importer.ts` | Parse + validate from disk |
| `parseMappingSetString(yaml)` | `mapping-set-importer.ts` | Parse from string (testing) |
| `scanMappingSetDirectory(dir?)` | `mapping-set-importer.ts` | Find all mapping YAML files |

## Resolution Engine

### Traversal Strategy

**BFS (Breadth-First Search)** with:

- **Cycle detection**: Visited set prevents any requirement from being re-expanded
- **Depth limiting**: Configurable `maxDepth` (default 3, clamped to [1, 10])
- **Deterministic ordering**: Paths sorted by depth ↑, strength rank ↓, code alphabetically
- **Composed strength**: a path's strength is what its edges support saying about
  its two ends, composed in order (`composeMappingStrengths`), never just the
  weakest of them

Read each strength as sets of obligations: `SUPERSET` is A ⊇ B, `SUBSET` is
A ⊆ B, `INTERSECT` is "they share something", `RELATED` is no set relation.

| First step ↓ / then → | `EQUAL` | `SUPERSET` | `SUBSET` | `INTERSECT` | `RELATED` |
|---|---|---|---|---|---|
| `EQUAL` | `EQUAL` | `SUPERSET` | `SUBSET` | `INTERSECT` | `RELATED` |
| `SUPERSET` | `SUPERSET` | `SUPERSET` | `INTERSECT` | `INTERSECT` | `RELATED` |
| `SUBSET` | `SUBSET` | `RELATED` | `SUBSET` | `RELATED` | `RELATED` |
| `INTERSECT` | `INTERSECT` | `RELATED` | `INTERSECT` | `RELATED` | `RELATED` |
| `RELATED` | `RELATED` | `RELATED` | `RELATED` | `RELATED` | `RELATED` |

Two requirements that each overlap a third need not overlap each other, so a
chain of overlaps reads Related (owner decision, 24 December 2026). The order
matters, and a requirement reached at one depth by both a `SUPERSET` and a
`SUBSET` path is followed from both, since either can be the better start.

### Example

```
ISO A.5.1  ──EQUAL──▶  NIST GV.OC-01
                              │
                         ──SUBSET──▶  SOC2 CC1

A.5.1 → GV.OC-01:  depth=1, effectiveStrength=EQUAL
A.5.1 → CC1:       depth=2, effectiveStrength=SUBSET  (EQUAL then SUBSET)
```

### Entrypoints

| Function | Module | Purpose |
|----------|--------|---------|
| `resolveMapping(query, loadEdges)` | `mapping-resolution.ts` | BFS resolve all paths from a source requirement |
| `resolveMappingBatch(queries, loadEdges)` | `mapping-resolution.ts` | Resolve multiple sources in batch |
| `computeEffectiveStrength(edges)` | `mapping-resolution.ts` | The edges' strengths composed in order |

## Traceability & Gap Analysis

### Coverage Confidence Model

Raw mapping strengths are interpreted through a conservative business lens:

| Mapping Strength | Confidence Level | Product Meaning | Gap Status |
|-----------------|-----------------|-----------------|------------|
| `EQUAL` | `FULL` | Requirement fully satisfied | `COVERED` |
| `SUPERSET` | `HIGH` | Likely satisfied — verify scope | `COVERED` |
| `SUBSET` | `PARTIAL` | Gap remains — source too narrow | `PARTIALLY_COVERED` |
| `INTERSECT` | `OVERLAP` | Shared ground — review needed | `PARTIALLY_COVERED` |
| `RELATED` | `INFORMATIONAL` | Awareness only — **no coverage claim** | `REVIEW_NEEDED` |
| (none) | `NONE` | No mapping exists | `NOT_COVERED` |

> **Conservative principle**: Only `EQUAL` and `SUPERSET` produce actionable coverage.
> `SUBSET`, `INTERSECT`, and `RELATED` **never** count as "covered" in gap analysis.
> This prevents overclaiming compliance.

### Entrypoints

| Function | Module | Purpose |
|----------|--------|---------|
| `resolveTraceability(sourceReqId, targetFw, loader)` | `cross-framework-traceability.ts` | Traceability report for one requirement |
| `analyzeGaps(sourceReqs, targetReqs, ...)` | `cross-framework-traceability.ts` | Full cross-framework gap analysis |
| `strengthToConfidence(strength)` | `cross-framework-traceability.ts` | Map strength to coverage confidence |
| `determineGapStatus(confidence)` | `cross-framework-traceability.ts` | Map confidence to gap status |
| `generateExplanation(path)` | `cross-framework-traceability.ts` | Human-readable explanation |

## Rollout Status

### Supported Mapping Sets

Refs are YAML-library `ref_id`s, resolved by `mapping-set-importer.ts` against
`Framework.key` and `FrameworkRequirement.code`. Regenerate this table from the
directory rather than editing rows by hand.

| Source (`Framework.key`) | Target (`Framework.key`) | File | Entries |
|---|---|---|---|
| `AISVS-1.0` | `EU-AI-ACT-2024` | `aisvs-to-eu-ai-act.yaml` | 13 |
| `AISVS-1.0` | `ISO27001-2022` | `aisvs-to-iso27001.yaml` | 16 |
| `AISVS-1.0` | `ISO42001-2023` | `aisvs-to-iso-42001.yaml` | 14 |
| `AISVS-1.0` | `NIST-CSF-2.0` | `aisvs-to-nist-csf.yaml` | 13 |
| `AIUC-1` | `EU-AI-ACT-2024` | `aiuc-1-to-eu-ai-act.yaml` | 39 |
| `AIUC-1` | `IMDA-MGF-2026` | `aiuc-1-to-imda-mgf.yaml` | 49 |
| `AIUC-1` | `ISO27001-2022` | `aiuc-1-to-iso27001.yaml` | 59 |
| `AIUC-1` | `ISO42001-2023` | `aiuc-1-to-iso-42001.yaml` | 62 |
| `AIUC-1` | `OWASP-ASI-TOP10` | `aiuc-1-to-owasp-agentic.yaml` | 46 |
| `AIUC-1` | `SOC2-2017` | `aiuc-1-to-soc2.yaml` | 23 |
| `CIS-CONTROLS-V8` | `ISO27001-2022` | `cis-v8-to-iso27001.yaml` | 65 |
| `CIS-CONTROLS-V8` | `NIST-CSF-2.0` | `cis-v8-to-nist-csf.yaml` | 36 |
| `COSO-ICF-2013` | `ISO27001-2022` | `coso-to-iso27001.yaml` | 9 |
| `COSO-ICF-2013` | `SOC2-2017` | `coso-to-soc2.yaml` | 8 |
| `DORA-2022` | `ISO27001-2022` | `dora-to-iso27001.yaml` | 20 |
| `DORA-2022` | `NIS2-2022` | `dora-to-nis2.yaml` | 16 |
| `EU-AI-ACT-2024` | `AIUC-1` | `eu-ai-act-to-aiuc-1.yaml` | 39 |
| `FINOS-AIGF` | `EU-AI-ACT-2024` | `finos-aigf-to-eu-ai-act.yaml` | 9 |
| `FINOS-AIGF` | `ISO42001-2023` | `finos-aigf-to-iso-42001.yaml` | 53 |
| `IMDA-MGF-2026` | `AIUC-1` | `imda-mgf-to-aiuc-1.yaml` | 49 |
| `IMDA-MGF-2026` | `ISO42001-2023` | `imda-mgf-to-iso-42001.yaml` | 47 |
| `IMDA-MGF-2026` | `OWASP-ASI-TOP10` | `imda-mgf-to-owasp-agentic.yaml` | 27 |
| `ISO27001-2022` | `AIUC-1` | `iso27001-to-aiuc-1.yaml` | 59 |
| `ISO27001-2022` | `ISO27701-2019` | `iso27001-to-iso27701.yaml` | 10 |
| `ISO27001-2022` | `NIST-CSF-2.0` | `iso27001-to-nist-csf.yaml` | 14 |
| `ISO27001-2022` | `OWASP-ASI-TOP10` | `iso27001-to-owasp-agentic.yaml` | 39 |
| `ISO27001-2022` | `SOC2-2017` | `iso27001-to-soc2.yaml` | 26 |
| `ISO27701-2019` | `GDPR` | `iso27701-to-gdpr.yaml` | 43 |
| `ISO42001-2023` | `AIUC-1` | `iso-42001-to-aiuc-1.yaml` | 62 |
| `ISO42001-2023` | `EU-AI-ACT-2024` | `iso-42001-to-eu-ai-act.yaml` | 15 |
| `ISO42001-2023` | `IMDA-MGF-2026` | `iso-42001-to-imda-mgf.yaml` | 47 |
| `ISO42001-2023` | `OWASP-ASI-TOP10` | `iso-42001-to-owasp-agentic.yaml` | 38 |
| `NIS2-2022` | `ISO27001-2022` | `nis2-to-iso27001.yaml` | 24 |
| `NIST-CSF-2.0` | `SOC2-2017` | `nist-csf-to-soc2.yaml` | 15 |
| `NIST-PF-1.0` | `ISO27001-2022` | `nist-privacy-framework-to-iso27001.yaml` | 16 |
| `NIST-PF-1.0` | `NIST-CSF-2.0` | `nist-privacy-framework-to-nist-csf.yaml` | 17 |
| `NIST-SSDF-800-218` | `ISO27001-2022` | `ssdf-to-iso27001.yaml` | 15 |
| `NIST-SSDF-800-218` | `NIST-CSF-2.0` | `ssdf-to-nist-csf.yaml` | 15 |
| `NIST-SSDF-800-218` | `SOC2-2017` | `ssdf-to-soc2.yaml` | 13 |
| `OWASP-ASI-TOP10` | `AIUC-1` | `owasp-agentic-to-aiuc-1.yaml` | 46 |
| `OWASP-ASI-TOP10` | `IMDA-MGF-2026` | `owasp-agentic-to-imda-mgf.yaml` | 27 |
| `OWASP-ASI-TOP10` | `ISO27001-2022` | `owasp-agentic-to-iso27001.yaml` | 39 |
| `OWASP-ASI-TOP10` | `ISO42001-2023` | `owasp-agentic-to-iso-42001.yaml` | 38 |
| `OWASP-ASVS-4.0.3` | `ISO27001-2022` | `asvs-to-iso27001.yaml` | 129 |
| `OWASP-ASVS-4.0.3` | `NIST-SSDF-800-218` | `asvs-to-ssdf.yaml` | 129 |
| `SOC2-2017` | `AIUC-1` | `soc2-to-aiuc-1.yaml` | 23 |

**Total: 1523 mapping entries across 44 framework pairs.**

### Agentic pairs ship in BOTH directions

The ten pairs with an agentic framework on either side are the only ones that
ship a reverse file: OWASP Agentic AI Top 10 and the IMDA MGF against
ISO/IEC 42001, ISO/IEC 27001 and each other, and AIUC-1 against both of them,
both ISO standards, the EU AI Act and SOC 2. The reverse is the EXACT
transpose of the forward file with each strength inverted (`SUBSET` ⇄
`SUPERSET`; `EQUAL` / `INTERSECT` / `RELATED` are self-inverse), and
`tests/unit/agentic-framework-mappings.test.ts` fails if one side is edited
alone.

Because the reverse of a `SUBSET` is a `SUPERSET` — which gap analysis reads
as `COVERED` — every symmetric pair reserves either for an edge where meeting
the broader requirement as written necessarily meets the narrower one. None of
the AIUC-1 sets' 278 edges clears that bar. Of the nineteen such edges the
earlier agentic pairs carried, eighteen failed it on review (2026-10-24) and
are now `INTERSECT`; the one left is OWASP ASI07 → IMDA MGF-3.6, whose four
named failures are exactly what MGF-3.6 requires closed.
The AIUC-1 ⇄ SOC 2 pair maps onto the common criteria only, because the SOC 2
representation that installed SOC 2 controls link to carries no `A1` / `C1` /
`PI1` / `P1`.

Both directions are authored because both questions get asked of a new
framework: "what agentic coverage does my ISMS already give me" and "what does
my agentic control set give me toward the standard I certify against". For the
older pairs the second question is not asked, which is why they stay
one-directional.

### Transitive Traceability Chains

With every mapping set loaded, the resolution engine walks transitive paths up
to `maxDepth` (default 3):

```
NIS2 ──→ ISO 27001 ──→ NIST CSF ──→ SOC 2                    (3-hop)
NIS2 ──→ ISO 27001 ──→ SOC 2                                  (2-hop)
ISO 27001 ──→ NIST CSF ──→ SOC 2                              (2-hop)
ISO 27001 ──→ OWASP ASI ──→ IMDA MGF                          (2-hop)
NIS2 ──→ ISO 27001 ──→ OWASP ASI                              (2-hop)
```

The last two chains are the reason the ISO 27001 → OWASP ASI map is worth its
length: it is the only edge reaching an agentic framework from the ISMS side of
the graph, so without it every ISO 27001 / NIS2 / CIS posture stops one hop
short of an agentic readout.

### Planned Mapping Sets

| Source Framework | Target Framework | Priority |
|-----------------|-----------------|----------|
| SOC 2 | ISO 27001:2022 | Low — reverse direction of a primary mapping |
| NIST CSF 2.0 | ISO 27001:2022 | Low — reverse direction |

Reverse directions for the AGENTIC pairs are not on this list: they are
shipped, and the symmetry check above holds them to their forward files.

### Support Boundaries

- ✅ Domain model and repository (fully operational)
- ✅ YAML ingestion pipeline (fully operational)
- ✅ Resolution engine with BFS, cycles, depth limiting (fully operational)
- ✅ Traceability and gap analysis with conservative semantics (fully operational)
- ✅ Mapping data population (30 ordered framework pairs shipped)
- ✅ Product-facing gap-analysis usecase layer (fully operational)
- ✅ Lifecycle wiring into library-sync (fully operational)

The two remaining surfaces (admin browsing UI, readiness-PDF
wiring) are not built — see **Future work** at the bottom of this
document. The traceability and gap-analysis reports are reachable
over HTTP and on the framework page (below).

## Product-Facing Gap Analysis Usecase

The `gap-analysis.ts` usecase bridges persisted mappings to the resolution engine
and traceability business logic. It provides these entrypoints:

| Function | Module | Purpose |
|----------|--------|---------|
| `listAvailableMappingSets(db?)` | `gap-analysis.ts` | List all imported mapping sets with framework info and counts |
| `getRequirementTraceability(input, db?)` | `gap-analysis.ts` | "What does requirement X imply for framework B?" |
| `getFrameworkPairMappings(src, tgt, db?)` | `gap-analysis.ts` | List all mappings between two frameworks with semantic annotations |
| `performGapAnalysis(input, db?)` | `gap-analysis.ts` | Full cross-framework coverage analysis with per-requirement status |
| `preloadMappingEdges(db, rootIds, maxDepth?)` | `gap-analysis.ts` | Read the edges a walk can follow, one read per level (`maxDepth + 1` at most), and serve the walk from memory |

### Output Structure

Gap analysis output is structured for direct UI/report consumption:
- **Sorted gaps-first**: `NOT_COVERED` entries appear at the top
- **Conservative semantics**: Only `EQUAL`/`SUPERSET` produce `COVERED` status
- **Explainable**: Every entry includes human-readable explanations
- **Auditable**: Traceability findings include full edge chains with rationale
- **Summarized**: Coverage percentages, strength distributions, actionable counts

These usecases compare two framework CATALOGUES and take no tenant. Two of
them reach a page through `usecases/framework/mapping-reports.ts`, which runs
the walk in the global context and then reads the tenant's own controls on what
it returned in the tenant's context (see the table below).

## Where Tenants See the Mappings

Two product surfaces read the persisted mappings against a tenant's own
controls, and both go through one loader,
`services/inherited-requirement-coverage.ts`, so they cannot disagree about which
controls reach a requirement:

| Surface | Usecase | Question it answers |
|---------|---------|---------------------|
| A framework's Coverage tab, "Coverage from your other frameworks" (`?action=inherited-coverage` on the framework route) | `usecases/framework/inherited-coverage.ts` | Which of this framework's requirements do my controls on other frameworks reach, and through which mapping? |
| A registered agent's Coverage tab | `usecases/agent-coverage.ts` | Which OWASP agentic risks do this agent's tenant controls reach, directly or by mapping? |
| A requirement's Traceability sheet on the framework page (`?action=traceability&requirement=<code>`) | `usecases/framework/mapping-reports.ts` → `getRequirementTraceability` | Where does this requirement lead in every OTHER framework, and which of my controls sit there? |
| "Compare with another framework" on a framework's Coverage tab (`?action=gap-analysis&against=<key>`) | `usecases/framework/mapping-reports.ts` → `performGapAnalysis` | Which of that framework's requirements do this framework's mappings reach, and what does it add? |

The last two are the only surfaces of the walk's depth marker: each says so
when the walk stopped at `MAPPING_WALK_MAX_DEPTH` (3) hops with a reportable
mapping one hop further (`depthLimited`), and each says so when the mapping
edges it read were cut at `MAPPING_WALK_EDGE_CAP` (`MAPPING_EDGES`). Both walk
from every representation of a requirement
(`services/mapping-report-sources.ts`): the Frameworks list hides a library row
behind its installable twin, and every mapping set hangs off the library row.
The comparison names its best source under the open framework's own code
(`5.15`, not `A.5.15`), with the number of mappings the route went through.

NIS2 is the one family whose two representations share no code: the catalogue
carries articles (`Art.21(2)(a)`), the library twelve domains (`NIS2-RM`).
`domain/mapping-report-alignment.ts` joins them for everything that says what a
mapping reaches: all four surfaces above, the evidence-gap panel and coverage on
two dates (owner decision, 1 January 2027;
`services/paired-requirement-reach.ts`). Three articles make up `NIS2-RE` and two
`NIS2-GOV`, so each such article is marked as a part of its row and the part-of
step is composed into the strength. Coverage does not join a requirement's OWN
controls: the percentage, the SoA and readiness do not read the table, and a
control on a library row is not counted as an article's own. The comparison of
two frameworks, which counts no coverage, does list it under the article. Five
articles have no library row and no shipped mapping reaches them.

The first two resolve the source and target as framework FAMILIES (both representations,
both code spellings), count only routes the tenant holds a control on, and cap
inherited status at `PARTIALLY_COVERED`: a curated mapping is never coverage,
and nothing inherited is added to a framework's own coverage percentage.

## File Map

```
src/app-layer/domain/
├── requirement-mapping.types.ts         # DTOs, strength enum and composition, query inputs
└── mapping-report-alignment.ts          # NIS2 article → library row, for what a mapping reaches

src/app-layer/repositories/
└── RequirementMappingRepository.ts      # Prisma CRUD (global, no tenant scope)

src/app-layer/services/
├── mapping-set-importer.ts              # YAML parse → ref resolution → upsert
├── mapping-resolution.ts               # BFS traversal engine
├── cross-framework-traceability.ts      # Business semantics layer
├── mapping-report-sources.ts            # The rows a mapping report's walk starts from
├── paired-library-rows.ts               # The library rows a framework's requirements stand under
├── paired-requirement-reach.ts          # The rule for NIS2's two representations
└── inherited-requirement-coverage.ts    # Tenant controls reaching a requirement by mapping

src/app-layer/usecases/
├── gap-analysis.ts                     # Catalogue-level gap analysis entrypoints
├── framework/inherited-coverage.ts     # A framework's coverage from the tenant's other frameworks
├── agent-coverage.ts                   # Per-agent OWASP risk coverage (same loader)
└── library-sync.ts                     # Lifecycle orchestration (fw + mappings)

src/data/libraries/mappings/          # one file per ORDERED framework pair —
                                     # see the Supported Mapping Sets table

tests/unit/
├── requirement-mapping-repository.test.ts   # 27 tests
├── mapping-set-importer.test.ts             # 24 tests
├── mapping-resolution.test.ts               # 34 tests
├── cross-framework-traceability.test.ts     # 47 tests
├── mapping-architecture-integration.test.ts # 52 tests
├── library-sync-lifecycle.test.ts           # 18 tests
└── gap-analysis-usecase.test.ts             # 32 tests
```

## Testing

### Unit Test Summary

| Suite | Tests | Coverage |
|-------|-------|----------|
| RequirementMappingRepository | 27 | CRUD, upsert, bulk, queries |
| Mapping Set Importer | 24 | YAML parsing, hash dedup, ref resolution |
| Mapping Resolution Engine | 34 | BFS, cycles, depth, strength propagation |
| Cross-Framework Traceability | 47 | Business semantics, gap analysis, no-overclaim |
| Architecture Integration | 52 | YAML validation, cross-file consistency, end-to-end pipeline |
| Library Sync Lifecycle | 18 | Phase ordering, idempotency, failure isolation |
| Gap Analysis Usecase | 32 | Persisted→resolution pipeline, conservative semantics, framework filtering |
| **Total** | **234** | |

### Running Tests

```bash
# All mapping-related tests
npx jest tests/unit/requirement-mapping tests/unit/mapping tests/unit/cross-framework

# Full regression (all tests)
npx jest --no-coverage
```

## Mapping Data Contribution Guide

### Strength Selection Guidelines

When creating mapping YAML files, use these guidelines for strength values:

| Use `EQUAL` when... | Both requirements express **exactly the same** obligation |
|---------------------|----------------------------------------------------------|
| Use `SUPERSET` when... | Source requirement is **broader** and fully covers target |
| Use `SUBSET` when... | Source requirement is **narrower** and is wholly contained in the target: meeting the target, as written, necessarily meets the source |
| Use `INTERSECT` when... | Requirements **share common ground** but have distinct scopes |
| Use `RELATED` when... | Requirements are **conceptually related** but addressing different concerns |

**Default to `RELATED` when uncertain.** Overclaiming strength is worse than underclaiming — the gap analysis layer uses conservative interpretation, so `RELATED` mappings surface as "review needed" rather than "covered."

**`SUBSET` is a containment claim, not "covers part of".** A source that covers part of the target but also asks for things the target does not is `INTERSECT`. The difference is invisible in a one-way file and decisive in a symmetric pair, whose reverse turns every `SUBSET` into a `SUPERSET`, which gap analysis reports as `COVERED`. A broad control mapped onto a narrow risk is the common trap: ISO 27001 A.5.15 (access control) covers part of OWASP ASI03 (agent identity and privilege abuse), but it governs every system's access, so addressing ASI03 does not meet it, and the edge is `INTERSECT`.

### Rationale Best Practices

- Be specific about *why* the mapping exists
- Reference the semantic overlap, not just shared keywords
- Keep rationale under 200 characters for UI display

## Future work

The domain model, ingestion pipeline, resolution engine, and the
product-facing `gap-analysis.ts` usecase are all operational, and the
traceability and gap-analysis reports are reachable from the framework page.
Two surfaces remain unbuilt:

- Admin UI for mapping browsing (not yet implemented).
- Wiring into the readiness report PDF generator (not yet implemented).

Two further mapping sets remain planned (low priority — reverse
directions of the shipped primary mappings): SOC 2 → ISO 27001:2022
and NIST CSF 2.0 → ISO 27001:2022.
- Example: "Both address information classification and asset labeling requirements"

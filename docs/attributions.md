# Third-party attributions

This file records third-party sources whose licensed content is reused in the
Inflect Compliance framework libraries and cross-framework mappings. Framework
requirement descriptions in `src/data/libraries/*.yaml` are our own paraphrases
unless noted; only clause/article IDENTIFIERS and mapping RELATIONSHIPS are
ported from the sources below.

## Microsoft Data Protection Mapping Project (MIT)

- **Source:** https://github.com/microsoft/data-protection-mapping-project
- **License:** MIT, © Microsoft (project archived 2024-06).
- **What is reused:** the mapping RELATIONSHIPS and clause/article IDENTIFIERS
  between ISO/IEC 27701 and privacy regulations. No ISO 27701 control text is
  reproduced (ISO copyright is respected — our own short paraphrases live in the
  framework library); GDPR/CCPA/LGPD article references are public law.
- **Used in:**
  - `src/data/libraries/mappings/iso27701-to-gdpr.yaml`
- **Follow-on (wave 2):** the same project maps ISO 27701 to CCPA, LGPD (Brazil),
  and Canada/Australia/Hong Kong/Singapore/South Korea/Turkey regimes; each will
  land as an additional `mappings/iso27701-to-<regime>.yaml` under the same
  attribution.

## ISO/IEC standards (clause-reference only)

- **ISO/IEC 27001:2022**, **ISO/IEC 27002:2022**, **ISO/IEC 27701:2019**,
  **ISO/IEC 42001:2023** — ISO-copyrighted. The libraries carry only clause
  IDENTIFIERS and structure with original paraphrased descriptions; the
  normative text must be purchased from https://www.iso.org.

## Public-law and public-domain sources

- **GDPR — Regulation (EU) 2016/679** — EU public law; article numbers and
  titles cited verbatim. Official text: https://eur-lex.europa.eu/eli/reg/2016/679/oj
- **NIST** publications (CSF 2.0, Privacy Framework 1.0, SSDF SP 800-218) —
  U.S. Government public information.
- **OWASP** (AISVS, Top 10 Privacy Risks) — CC-BY-SA; paraphrased + attributed
  inline via the `[OWASP …]` marker.

## bgOffice Bulgarian spelling dictionary (MPL-2.0)

- **Source:** bgOffice OOo-spell-bg 4.3, http://bgoffice.sourceforge.net/,
  archive `OOo-full-pack-bg-4.3.zip` (sha512
  `1c4acf0c8377c6ec3f0dd26c84a5232be88b1fecabcb08dfae4f45bf819c770427731cbf1b01d65d3a182cccc3d0bcaabf3ab85735221e2ff09fc47bd66341d7`),
  files `bg_BG.dic` (sha256
  `c1d403ecf6588c3e23f9b57db2f905fda035e17c115d05736e1ce02ea17dacee`) and
  `bg_BG.aff` (sha256
  `8c068e82c939f1bd138195de393c9dcc5e5401f8003fc1faf80f5e82da28ef3f`).
- **Copyright:** 2001-2010 Radostin Radnev <radnev@gmail.com>.
- **License:** offered under GPL-2.0-or-later OR LGPL-2.1-or-later OR MPL-1.1;
  taken under MPL-1.1 and used under **MPL-2.0** through MPL-1.1 section 6.2
  (Islestone's owner decision 145 and its ADR 0007 E10, carried over by owner
  decision 813).
- **What is reused:** the two files, re-encoded from Windows-1251 to UTF-8 with
  LF line endings and the affix file's `SET` line changed to match, renamed
  `bulgarian.dict` (sha256
  `44408b1ee50301e8f9a133b0ec92565bb8be49818c444d91821876d447f58906`) and
  `bulgarian.affix` (sha256
  `cb6bfc56d6b1e70c812061086d7ec5ad6aaf6d35acd927a035f1cee0188ea477`). No word,
  flag or affix rule was changed.
- **Used in:** `deploy/postgres/tsearch_data/` (with the licence text, the
  upstream copyright statement and a README stating the change), installed by
  `deploy/postgres/Dockerfile` into the postgres-pgvector image for the PM
  module's text search. `deploy/postgres/dictionary.json` records the files, and
  `tests/guards/postgres-dictionary-pinned.test.ts` holds them, the record and
  this section equal.

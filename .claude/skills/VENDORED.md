# Vendored OpenShell Agent Skills

Four Agent Skills copied from NVIDIA/OpenShell. They teach a **coding** agent to
drive the `openshell` CLI, author sandbox policy, and debug a gateway. They are
developer tooling: the product runtime never loads them, and no product code,
workflow, or Flue skill references them.

## The pin

| | |
| --- | --- |
| Source | https://github.com/ai-openshell/openshell (the former `NVIDIA/OpenShell`, which redirects) |
| Commit | `152c59d3178039e3fbb4a5595f9fff7216a6be92` |
| Tag | `v0.1.10` (2026-11-24) |
| Upstream path | `skills/` |
| Licence | Apache License 2.0 — text in `LICENSE-Apache-2.0.txt` |
| Vendored | 2026-12-06 |

The commit is pinned deliberately. `npx skills add ai-openshell/openshell` fetches
whatever is on upstream's main branch at that moment, which would make these
skills describe a gateway other than the `v0.1.10` one this repository pins. Re-pin by changing the commit above and re-running the manifest.

Upstream ships **no NOTICE file** at this commit, so there is no upstream NOTICE
content to carry over. Attribution is in this repository's `NOTICE`.

## Manifest — SHA-256 of every vendored file

`tests/guardrails/vendored-openshell-skills.test.ts` recomputes these offline
and fails if any file drifts, so a local edit to vendor text turns CI red.

| SHA-256 | Bytes | File |
| --- | --- | --- |
| `48d3a74f5fc6ec81de4aa8dacd6d2fd8b2cd84a4894c3c1e6f9059b5cfed3a3b` | 8197 | `debug-inference/SKILL.md` |
| `6eac0ba30277395745e061174a8b109a0accf966b9cf194d5e8228d295d0342e` | 141042 | `debug-openshell-cluster/SKILL.md` |
| `e5c705e4498285a94d49e58d722f08dff26fe4184c31e40f5c4b57b96f2f82a2` | 14016 | `debug-openshell-cluster/references/supervisor-middleware.md` |
| `d172f3992f39c0104754009584b3746c0e3cc49f2543ebd2671d137963ed51f6` | 39199 | `generate-sandbox-policy/SKILL.md` |
| `60a3912debe46b70f2a7ec38ae88275223db1d312f21646194d580cbc4c8dc02` | 24569 | `generate-sandbox-policy/examples.md` |
| `e4b137c35587e85e8b61035243648cfdd4125c173162662f874903a276752959` | 61754 | `openshell-cli/SKILL.md` |
| `d07c0367e2861e7fe70fa1b679f879f4fa2f9138ade4457d44ecf8b2e135bb45` | 11431 | `LICENSE-Apache-2.0.txt` |

## Vendored byte-for-byte

No edits. A re-pin is therefore a clean diff against upstream rather than a
three-way merge against local changes. Every file above was additionally checked
against GitHub's own git blob SHA at the pinned commit, which verifies the
content independently of how it was downloaded.

**Local guidance goes in `OPENSHELL-LOCAL-NOTES.md`, never inside vendor text.**
That file records where this repository's standards differ from what these
skills teach — read it alongside them.

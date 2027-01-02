# 2027-01-01 — CLAUDE.md keeps the rules every session needs; area detail moves to guides

## Design

CLAUDE.md is loaded into every Claude Code session, whatever the task. It had
grown to about 672 KB, most of it the detail of a few areas that a given task
rarely touches. Eight blocks moved, word for word, into `.claude/guides/`:

| Guide | What moved |
| --- | --- |
| `identity-jml.md` | "Identity lifecycle — JML" |
| `legacy-access-recertification.md` | "Legacy access recertification" |
| `agentic-iam.md` | "Agentic AI for IAM roadmap" |
| `agent-code-execution.md` | "Agent code execution" |
| `microsoft-agent-365.md` | "Microsoft Agent 365" |
| `agent-engines.md` | "Claude agent engines" |
| `inflect-business-modules.md` | "Inflect Business module boundaries" |
| `confined-roles.md` | the `EXTERNAL_AUDITOR` and `CLIENT` bullets of "RBAC & Permissions" |

Each heading stays in CLAUDE.md with one paragraph: what the area is, its
global rules, the paths that mean "read the guide first", and the link.
CLAUDE.md is now about 193 KB.

## Decisions

- `.claude/guides/` rather than `docs/`: these are instructions for an
  assistant, not product or developer documentation, and under `docs/` they
  would need a classification and would fall under docs-accuracy's
  future-tense rule, which the moved text (roadmaps, deploy 1 of 2) was never
  written for. `.gitignore` ignores `.claude/*`, so `!.claude/guides/` is added
  beside `!.claude/skills/`, and the source-scan population guardrail checks
  the negation still works.
- Moved verbatim, nothing rewritten, so a reviewer can diff the blocks.
- The identity write journal guard reads the JML guide now, because the
  paragraphs it checks moved there.

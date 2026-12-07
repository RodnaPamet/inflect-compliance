# 2026-12-07 — the audit pilot may name the auditor's owner

**Commit:** `(this PR)` feat(agents): the audit pilot may name the auditor's owner

## Design

The pilot could not be set up in a workspace with one OWNER, and the two rules
that blocked it are each correct on their own:

```
  pilot            its caller must be SECOND line (OWNER_NOT_SECOND_LINE)
                   and it registered the auditor as ownerUserId: ctx.userId

  line of defence  never written on one's OWN membership — "a line its holder
                   declared is a claim, not a control"
```

So the caller's line could only be declared by a different OWNER. With one
OWNER there was nobody to declare it, the pilot refused, and no workpaper could
ever be written in that workspace. Found by the mobile audit, whose fixture
setup hit the 403 on every run (#6010, #6173).

`membership-line-of-defence.ts` already named both ways out — "it adds a second
OWNER, **or another member owns the auditor agent**" — and the pilot closed the
second off by hard-coding the caller. `ownerUserId` opens it.

The split the change rests on:

| | before | after |
| --- | --- | --- |
| who ACTS (and needs `admin.agent_registry`, `agent_tool_exposure`, `tests.create`) | the caller | the caller, unchanged |
| who is ACCOUNTABLE (and must be ACTIVE, SECOND line, independent) | the caller | the caller, or `ownerUserId` |

## Files

| File | Role |
| --- | --- |
| `src/app-layer/schemas/audit-pilot-setup.schemas.ts` | `ownerUserId` on the `.strict()` body |
| `src/app-layer/usecases/audit-pilot-setup.ts` | resolves the owner once; the membership, line, independence, ownership compare and both writes read it |
| `src/app/api/t/[tenantSlug]/admin/agents/audit-pilot/route.ts` | passes it through |
| `docs/agentic-iam-roadmap.md`, `CLAUDE.md` | both said the auditor is owned by the caller |

## Decisions

- **No new authority.** `registerAgent` already accepts an owner other than the
  caller and holds its own bar — the owner must be a member of the tenant, and
  `assertAuditorIndependentInTx` must pass. So this adds no gate and invents no
  permission; it stops the pilot from being narrower than the register beneath
  it. The route's `admin.agent_registry` is unchanged.

- **The permission check stays on the CALLER, and its message changed.** It
  reads `ctx` — `meetsAgentGovernanceWrite`, `tests.create` — because the caller
  makes every write. It used to be labelled `${owner} does not hold …`, which
  was accurate only while the two were the same person; it now says "The
  caller".

- **A named owner who is not a member is `OWNER_NOT_A_MEMBER`, not
  `OWNER_NOT_ACTIVE`.** The refusal already existed in the union, raised by the
  CLI when it cannot resolve `--owner`. A missing membership and a deactivated
  one are different mistakes, so the route path names them differently. Only
  when an owner was named: with no `ownerUserId` the behaviour is unchanged,
  which is what keeps the CLI path byte-identical.

- **The page gets no owner picker.** The route accepts the field and the page
  keeps sending none, so it still sets up an auditor owned by the signed-in
  owner. A picker is a UI decision, and the workspace that needs this most
  reaches the pilot from the API or the CLI.

- **`readPilotOwnerLineOfDefence` still answers about the caller.** It feeds the
  page's own readiness line, and the page names no other owner. A picker would
  have to pass the chosen member here too.

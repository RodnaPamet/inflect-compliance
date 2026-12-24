# 2026-12-24 — One general description for `search_knowledge`

## Design

A tool's description is pinned per workspace on its first call, and a build that
changes it is refused there until an administrator approves the new text
(`src/lib/mcp/tool-manifest.ts`). #6735 added two source names to the
description of `search_knowledge` and so, by the code, withdrew document search
from every workspace that had used it. Its own note says production's search was
unchanged, which was true of the results and not of the pin.

The description now names policies and evidence files and says "any other text
this workspace has made searchable" for the rest. The citation already says what
kind of record a passage comes from. A unit test holds the hash of the
description and of the schema.

## Decisions

- **A new text rather than the old one back.** Restoring the text from before
  #6735 would have healed the pin without anybody approving, and broken it again
  when the next source opens (uploaded notes). One approval now covers both.
- **No automatic re-pin on deploy.** The pin exists to catch a description that
  moved. A deploy that re-pinned built-in tools would make the check say nothing
  about them.

## After the deploy

An administrator of each workspace that has used document search opens an agent's
**Tools** tab, finds `search_knowledge` under **Tool definition pins**, reads the
text and approves it. One approval covers every agent there. Until then an agent or the assistant is refused the
tool there, with `tool_manifest_unapproved` in the audit log.

`docs/knowledge-store.md` and `docs/sub-processors.md` (e) said the index held
one source and that no passage was sent anywhere. Both now describe what runs.

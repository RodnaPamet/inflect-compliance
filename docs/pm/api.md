# The public API

The module's public API, version 1, for programs: a sync job, a report, an integration of your own. It is reached only with an API key, at `/api/t/<slug>/pm/v1/`, and its contract is the OpenAPI document `public/openapi-pm-v1.json` (OpenAPI 3.1). The decisions are [ADR 0020](adr/0020-public-api-and-keys.md) (owner decisions 641 to 660) and the module map's 823 and 824, which put the API under the workspace's address and the keys with the Platform.

The routes beside it, `/api/t/<slug>/pm/…`, are the pages' own: they change whenever the pages do, and an API key is refused at all of them.

## API keys

A key is one of the Platform's API keys (`iflk_…`; [API consumer guide](../api-consumer-guide.md)): made, listed and revoked on its page, `/admin/api-keys`, by a signed-in person holding `admin.manage`. The key is shown once. For this module you choose:

- **Scopes**, at least one, from a closed list. You can name only the scopes whose permissions your role in the module holds. A wildcard scope carries none of them.

  | Scope | What it allows |
  |---|---|
  | `pm:read` | Reading projects, teams and their statuses, work item types, labels, cycles, milestones, custom fields and members |
  | `pm_work_items:read` | Reading work items with their relations, links and comments |
  | `pm_work_items:write` | Creating and changing work items: their fields, assignee, waiting on, cycle, milestone, labels, custom-field values, relations and links |
  | `pm_comments:write` | Commenting on work items, and changing or deleting your own comments |
  | `pm_work_items:delete` | Deleting and restoring work items |

- **Projects**: every project you can see, or 1 to 50 named ones. A key limited to projects sees only those; if they are all deleted it sees nothing.

**A key acts for the member who made it.** Every request runs with that member's permissions in the module as they are when the request arrives, cut to the key's scopes and projects. If their role is narrowed, so is the key.

**An agent's key** (one bound to a registered agent) is refused here with 403 `AGENT_USES_TOOLS`: an agent reads the module through its tools ([Handing work items to an agent of your own](../pm-external-agents.md)).

## Calling the API

```sh
curl -H "Authorization: Bearer $INFLECT_API_KEY" https://<your host>/api/t/<slug>/pm/v1/workspace
```

- **Authentication**: `Authorization: Bearer iflk_…` on every request. A signed-in person's session is refused (403 `API_KEY_REQUIRED`): call the API from a program, never from a browser page.
- **The workspace** is in the address, and the key has to be one of its own. `GET /workspace` answers its slug and name, and the calling key's scopes, expiry and projects.
- **Ids and keys.** Every object has an `id`. A work item's path parameter also takes its key (`ISL-123`), including a key it had before it moved project.
- **Names are the app's words**: a work item's status is `statusId` and `statusCategory`, never a model name.
- **Dates**: date-only fields (`dueDate`, `startDate`, a cycle's `startsOn`) are `YYYY-MM-DD` and carry no time zone; timestamps are ISO 8601 in UTC.
- **Rich text**: a description or comment is answered twice, as an item-text document (`description`, `body`) and as its plain text (`descriptionText`, `bodyText`). A write takes either: a document, or a plain string, converted by its lines (never read as Markdown). A string's `<@memberId>` tokens mention those members, as your own text in the app would: the key writes as you.

### The routes

| Route | Scope | Answers |
|---|---|---|
| `GET /workspace` | any live key | The workspace and the calling key |
| `GET /members` | `pm:read` | Active members with their role |
| `GET /projects` | `pm:read` | Projects the key may see (`teamId`, `archived=true`) |
| `GET /projects/{projectId}` | `pm:read` | One project |
| `GET /projects/{projectId}/milestones` | `pm:read` | Its milestones with their progress |
| `GET /projects/{projectId}/custom-fields` | `pm:read` | Its custom fields with their options (`archived=true`) |
| `GET /teams` | `pm:read` | Teams |
| `GET /teams/{teamId}/statuses` | `pm:read` | A team's statuses in workflow order (`archived=true`) |
| `GET /work-item-types` | `pm:read` | Work item types (`archived=true`) |
| `GET /labels` | `pm:read` | Labels (`teamId`) |
| `GET /cycles` | `pm:read` | Cycles (`teamId`, `status`: `upcoming`, `current`, `ended`, `completed`) |
| `GET /work-items` | `pm_work_items:read` | A page of work items, filtered and ordered |
| `GET /work-items/{workItemId}` | `pm_work_items:read` | One work item, by id or key |
| `GET /work-items/{workItemId}/relations` | `pm_work_items:read` | Its relations |
| `GET /work-items/{workItemId}/links` | `pm_work_items:read` | Its links |
| `GET /work-items/{workItemId}/comments` | `pm_work_items:read` | A page of its comments, oldest first |
| `POST /work-items` | `pm_work_items:write` | Creates a work item (201) |
| `PATCH /work-items/{workItemId}` | `pm_work_items:write` | Changes its title, description, priority, type or dates, or its status alone |
| `DELETE /work-items/{workItemId}` | `pm_work_items:delete` | Deletes it with its sub-items (`deletedCount`) |
| `POST /work-items/{workItemId}/restore` | `pm_work_items:delete` | Restores a deleted item, by its id, with what was deleted with it |
| `PUT /work-items/{workItemId}/assignee` | `pm_work_items:write` | Assigns it (`assigneeId`, `null` for nobody) |
| `PUT /work-items/{workItemId}/waiting-on` | `pm_work_items:write` | Names the member an open item waits on (`waitingOnId`, or `null`). It ends a wait on a firm, and cannot begin one |
| `PUT /work-items/{workItemId}/cycle` | `pm_work_items:write` | Puts it in a cycle of its team that is not completed (`cycleId`, or `null`) |
| `PUT /work-items/{workItemId}/milestone` | `pm_work_items:write` | Puts it in a milestone of its project (`milestoneId`, or `null`) |
| `PUT /work-items/{workItemId}/labels` | `pm_work_items:write` | Replaces its labels with the ones named (`labelIds`) |
| `PUT /work-items/{workItemId}/custom-fields/{fieldId}` | `pm_work_items:write` | Sets one custom field's value, parsed against its type (`value`, `null` clears it) |
| `POST /work-items/{workItemId}/relations` | `pm_work_items:write` | Relates it to another item, by id or key: `BLOCKS`, `RELATES` or `DUPLICATES` (201) |
| `DELETE /work-items/{workItemId}/relations/{relationId}` | `pm_work_items:write` | Removes one of its relations |
| `POST /work-items/{workItemId}/links` | `pm_work_items:write` | Links a URL, pull request or commit (201) |
| `DELETE /work-items/{workItemId}/links/{linkId}` | `pm_work_items:write` | Removes one of its links |
| `POST /work-items/{workItemId}/comments` | `pm_comments:write` | Comments on it (201) |
| `PATCH /work-items/{workItemId}/comments/{commentId}` | `pm_comments:write` | Changes your own comment |
| `DELETE /work-items/{workItemId}/comments/{commentId}` | `pm_comments:write` | Deletes your own comment |

The document lists every parameter and field; a parameter a route does not know is a 400. `GET /work-items` takes the list's filters (`projectId`, `teamId`, `typeId`, `statusId`, `statusCategory`, `priority`, `labelId`, `parentId`, `assigneeId`, `createdById`, `cycleId`, `milestoneId`, `waitingOnId`, `due`, `q`, `includeArchived`) and an order (`order`, `dir`). `waitingOnId` takes a member's id, or `firm:` and a firm's id. An item names the firm it waits on in `waitingOnFirm` (`id` and `name`, or `null`).

An item's own answer and a comment carry `writtenByAgent` (`id` and `name`, or `null`): the agent that made or wrote it by itself, with the rights of the person in `createdById` or `authorId` and with nobody approving it. `name` is `null` once the agent is removed. What a person approved is that person's, and says `null`; so does everything else. A list of items leaves the field out.

### Writes

Every write goes through the same rules a person's change in the app does: the item's type's field set (400 `FIELD_SET_UNMET` naming the fields a create or a change leaves out, 400 `FIELD_HIDDEN` for a field the type hides), a project that is archived (409 `PROJECT_ARCHIVED`), a closed item for waiting on (409 `ITEM_CLOSED`), a start after the due date (400 `START_AFTER_DUE`), the blocks cycle (409), the item's bells, its watchers' notices, its Activity and the workspace's automations. The audit trail records each write as the key's. What only a person may do is not in v1: an estimate, an item's answer, a review response, time.

- **A body** is JSON, at most 1,000,000 bytes (413 above). A field the route does not take is a 400, never ignored.
- **Status alone.** `PATCH /work-items/{id}` changes the status (`statusId`, another status of the item's team) only when it names nothing else; with another field it is 400 `STATUS_CHANGED_ALONE`. Send two requests.
- **Versions.** A work item's answer carries `version` and an `ETag: "<version>"`. Send it back as `If-Match: "<version>"`: a title or description change without it is 428, and any change naming a version the item has moved past is 409 `VERSION_CONFLICT` (read it again, then decide). The other changes take `If-Match` when you name it and do not need it.
- **Your own comments.** A key changes and deletes only its person's comments (403 otherwise), and never moderates another member's, even an Owner's key. An item's marked answer cannot be changed or deleted (409 `ANSWER_LOCKED`).

### Idempotent requests

A `POST` may carry `Idempotency-Key: <value>`, 1 to 255 visible ASCII characters (a UUID is usual; 400 `IDEMPOTENCY_KEY_INVALID` otherwise). Send the same value when you send the same request again after a timeout or a dropped connection:

- the same value, method, path and body (byte for byte) within 24 hours answers the first request's answer again, with `Idempotent-Replayed: true`, and writes nothing;
- the same value with a different request is 422 `IDEMPOTENCY_KEY_REUSED`;
- the same value while the first request is still being answered is 409 `IDEMPOTENCY_KEY_IN_USE`: wait, then send it again.

Only a success is kept. A request answered with an error frees its value, so you can fix the request and send it with the same value. A value is your key's alone (another key's same value is another request), and after 24 hours it is new again. What is stored is the value's and the request's SHA-256 and the encrypted answer, never the value or the body. If the server stops before it has answered, the value stays in use until its 24 hours are over: the write may have happened, so read before you send it with a new value. `PATCH`, `PUT` and `DELETE` ignore the header: send them again as they are.

### Pages

Two routes answer a page at a time: `limit` (1 to 100) and `cursor`. A page answers `{ items, pageInfo: { hasNextPage, nextCursor } }`; pass `nextCursor` back as `cursor` until `hasNextPage` is false. A cursor is opaque and belongs to the same filters and order; a changed filter starts again from the first page. The other lists answer `{ items }` whole.

### Errors

Every error is the same envelope:

```json
{ "error": { "code": "FORBIDDEN", "message": "This API key does not have the pm_work_items:read scope.", "requestId": "…" } }
```

| Status | When |
|---|---|
| 400 | A parameter or body is not valid (`details` names it) |
| 401 | The key is missing, malformed, unknown, revoked or expired |
| 403 | The key lacks the route's scope (`SCOPE_REQUIRED`), or its person lacks the permission behind it. Recorded in the workspace's audit trail. |
| 404 | Not found, or not visible to the key (another workspace's, another project's, deleted) |
| 409 | A conflict: a stale version (`VERSION_CONFLICT`), an archived project, an idempotent request still being answered (`IDEMPOTENCY_KEY_IN_USE`) |
| 413 | The body is larger than 1,000,000 bytes |
| 422 | An `Idempotency-Key` used for a different request (`IDEMPOTENCY_KEY_REUSED`) |
| 428 | A title or description change without `If-Match` |
| 429 | A limit was reached; `Retry-After` says how many seconds to wait |

A refusal's reason is `error.details.reason` where the status alone does not say it (`VERSION_CONFLICT`, `FIELD_SET_UNMET`, `FIELD_HIDDEN`, `STATUS_CHANGED_ALONE`, `IDEMPOTENCY_KEY_INVALID`, a scope's `SCOPE_REQUIRED`), and `error.code` for the idempotency conflicts (`IDEMPOTENCY_KEY_REUSED`, `IDEMPOTENCY_KEY_IN_USE`).

Every response carries `X-API-Version`, the date of the error contract.

### Limits

| Bucket | Limit |
|---|---|
| One key, reads | 120 a minute |
| One key, writes | 60 a minute |
| One workspace, every key together | 1,200 a minute |

The Platform's own meter for reads at the edge runs before these ([rate-limiting.md](../rate-limiting.md)).

## Webhooks

The other direction: a webhook sends a signed `POST` to a URL a workspace admin chose each time one of the chosen events happens. Webhooks are set up in Settings → Webhooks by a holder of `pm_integrations.manage`, never through v1 or with a key. A delivery's body is `{ type, id, occurredAt, workspace, actor, data }` through the same serializer as v1 (so `statusId`, never `stateId`), with `data.workItem` naming an item's key, title, status and project key; its headers are Standard Webhooks' (`webhook-id`, `webhook-timestamp`, `webhook-signature: v1,…`). The events, the payload, how to verify a signature in three languages, the retries and holds and the delivery log are [webhooks.md](webhooks.md).

## Versioning

v1 changes only additively: a new route, a new optional parameter, a new field. A program must ignore fields it does not know. A change that would break a program is a `v2`, and v1 is kept for twelve months after v2 is published. The committed OpenAPI document is built from the route table, and a test refuses one that differs.

## Where the code is

| What | Where |
|---|---|
| The route table | `V1_ROUTES` in `src/lib/pm/api/v1/routes.ts`: the document, the test matrix and the check over the files read it |
| The door every handler goes through | `withPmApiKey('<scope>', …)` in `src/lib/pm/api/v1/context.ts`, inside `requirePermission` |
| Shapes and names | `schemas.ts` and `serialize.ts` beside it, the one place a model's name becomes a public name |
| Handlers | `src/app/api/t/[tenantSlug]/pm/v1/`. Each calls the use case a person's page calls, never a repository |
| A key's projects | `src/app-layer/usecases/pm/api-key-limit.ts`, table `ApiKeyProjectLimit` |
| Idempotent requests | `src/app-layer/usecases/pm/api-idempotency.ts`, table `ApiIdempotentRequest`, job `pm-api-idempotency-purge` (nightly) |
| Tests | `tests/integration/pm-api-v1.test.ts` drives every row through its handler; `tests/unit/pm/api-v1-routes.test.ts`, `tests/unit/pm/api-v1-openapi.test.ts`, `tests/guards/pm-api-key-reach.test.ts` |

After a change of a route or a shape, run `npm run openapi:pm` and commit `public/openapi-pm-v1.json`.

What Islestone's keys had and these do not: a keys page for every member, "Replace key", a reminder before a key expires, and a notice of a revoked key.

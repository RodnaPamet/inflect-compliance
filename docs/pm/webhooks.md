# Webhooks

A webhook sends a signed `POST` to a URL you choose each time something happens in your workspace: a work item is created, a review round completes, a checklist record is signed off. The rules come from [ADR 0020](adr/0020-public-api-and-keys.md) §13 and its owner decisions 653 to 658. The public API that a program calls is [api.md](api.md); a webhook is the other direction.

## Who sets one up

A webhook is the workspace's, not a person's. It is made and changed in **Settings → Webhooks** (`/admin/pm/webhooks`) by a holder of `pm_integrations.manage` (Owners and Admins), a signed-in person: an API key, an automation or an agent never configures where data goes. Deliveries are built as the workspace's system user, so nothing stops when the person who made a webhook leaves.

A webhook is either the workspace's (it hears the events of every project but the [private](work-items.md#private-projects) ones, and the workspace's pages) or one project's (it hears only that project's events). What came into a project from a private one says `unseen-project` where the other project's id would be. A workspace holds at most 25 webhooks.

Each webhook has:

- a **name**;
- a **URL**: `https`, a public address, no user name or password in it (use the signing secret), at most 2,000 characters. The URL is encrypted at rest; lists and the log show its host, and only the edit form shows the whole URL;
- its **events**: one or more of the catalogue below;
- **On** or **Off**. A webhook that is Off queues nothing.

When you make a webhook, or "Replace secret", the **signing secret** (`whsec_…`) is shown once. Copy it then: it is never shown again.

## Events

The events are the automation engine's catalogue ([automation-events.md](automation-events.md)), under their public names:

| Event | When |
|---|---|
| `work_item.created`, `.updated`, `.status_changed`, `.assigned`, `.waiting_on_changed`, `.labels_changed`, `.custom_field_changed`, `.cycle_changed`, `.milestone_changed`, `.goal_changed`, `.estimate_changed`, `.relation_added`, `.relation_removed`, `.moved`, `.deleted`, `.restored` | A work item changed |
| `comment.added` | A comment on a work item |
| `review_round.sent`, `.completed`, `.returned` | A work item's review round |
| `cycle.completed` | A cycle closed |
| `intake_request.received`, `.decided` | An intake request |
| `checklist_record.started`, `.moved`, `.completed`, `.cancelled`, `check_result.recorded`, `checklist_section.signed_off` | A checklist record |
| `page.created`, `.renamed`, `.moved`, `.deleted`, `.restored`, `.edited`, `page_comment.added` | A page or canvas |
| `webhook.test` | "Send test" only |

The names above never change (v1's additive rule). The list is typed over the engine's catalogue, so a new event does not compile until it has a public name.

A webhook cannot listen to the four triggers a schedule drives: a date trigger's offset and a recurring rule's time belong to one rule, so `work_item.due`, `cycle.started`, `milestone.due` and `automation_rule.schedule_fired` are never offered among a webhook's events and a save naming one is refused. They reach a webhook only through a rule's "Call webhook" action, a delivery with cause `AUTOMATION` ([automation-events.md](automation-events.md), "Schedules, webhooks and review steps").

## The payload

Every delivery's body is one JSON object:

```json
{
  "type": "work_item.status_changed",
  "id": "whd_4f0c3b1e8a2d9c7b6e5f4a3b2c1d0e9f",
  "occurredAt": "2026-12-12T09:15:02.311Z",
  "workspace": { "slug": "acme" },
  "actor": { "kind": "member", "memberId": "cm…" },
  "data": {
    "projectId": "cm…",
    "teamId": "cm…",
    "version": 7,
    "fromStatusId": "cm…",
    "toStatusId": "cm…",
    "fromStatusCategory": "UNSTARTED",
    "toStatusCategory": "STARTED",
    "workItem": {
      "id": "cm…",
      "key": "ISL-42",
      "version": 7,
      "title": "Replace the inverter's fan",
      "statusName": "In progress",
      "projectKey": "ISL"
    }
  }
}
```

- `id` is the delivery's identity, also sent as the `webhook-id` header: the same on every attempt and on "Send again". Use it to drop a delivery you already handled.
- `actor.kind` is `member` (with `memberId`), `api_key` (with `memberId`, the key's person), `automation` or `system`. Where an agent made the change by itself, with the rights of the member it works for and with nobody approving it, the member's `actor` also has `"via": "agent"` and `agentId`. A change that a person approved is that person's, without `via`.
- `data` holds the event's ids and enums, never a description, a comment's text or a field's value. `work_item.waiting_on_changed` says a person as `fromWaitingOnId` and `toWaitingOnId`, and a firm (8.4h) as `fromWaitingOnFirmId` and `toWaitingOnFirmId`: ids, not names.
- For an event about a work item or one of its comments, `data.workItem` adds the item's key, its title, its status's name and its project's key (decision 654). They are read when the delivery is built, after the change committed, so they may be newer than the change the event names: `version` says which version they were read at. An item that has since been purged keeps its `id` with `key`, `version`, `title`, `statusName` and `projectKey` set to `null`; a deleted item still has its names. Events about anything else carry ids and enums only.
- Deliveries are not promised in order. Each carries `occurredAt` and, for an item, its `version`; compare them rather than relying on arrival.
- `webhook.test`'s `data` is `{ "webhookId": "…" }`.

## Headers and the signature

Deliveries follow [Standard Webhooks](https://www.standardwebhooks.com/):

| Header | Value |
|---|---|
| `content-type` | `application/json` |
| `webhook-id` | The delivery's id (as in the body) |
| `webhook-timestamp` | Seconds since 1970, when this attempt was signed |
| `webhook-signature` | `v1,<base64 HMAC-SHA256>`; during the 24 hours after "Replace secret", two of them separated by a space, the new secret's first |
| `user-agent` | `Islestone-Webhooks/1` |

The signed text is `<webhook-id>.<webhook-timestamp>.<body>`, the body exactly as received. The key is the secret's base64 part after `whsec_`, decoded. To verify:

1. Read the body as bytes before parsing it.
2. Refuse a timestamp more than five minutes from your clock (a replay).
3. Compute the signature and compare it, in constant time, with each `v1,` entry of the header; one match is enough.

Node (no library):

```js
import { createHmac, timingSafeEqual } from 'node:crypto';

export function verify(secret, headers, body /* string, exactly as received */) {
  const id = headers['webhook-id'];
  const ts = headers['webhook-timestamp'];
  if (Math.abs(Date.now() / 1000 - Number(ts)) > 300) return false;
  const key = Buffer.from(secret.replace(/^whsec_/, ''), 'base64');
  const expected = createHmac('sha256', key).update(`${id}.${ts}.${body}`).digest();
  return headers['webhook-signature'].split(' ').some((entry) => {
    const [version, sig] = entry.split(',');
    if (version !== 'v1' || !sig) return false;
    const given = Buffer.from(sig, 'base64');
    return given.length === expected.length && timingSafeEqual(given, expected);
  });
}
```

Python (standard library):

```python
import base64, hashlib, hmac, time

def verify(secret: str, headers: dict, body: bytes) -> bool:
    msg_id = headers["webhook-id"]
    ts = headers["webhook-timestamp"]
    if abs(time.time() - int(ts)) > 300:
        return False
    key = base64.b64decode(secret.removeprefix("whsec_"))
    signed = msg_id.encode() + b"." + ts.encode() + b"." + body
    expected = base64.b64encode(hmac.new(key, signed, hashlib.sha256).digest()).decode()
    for entry in headers["webhook-signature"].split(" "):
        version, _, sig = entry.partition(",")
        if version == "v1" and hmac.compare_digest(sig, expected):
            return True
    return False
```

Go (standard library):

```go
package webhooks

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"math"
	"strconv"
	"strings"
	"time"
)

func Verify(secret, id, timestamp, signatureHeader string, body []byte) bool {
	ts, err := strconv.ParseInt(timestamp, 10, 64)
	if err != nil || math.Abs(float64(time.Now().Unix()-ts)) > 300 {
		return false
	}
	key, err := base64.StdEncoding.DecodeString(strings.TrimPrefix(secret, "whsec_"))
	if err != nil {
		return false
	}
	mac := hmac.New(sha256.New, key)
	mac.Write([]byte(id + "." + timestamp + "."))
	mac.Write(body)
	expected := mac.Sum(nil)
	for _, entry := range strings.Split(signatureHeader, " ") {
		version, sig, ok := strings.Cut(entry, ",")
		if !ok || version != "v1" {
			continue
		}
		given, err := base64.StdEncoding.DecodeString(sig)
		if err == nil && hmac.Equal(given, expected) {
			return true
		}
	}
	return false
}
```

The Standard Webhooks libraries (`standardwebhooks` for several languages) verify the same headers. The specification's published test vector, to check a receiver with, is in `tests/unit/pm/webhook-parts.test.ts`.

**Replace secret** makes a new secret and shows it once; for 24 hours every delivery carries both signatures, so you can move your receiver to the new secret without missing one.

## Answering, retries and holds

Answer with any 2xx within 10 seconds; the body you send back is read to at most 1 KB and dropped, never stored. A redirect is not followed: it fails the delivery.

| Your answer | What happens |
|---|---|
| 2xx | Succeeded |
| A network failure, a timeout, 408, 425, 429 or any 5xx | Tried again |
| Anything else (a 4xx, a redirect, a refused address) | Failed at once |

A delivery gets **eight attempts over about 22 hours**: at once, then 1 minute after, 5, 15, 1 hour, 3, 6 and 12, each delay moved up to 20 % either way so that many deliveries do not arrive together. A 429's `Retry-After` (seconds or a date) is honoured up to 6 hours. After the eighth attempt the delivery fails with `ATTEMPTS_EXHAUSTED`.

At most four deliveries to one webhook are in flight at once; the rest wait their turn, and none is dropped.

A webhook is put **On hold** (with one bell to every holder of `pm_integrations.manage`):

- **Repeated failures**: every delivery to it in the last 3 days failed, and there were at least 20 of them;
- **URL refused**: its address resolved to a private or reserved network at delivery time (checked again on every attempt, so a name that later points inside a network is caught);
- **Project archived**: its project was archived or deleted (held at the next event).

While held, events are not queued for it. Fix the cause, then turn it on again: the hold is cleared and deliveries start with the next event; what happened while it was held is not sent. A webhook turned Off, held or deleted cancels its deliveries still waiting (`WEBHOOK_OFF`, `WEBHOOK_HELD`, `WEBHOOK_DELETED`).

## The delivery log

Each webhook's page in Settings has its **Delivery log**: every delivery of the last 30 days with its event, cause (An event, An automation, Send test, Send again), status (Waiting, Sending, Delivered, Failed, Cancelled), attempts and last HTTP status. A row opens its attempts (time, HTTP status, time taken, failure) and the body that was sent. The response body is never kept. The log is read again every 15 seconds while it is open. Deliveries older than 30 days are deleted each night.

- **Send test** sends a `webhook.test` delivery now (five an hour a webhook). It shows in the log; a failed test never counts toward a hold, and a delivered one, like any delivery that succeeds, ends a run of failures.
- **Send again** on a delivery that has ended (delivered, failed or cancelled) sends a new delivery with the same `webhook-id` and the same body, signed now with the webhook's current URL and secret. It names the delivery it was sent from.
- **Send again every failed delivery…** does the same for every failed delivery of the webhook in a window you choose within the 30 days, at most 1,000 at once.

Send test and Send again are refused while the webhook is Off or on hold.

## Privacy

The URL, the secrets and every delivery's body are encrypted at rest ([epic-b-encryption.md](../epic-b-encryption.md)). A delivery's body holds an item's title, status name and project key: they leave the workspace because a holder of `pm_integrations.manage` chose the URL and the events, and they are kept only in the encrypted body for the log's 30 days. Logs, audit entries, metrics and errors carry ids, hosts, statuses and counts: never a secret, a URL's path or query, a body, a title or a response. The audit trail records `WEBHOOK_CREATED`, `_UPDATED`, `_TURNED_ON`, `_TURNED_OFF`, `_SECRET_REPLACED`, `_DELETED`, `_HELD`, `_TEST_SENT`, `WEBHOOK_DELIVERIES_SENT_AGAIN` and `WEBHOOK_DELIVERIES_PURGED`.

## Where the code is

| What | Where |
|---|---|
| Tables | `Webhook`, `WebhookDelivery` and `WebhookDeliveryAttempt` in `prisma/schema/pm-webhooks.prisma` |
| Making, changing, testing, sending again | `src/app-layer/usecases/pm/webhook.ts` |
| Queueing, attempts, holds, the upkeep and the purge | `src/app-layer/usecases/pm/webhook-delivery.ts` |
| Names, payload, signature, retry times and limits | `src/lib/pm/webhooks/` |
| The one request | `src/lib/pm/webhooks/send.ts`, through the Platform's `safeFetch` (`src/app-layer/automation/webhook-safety.ts`) |
| Routes | `/api/t/<slug>/pm/webhooks` and `/api/t/<slug>/pm/webhook-deliveries`, each behind `pm_integrations.manage` |
| Jobs | `pm-webhook-delivery` (one attempt), `pm-webhook-upkeep` (every quarter of an hour: lapsed attempts, lost jobs, due holds), `pm-webhook-purge` (nightly) |
| Pages | `src/components/pm/webhooks/` |
| Tests | `tests/integration/pm-webhooks.test.ts`, `tests/integration/pm-webhook-feed.test.ts`, `tests/rendered/pm-webhooks.test.tsx` |

An event reaches a webhook from the automation outbox: `handleAutomationEvent` queues the deliveries before it runs any rule, so a rule that cannot run costs a webhook nothing. An event handled twice is still one delivery a webhook.

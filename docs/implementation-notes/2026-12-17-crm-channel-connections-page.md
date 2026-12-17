# 2026-12-17 — CRM mailbox and calendar connections page (P08.1b)

## Design

The screen for P08.1a's connections, a page of CRM's section of the admin
console (U24): `admin/crm/channels`. Nothing new on the server.

```
page.tsx (server)            gateAdminPage: admin.view + crm.team_manage
  └─ listCrmChannelConnections(ctx, { includeRevoked: true })
       └─ ChannelConnectionsClient   one list: kind · address, access, state, sync
            ├─ AddChannelModal       kind, name, address → POST admin/crm/channels
            └─ ChannelSheet          GET admin/crm/channels/<id>
                 ├─ switches         PATCH { expectedVersion, content | reply | write }
                 ├─ people           PATCH { expectedVersion, assigneeUserIds }
                 ├─ pause / resume   PATCH { expectedVersion, syncPaused }
                 ├─ check            POST …/check (no body, no version)
                 ├─ rename           PATCH { expectedVersion, connectionLabel }
                 └─ revoke           RevokeChannelDialog → POST …/revoke
```

The sheet reads the connection's detail, which carries `can` (edit, check,
revoke) and `optIns` (the switches the kind offers). It offers exactly those:
a revoked connection offers nothing but its history, a calendar offers only
event writing, and replies are offered only while message bodies are on
(turning replies off is always offered).

## Files

| File | Role |
| --- | --- |
| `admin/crm/channels/page.tsx` | Gate, the one server read, breadcrumbs and heading |
| `admin/crm/channels/ChannelConnectionsClient.tsx` | The list, the add trigger, the sheet's mount |
| `admin/crm/channels/AddChannelModal.tsx` | Connect a mailbox or a calendar |
| `admin/crm/channels/ChannelSheet.tsx` | One connection: state, sync, check, access, people, actions |
| `admin/crm/channels/RevokeChannelDialog.tsx` | The danger confirmation for a revocation |
| `admin/crm/channels/channel-settings-ui.ts` | Wire types, limits mirrored from the server, pure helpers |
| `tests/unit/crm/channel-screens.test.ts` | Limits and value lists held equal to the server's; helpers |
| `tests/rendered/crm-channel-connections.test.tsx` | The page's flows against a stubbed API |

## Decisions

- **The server decides what is offered.** The sheet never computes whether a
  switch may move from the role or the kind alone; it reads `can` and
  `optIns`, so a later rule on the server needs no page change.
- **A stale refusal is read again, never retried.** A `CRM_STALE_VERSION`
  reloads the connection and tells the person to make the change again: a
  silent retry would apply a change to a connection the person has not seen.
- **People picked but not saved belong to a version.** The unsaved picks are
  kept with the version they were made on, so a connection that moved
  meanwhile shows its own people again rather than a stale pick.
- **The provider's answers are said.** A switch turned off that the provider
  could not narrow (`providerNarrowed: false`) and a revocation it could not
  confirm (`providerRevoked: false`) each show a warning, because the grant
  may still be live there.
- **One primary**: the add dialog's "Connect". Every sheet action is one
  reversible change or opens a dialog, so it is secondary.

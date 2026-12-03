---
route: /t/[tenantSlug]/audits/auditors
---

# {{ui:audits.auditorsMoved.title}}

The auditor list under **{{ui:nav.audits}}** has been retired. It recorded the names of external auditors and the packs each was meant to see, and gave them nothing.

External auditors are now invited from **{{ui:admin.nav.externalAuditors}}** in the admin console. An invitation there gives the auditor their own sign-in and sets what they can see and until when. See [External auditors](../admin/external-auditors.md).

## What you see at the old address

- If you can open **{{ui:admin.nav.externalAuditors}}**, you are taken there, and the page says the list moved: {{ui:admin.externalAuditors.movedNotice}}
- Anyone else reads **{{ui:audits.auditorsMoved.title}}**: {{ui:audits.auditorsMoved.body}} **{{ui:audits.auditorsMoved.back}}** returns to the audits page.

## What did not change

- Share links still work as before. You make them on a pack's page and send them yourself; see [Share an audit pack](../../how-to/audits/share-an-audit-pack.md).
- The audit log still names the auditors that the old list recorded.

## Related

- [External auditors](../admin/external-auditors.md).
- [An audit pack](audit-pack-detail.md), where share links are made.
- [A shared audit pack](shared-audit-pack.md), what the auditor sees.

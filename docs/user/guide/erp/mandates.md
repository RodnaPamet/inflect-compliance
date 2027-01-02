---
route: /t/[tenantSlug]/erp/mandates
---

# {{ui:modules.erp.mandates.title}}

Who is recorded to file with the National Revenue Agency for your company, what they sign with and until when.

## Where to find it

In {{ui:modules.names.ERP}}, choose **{{ui:modules.erp.nav.mandates}}** in the side menu.

## What you see

One line for each mandate. Services that nobody may file now stand above the list.

| Status | What it means |
| --- | --- |
| {{ui:modules.erp.mandates.standing.ACTIVE}} | The person may file |
| {{ui:modules.erp.mandates.standing.EXPIRING}} | Still in force. Renew it in time |
| {{ui:modules.erp.mandates.standing.REQUESTED}} | Somebody else has to approve it |
| {{ui:modules.erp.mandates.standing.NOT_YET_VALID}} | Its first day has not come |
| {{ui:modules.erp.mandates.standing.EXPIRED}} | Its last day has passed. Filing is refused |
| {{ui:modules.erp.mandates.standing.REVOKED}} | Somebody ended it |

## Record a mandate

1. Authorise the person in the agency's own portal. The right is given there, not here.
2. Choose **{{ui:modules.erp.mandates.request}}** and fill in the services, what they sign with and the last day.
3. Another person approves it.

VAT, VIES, the annual corporate tax return and SAF-T take an electronic signature. The agency's personal code is not enough for them.

Never type a password, a PIN, a code or a key here.

---
route: /t/[tenantSlug]/crm/search
---

# {{ui:modules.crm.search.title}}, and CRM in the main search

You can find a customer, a contact, a lead or a deal in two places: in the main search, from any page, and on CRM's own search page.

## Where to find it

- **The main search.** Press **Ctrl+K** (on a Mac, **⌘K**), or tap the magnifying glass at the top of the screen on a phone. Type at least two characters.
- **CRM's own page.** Open the **{{ui:modules.names.CRM}}** module and click **{{ui:modules.crm.nav.search}}**.

## Who can use it

Anybody who may read CRM. If you may not read it, the main search shows nothing from CRM.

You find only what you may see:

- a private customer or contact, and the deals of a private customer: only its owner
- a lead: its owner, or a sales manager

## What you can type

| Type | What it finds |
| --- | --- |
| A name, or part of one | Customers, contacts and leads with that name, and deals with it in their title. Capital letters make no difference |
| A whole email address or telephone number | The contact or lead it belongs to. Part of one finds nothing |
| A whole company number | The customer or lead it belongs to |

A customer's name does not list the customer's deals. Open the customer to see them.

## What you see

**In the main search**, CRM's results stand in groups after the others: **{{ui:commandPalette.moduleKinds.CRM.account}}**, **{{ui:commandPalette.moduleKinds.CRM.person}}**, **{{ui:commandPalette.moduleKinds.CRM.lead}}** and **{{ui:commandPalette.moduleKinds.CRM.deal}}**, at most five in each. If more match, the last row, **{{ui:commandPalette.moreIn.CRM}}**, opens CRM's page with the same words. The buttons under the search box filter the other results. While one of them is on, CRM is not searched.

**On CRM's page**, customers are called **{{ui:modules.crm.search.group.accounts}}** and contacts **{{ui:modules.crm.search.group.people}}**, at most 25 in each group. Each result says what matched.

Neither place shows the email address or telephone number that matched.

## Empty and error states

| What you see | What it means | What to do |
| --- | --- | --- |
| {{ui:commandPalette.noResults}} or {{ui:modules.crm.search.emptyTitle}} | Nothing you may see matches | Type less of the name, or the whole address or number |
| {{ui:commandPalette.searchFailed}} | One of the searches did not answer | Try again in a moment |
| {{ui:modules.crm.search.truncated}} | The group holds more than is shown | Type more of the name |

## Related

- [{{ui:modules.crm.finance.title}}](finance.md)

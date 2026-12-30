# Public links

A project's dates and milestones (its roadmap), or one page, shown to anyone who has an address, with no account, until a day somebody chose (part 8.4e). <!-- docs-accuracy-allow: Roadmap is a page of the module --> What an operator opens is in [docs/deployment.md](../deployment.md), "Public links". The public forms, which take something in, are in [intake.md](intake.md).

## What has to be open

Four things, each asked at every opening of an address and before a link is made:

1. **The product** has them: `PUBLIC_LINKS_OFFERED` in `src/lib/pm/public-links/config.ts`. `false` ends the matter: nothing opens, nothing can be made, and there is no settings page.
2. **The deployment**: `PM_PUBLIC_LINKS`, closed in production unless it is `1`.
3. **The workspace** holds the module in full, and an Owner of the module turned the switch on in Settings → Public links (`TenantPublicLinkSettings.linksOn`; no row is off).
4. **The project** is neither private, archived nor deleted. A page belongs to such a project or to the workspace, and is a text page. A canvas has no link.

## The model

`prisma/schema/pm-public-links.prisma`. A `PublicLink` shows one project or one page (a CHECK), and there is one for each at most. It holds the SHA-256 of the address's token, the last day, who made it, and the day it was last opened.

- **The address is shown once**, in the answer to making the link. The token is 32 random bytes. It is in no row, list, export, log or audit entry.
- **It always ends**: 30 days from today unless the person chooses another day, at most 365. The last day is in the time zone of the workspace's calendar, and the link still opens on it.
- **Ending a link deletes its row.** One that ended, one that was replaced and one that never was are therefore the same question with the same answer.
- A workspace has at most 200.

## Who may

`pm_projects.manage_members` makes and ends one, with the key that reads what it shows: Owner and Admin of the module. `pm_admin.view` reads the list, and `pm_admin.public_links`, which only the Owner holds, turns the switch. Making one, ending one and the switch are a signed-in person's acts, never an API key's, an agent's or a job's. Everybody who reads the project or the page is told that it is public and until when.

## What ends one

`endPublicLinks` (`src/app-layer/usecases/pm/public-link-end.ts`) is the one function, called in the transaction of whatever causes it:

- by hand, or by a new link in its place;
- its project is archived, deleted or made private, or the import that made it is undone;
- its page is deleted, alone or under another, or moved into a private project;
- the workspace turns public links off, or no longer holds the module;
- whoever made it stops being an active member of the workspace, however that happens
  (`usecases/leaver-access.ts`).

Undoing any of these brings no link back. `act` in `usecases/pm/project-access.ts` makes a project private and calls `endPublicLinks(db, ctx, { projectId })` after writing the project's row: the row's lock is what a link being made at the same moment waits for. Its preview says first how many links would end (`ends.workspace.publicLinks`).

## The routes

| Route | What it does |
|---|---|
| `GET`, `PUT /pm/public-links` | The switch, and every link that opens today |
| `POST`, `DELETE /pm/projects/:projectId/public-link` | Make the project's link, end it |
| `POST`, `DELETE /pm/pages/:pageId/public-link` | The same for a page |
| `/pm-share/<token>` | The page anyone opens |
| `GET /api/pm-share/<token>/pictures/<ref>` | One picture of its text |

## The anonymous side

`src/app-layer/usecases/pm/public-link-read.ts` is the only file that answers it, and the only one that uses the bypass reason `pm-public-link-resolve`: one read, by the hash, before a workspace is known. Everything after runs in that workspace's context. `tests/guards/pm-public-link-boundary.test.ts` holds the public files to it: no session, no cookie, no database, no script.

- **One 404** for everything that is not open, with the same words.
- **What leaves is named**, field by field, in `src/app-layer/domain/pm/public-view.ts`. The finished answer is parsed with a strict schema, so one that holds anything more is refused.
- **A project's link** says the project's name, its planned first and last day, its due date and its milestones: a name, a date, and planned, started or done. No work item, count, person or word such as "late".
- **A page** says its title and its text. A person, a work item, another page and an address of this product are said by what they are ("a work item"), never by a name. A block this file does not know is left out.
- **Pictures** are those that stand in the text at that moment, found clean, by their preview copies, streamed by the application. Their word in the address is made from the link and the file, and means nothing without the link.
- It is shown in the workspace's language, carries `noindex`, `no-referrer` and `no-store` on every answer, and is counted for the reader's IP address alone: 120 a minute for the page and as many for pictures ([docs/rate-limiting.md](../rate-limiting.md)).

`tests/integration/pm-public-link-canary.test.ts` opens a link into a workspace whose every record says a marker word, and looks for each word and id that must not be there. A field that joins the answer is added to the schema, to that test and to the sentence the dialog says before a link is made.

## The audit log

`PUBLIC_LINK_MADE` (what it shows by id, the last day), `PUBLIC_LINKS_ENDED` (which, and why) and `PUBLIC_LINK_SETTINGS_CHANGED`. Openings are not in it: the row keeps the last day on which somebody opened the link, and nothing about who.

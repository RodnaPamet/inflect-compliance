---
route: /t/[tenantSlug]/admin/notes-vault
---

# {{ui:admin.notesVault.title}}

The {{ui:admin.notesVault.title}} page keeps your team's Markdown notes in Inflect, so that document search can find them. The notes can come from Obsidian or from any program that writes Markdown files. AI agents and the assistant use the same search.

## Where to find it

Click **{{ui:nav.admin}}** at the bottom of the sidebar, then **{{ui:admin.nav.notesVault}}**.

## Who can use it

| Action | Roles |
| --- | --- |
| Open the page, import notes, cancel an import, delete the vault | Owner, Admin |
| Find the notes with document search | Owner, Admin, Editor, and AI agents that work for them |

Readers and Auditors do not find notes. Every other role sees **{{ui:admin.forbidden.title}}** on this page.

## What it is for

Policies say what should happen. Notes often say how the work is really done: the runbook, the meeting where something was decided, the list of who to call. With the notes in the vault, an agent that drafts a control or answers a question can read them too.

A workspace has one vault. It is a copy: Inflect never changes your files, and a change you make in them reaches the vault only with the next import.

## Read this before the first import

Inflect checks every note, but these things it cannot do for you:

- **A plain password is not recognised.** Notes with something that looks like a key or a token are refused. "The Wi-Fi password is bluebird" is not. Take such notes out first.
- **A false or outdated note is not recognised.** Passages that read like an order to an AI are left out. A calm sentence that is simply wrong is kept, and a search can find it. Whoever writes to these notes can influence what an agent reads. A few ordinary sentences are left out too, because they are worded like an order ("Use the ticket tool to report an incident"). Import the notes again after an update of the product: a passage that no longer counts as an order is then kept.
- **People in the notes are not marked.** Inflect cannot tell you later which notes are about a person. If somebody asks for their data to be deleted, look through the notes yourself, take the person out, and import again.
- **Found passages go to the AI provider**, as passages of policies do, unless the workspace keeps AI local.

## What you see

**{{ui:admin.notesVault.held.title}}.** How many notes there are and their size, how many of them search can find, when the last import finished and who started it, the folders the notes came from, and how many notes were refused and passages left out.

**{{ui:admin.notesVault.choose.title}}.** Where an import begins.

**{{ui:admin.notesVault.open.title}}.** Shown when an import was started and never finished, for example because the page was closed.

## What you can do

### Import notes

1. Make a ZIP file of your vault or of some of its folders. Click **{{ui:common.filePicker.choose}}** and pick it. The file is opened in your browser. It is not sent to Inflect.
2. Tick the folders whose notes may be sent. Nothing is ticked at the start. A folder takes its subfolders with it, and you can untick those. Hidden folders and files that are not Markdown are left out.
3. Click **{{ui:admin.notesVault.folders.next}}**. The next step shows how many notes go to Inflect and from where, which subfolders are held back, and which notes cannot be sent and why.
4. Read **{{ui:admin.notesVault.limits.title}}**, tick **{{ui:admin.notesVault.limits.agree}}**, and click **{{ui:admin.notesVault.review.start}}**.
5. Keep the page open until it says **{{ui:admin.notesVault.result.title}}**.

The result lists the notes that were refused, with the reason, and the notes that were kept without some of their text. The list is only on that page, so copy it if you need it. Search then reads the notes, which can take a few minutes.

The limits: a ZIP file up to 200 MB, a note up to 100 KB, 1,000 notes and 5 MB of text in a vault.

### Bring the vault up to date

Import again, with the same folders. Notes are matched by folder and name:

- A changed note gets its new text.
- A new note is added.
- **A note that is not in the new import is removed.** An import always replaces the whole vault, so tick every folder you want to keep.

When more than half of the notes would be removed, the page asks you to type their number first. If that number surprises you, it is probably the wrong file or a folder was left out: cancel the import.

If the ZIP file wraps everything in one outer folder, the page asks whether to leave that folder out. Choose the same as last time, or every note counts as a new one.

### Cancel an import

Click **{{ui:admin.notesVault.cancel.button}}**. The new notes it brought are deleted. Notes the vault already had stay, and may have their new text.

### Delete the vault

Click **{{ui:admin.notesVault.delete.button}}** and type the word the page asks for, which is the short name of your workspace. All notes go, and search no longer finds them. Your files are not touched. This cannot be undone.

Imports, cancelled imports and a deleted vault are recorded in the workspace's [audit log](audit-log.md), with numbers and never with the names of folders or notes.

## Empty and error states

| What you see | What it means | What to do |
| --- | --- | --- |
| **{{ui:admin.forbidden.title}}** | Your role cannot use the admin pages | Ask an Owner or Admin |
| **{{ui:admin.notesVault.closed.title}}** | Document search is not set up here, or was not tested as it works now | Ask whoever runs your Inflect installation. Notes already in the vault can still be deleted |
| **{{ui:admin.notesVault.stopped.checkUnavailable}}** | The check of the notes is briefly down | Click **{{ui:admin.notesVault.stopped.goOn}}** in a few minutes |
| **{{ui:admin.notesVault.zip.damaged}}** | The ZIP file is not complete, or was made in an unusual way | Make it again with your computer's own ZIP tool |
| **{{ui:admin.notesVault.zip.encrypted}}** | The browser cannot open it | Make a ZIP file without a password |
| **{{ui:admin.notesVault.reason.secret}}** beside a note | The whole note was refused | Take the key out of the note and import again |
| **{{ui:admin.notesVault.reason.notUtf8}}** beside a note | The file uses an old text format | Save it as UTF-8 and import again |

## Related

- [{{ui:agents.memory.title}}](../manage/agent-memory.md): what an agent remembers from its own runs. That is something else: notes are yours, memories are the agent's.
- [Privacy](privacy.md), for a request to delete somebody's data.

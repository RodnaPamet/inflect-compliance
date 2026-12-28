---
route: /t/[tenantSlug]/audits/inventory/counts/[countId]/enter
---

# Count in the store

This page is for a phone in the client's store. It has a card for each line of the count with one large field for the number. It also takes the numbers of a signed paper sheet.

## Where to find it

Open [a test count](test-count.md) and click **{{ui:auditInventoryCount.enter.action}}**, or **{{ui:auditInventoryCount.enter.paper}}** for a paper sheet.

## Who can use it

People who do audit fieldwork on this client, while the audit is planned or in progress. Several people can count at the same time, each on their own phone.

## What you see

The day you count for, a search field, and the cards by place and then by code. The page never shows what the client's list says, or what somebody else counted. If a colleague counted a line, it says who and when.

**{{ui:auditInventoryCount.waiting.send}}** appears while numbers wait on the phone. See below.

## What you can do

- **Write a number and click {{ui:auditInventoryCount.enter.save}}.** You can write a sum, for example `3*12+4`. The signs `*` and `+` are under the field. An empty field is not a zero: write 0 when there is nothing.
- **{{ui:auditInventoryCount.enter.more}}.** Say how much of it is not the client's or is damaged, what moved that day, where exactly it stood, or that it could not be counted and why.
- **Search.** Type a part of the code or the name. A barcode reader can type into the field too: press Enter and the number is next.
- **{{ui:auditInventoryCount.found.add}}.** For goods that are on no card. This needs a connection.
- **{{ui:auditInventoryCount.enter.correct}}.** Write the right number and say why. The first one stays readable.
- **{{ui:auditInventoryCount.enter.anotherPart}}.** When the same item stands in a second place in the store. The parts are added.
- **{{ui:auditInventoryCount.enter.askAgain}}.** Begins a new count of that line. The earlier numbers stay, and the new ones count.

## Without a connection

Go on counting. Each number is kept on the phone and goes by itself when the connection comes back, once and only once, also if the page or the phone was closed meanwhile. The top of the page says how many wait.

The phone keeps the numbers only: no names, codes, places or client figures. A note or a place on the shelf that you typed with a number is not kept if the page closes, and the page asks you for it again.

If a number is not accepted, its card comes first and says why. When you sign out with numbers waiting, you are asked first, because nobody else on that phone can send them for you.

If the browser keeps nothing, for example in a private window, the page says so. Keep it open until the numbers are saved.

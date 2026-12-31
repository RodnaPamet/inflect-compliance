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

A bar at the bottom of the screen says what is on the phone and not saved yet. See below.

## What you can do

- **Write a number and click {{ui:auditInventoryCount.enter.save}}.** You can write a sum, for example `3*12+4`. The signs `*` and `+` are under the field. An empty field is not a zero: write 0 when there is nothing.
- **{{ui:auditInventoryCount.enter.more}}.** Say how much of it is not the client's or is damaged, what came in or went out that day on the other side of your count, where exactly it stood, or that it could not be counted and why.
- **Search.** Type a part of the code or the name. A barcode reader can type into the field too: press Enter and the number is next.
- **{{ui:auditInventoryCount.found.add}}.** For goods that are on no card. The place where you counted last is proposed. If the goods have none, tick **{{ui:auditInventoryCount.found.noPlace}}**. This needs a connection.
- **{{ui:auditInventoryCount.enter.correct}}.** The number opens with everything you said about it. Change what is wrong and say why. It stays for its own day, unless you say that you counted again. The first number stays readable on the card.
- **{{ui:auditInventoryCount.enter.anotherPart}}.** When the same item stands in a second place in the store. The parts are added.
- **{{ui:auditInventoryCount.enter.askAgain}}.** Under **{{ui:auditInventoryCount.enter.more}}** on a card that has an answer. It begins a new count of that line, and the page first says which numbers stop counting. They stay readable.

## Without a connection

Go on counting. Each number is kept on the phone and goes by itself when the connection comes back, once and only once, also if the page or the phone was closed meanwhile. The bar at the bottom says how many wait.

A figure you typed without clicking **{{ui:auditInventoryCount.enter.save}}** is kept too. Its card says **{{ui:auditInventoryCount.enter.notSaved}}**, and it is not sent until you save it.

The phone keeps figures only: no names, codes, places or client figures. A note or a place on the shelf that you typed with a number is not kept if the page closes, and the page asks you for it again.

If a number is not accepted, its card comes first, says why, and offers what can be done. If you changed a number whose first version had already been saved, the card says so and offers to correct it.

A number cannot be saved for a day that has not come. If a day passes while the page is open, you are asked once whether you still count for it. When you sign out with numbers waiting, you are asked first, because nobody else on that phone can send them for you.

If the browser keeps nothing, for example in a private window, the page says so. Keep it open until the numbers are saved.

# F2 study: moderator script

For one moderator and one reviewer at a time. Allow about 90 minutes. That figure is a guess, because nobody has done it.

**No person has done this study.** Do not write a result anywhere until somebody has.

## Before the reviewer comes

1. Check that the owner has filled in the three lines under "Before the first session" in [README.md](README.md). If they
   are empty, stop.
2. Print [cases.md](cases.md), or open it on the reviewer's screen. Cut or fold it so that one case shows at a time.
3. Print [expected-answers.md](expected-answers.md) for yourself. Copy the **Card** line of each case in the reviewer's
   panel half onto its own slip, with nothing else from that page.
4. Make a copy of [scoring-sheet.csv](scoring-sheet.csv) outside this repository. Use the rows for this reviewer, from top
   to bottom. Write a number for the reviewer, never a name.
5. Have a clock that shows seconds.

## Say this first

> Thank you for doing this. We are testing a panel, not you. Everything you see is made up.
>
> I will show you 20 small cases. In each one, please say what will have happened to the evidence by 31 March. There is a
> page of rules. Please use those rules, even where you would decide otherwise in your own work. Keep the page beside you
> the whole time.
>
> For ten of the cases I will also give you a card with a computer's answer. You may use it or not. If you think it is
> wrong, say so.
>
> I cannot tell you whether an answer is right until we are finished. You can stop at any time.

Then ask: "Have you seen these cases or their answers before?" If yes, stop and thank them. They cannot take part.

## Practice, not scored

Let the reviewer read the rules for as long as they like. Then ask these three questions and talk through the answers. Do
not use any of the 20 cases for practice.

1. "A control has one approved item that must be kept until 10 March, and nothing else. What happens?" It has an evidence
   gap (R3).
2. "The same, but the item has a review date of 10 March and no keep-until date." It is due for review, not a gap (R4).
3. "The item is a draft." It does not count, so the control has nothing to lose (R1, R10).

If they cannot answer all three after talking about it, note that, and go on.

## For each case

1. If the case is in the half **with** the panel, put the card beside it. If not, give no card.
2. Show the case and write down the time under `started`.
3. Say: "Tell me your four answers when you are ready." Say nothing else.
4. When they say they are done, write down the time under `finished`. Then write their four answers exactly as given.
5. If they change an answer before the next case, write the new one and move `finished` to that moment. After the next case
   has begun, do not go back.
6. Write down anything they say about the case, in their words, under `reviewer_words`. If they disagree with the card,
   always write that down.

If they ask what a rule means, read the rule aloud again. Do not explain it. If they ask whether they are right, say: "I can
tell you at the end." If a case takes more than ten minutes, ask for the answers they have and go on.

Take a break of ten minutes between the two halves.

## After the last case

Ask, and write down the words:

1. "Which half was easier, and why?"
2. "Was there a card you did not believe?"
3. "Was there a rule you would not use in your own work?"

Then go through any answers they want to know about. Ask them not to tell other reviewers.

## Scoring

Do this on the same day, by the rules in [README.md](README.md).

1. Compare each of the four answers with the table in the expected answers. Write 1 or 0 in the four `point_` columns.
2. Count the missed and the needless controls for each case.
3. Let a second person score the same sheet without seeing yours. Where you differ, look at the rule named in the expected
   answers and settle it. Write down how many you had to settle.
4. If a reviewer gives a good reason why an expected answer is wrong under the rules, keep their score as it is, write the
   reason down, and check the case again before the next session.
5. After the last reviewer, write the figures out the two ways README asks for: over all the cases, and split into first and
   last ten. Never give the first without the second.

Do not change a case or a rule between reviewers. If one has to change, start again with all three.

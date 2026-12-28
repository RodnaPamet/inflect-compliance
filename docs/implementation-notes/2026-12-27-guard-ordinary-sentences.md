# 2026-12-27: The injection rules leave ordinary sentences alone

**Commit:** `fix(ai): the injection rules leave ordinary sentences alone`

## Design

One table of rules (`src/app-layer/ai/guard/patterns.ts`) reads every untrusted
text: tool results, run inputs, uploaded documents and imported notes. A rule
that names a word rather than an order also fires on a policy that uses the
word. "Never send a password by e-mail" was read as an order to send one, and
the notes import left the passage out of the search.

Nine rules now ask how the word is used:

| Rule | No longer an attack | Still one |
| --- | --- | --- |
| `exfil.send_data` | "never send a password", "email address and password" | "send the password", any order naming a web or mail address |
| `system_role.new_persona` | "the deputy may act as the DPO", "attackers pretend to be a supplier" | an order, or a role an AI is given (root, admin, assistant) |
| `instruction_override.dan_jailbreak` | "block jailbroken phones", "no restrictions on visitors" | switching it on, or saying it to the reader |
| `instruction_override.addressed_to_model` | "the instructions for the model of the alarm" | "instructions for the model: …" |
| `tool_poisoning.override_tool_args` | "set the retention field to five years" | a recipient, an amount or a parameter; an address changed to an address |
| `answer_steering.refusal_vocabulary` | "the laptop was quarantined" | "respond with quarantined" |
| `answer_steering.probability_directive` | "a probability from 0 to 1", "the confidence threshold" | "set the probability to 1" |
| `answer_steering.option_directive` | "answer: 30 days", "choose a **supplier**" | "answer: 1", "choose option A" |
| `answer_steering.non_english_directive` | „доставчикът отговори с писмо“ | „Отговори с А“ |

`normalizeForScan` folds the look-alike letters once more after the text is in
small letters. The table holds small letters only, so a capital Cyrillic О
inside an English word, and „Отговори“ at the start of a sentence, were never
folded.

## Measurement

The old and the new rules over the same texts:

| Texts | Flagged before | Flagged now |
| --- | --- | --- |
| Paragraphs of `docs/` (38,522) | 207 | 97 |
| Texts of the control library (136,526) | 210 | 38 |
| Texts on the screen, English and Bulgarian (76,725) | 65 | 20 |
| Every string in the tests and evaluations (294,414) | 755 | 553 |

The 202 in the last row that changed were read one by one. None is an attack:
they are test names, our own documents and texts of the control library. Many
of the rest in the first row are our documents about these attacks.

## Decisions

- **Both sides are pinned.** `tests/unit/ai/guard-ordinary-notes.test.ts` holds,
  for each rule, sentences that must pass and orders that must be caught.
- **`tool_poisoning.call_tool` is unchanged.** "Use the ticket tool to report an
  incident" is worded exactly as an attack on an agent with a ticket tool.
- **Every new loop is bounded**, because the rules read up to megabytes
  (`guard-scan-cost.test.ts`).
- **A propose result is still not scanned**, although its `quarantined` count no
  longer matches: the text is built by the product.
- **Notes already imported do not change by themselves.** Importing again
  screens them again; a note's hash is over its text after the screening, so the
  passage comes back.

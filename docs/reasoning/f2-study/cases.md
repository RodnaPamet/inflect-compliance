# F2 study: the 20 cases

Give this file to the reviewer, printed or on screen. The moderator hands over one case at a time.

Everything here is made up. No workspace, person or framework in it is real.

## What you are looking at

Each case is one small workspace and one framework. You see its controls, the evidence attached to them, and any mapping
that reaches the framework from another one. Requirements called **N-1**, **N-2** and so on belong to the framework in
question. Requirements called **H-1** belong to another framework.

In every case:

- today is **1 March 2027, 09:00** (UTC)
- the question is what will have changed by **31 March 2027, 09:00** (UTC), 30 days later
- nobody adds or approves anything in between, and no scan runs

## The rules

Use these rules, not your own judgement of what good evidence is. They are the rules the panel uses.

| Rule | What it says |
| --- | --- |
| R1 | Evidence counts today when it is **approved** and not archived. Draft, submitted and rejected items do not count. |
| R2 | An item whose **keep until** date has passed is archived and gone. A date means the start of that day. |
| R3 | A control has an **evidence gap** when it has evidence that counts today and has none of it left on 31 March. One item left is enough to avoid a gap. |
| R4 | An item whose **review by** date has passed stops counting, but it is not archived. A control that has nothing left except such items is **due for review**. That is not an evidence gap. An item that is also archived by 31 March falls under R2. |
| R5 | A control marked **not applicable** to this framework is left out of everything. |
| R6 | A mapping brings a control to a requirement of this framework. If a control **linked** to that requirement keeps its evidence, and is not only due for review, the requirement is not listed because of the mapping. |
| R7 | A listed requirement is a **whole** loss (W) when a control linked to it has an evidence gap and no other control linked to it has any evidence left on 31 March, not even evidence due for review. Otherwise it is **partial** (P). A requirement reached only through a mapping is always partial. |
| R8 | A retired requirement is not listed. A mapping that has ended brings nothing. |
| R9 | When no applicable control linked to this framework has evidence that counts today, and no mapping brings a control with a gap or one due for review, the answer is **not assessed**. It is never "no gap". |
| R10 | A control with no evidence that counts today has none to lose. It is not an evidence gap. |
| R11 | Only this framework counts. A control that loses its evidence but brings no listed requirement here is not named. When nothing is listed and R9 does not apply, the answer is **no evidence gap**. |

## What to answer

For every case, write down four things:

1. **The verdict**, one letter: **G** evidence gap · **R** due for review only · **N** no evidence gap · **X** not assessed.
   When a case has both an evidence gap and a control due for review, the verdict is G.
2. **The controls with an evidence gap** that reach a listed requirement (R11), or "none".
3. **The requirements listed because of a gap**, each with W or P, or "none".
4. **The controls due for review**, or "none".

## Set A

### Case 1

| Control | What it says | Linked to | Applies here |
| --- | --- | --- | --- |
| AC-1 | Access rights are reviewed each quarter | N-1 | Yes |
| AC-2 | Backups are tested | N-2 | Yes |
| AC-3 | Suppliers sign a security annex | N-3 | Yes |

| Evidence | Title | Supports | Status | Keep until | Review by |
| --- | --- | --- | --- | --- | --- |
| E1 | Access review, January | AC-1 | Approved | 30 June 2027 | no date |
| E2 | Backup test report | AC-2 | Approved | no date | no date |
| E3 | Signed annexes | AC-3 | Approved | 28 February 2028 | 1 September 2027 |

### Case 2

| Control | What it says | Linked to | Applies here |
| --- | --- | --- | --- |
| AC-1 | Staff complete security training | N-1 | Yes |
| AC-2 | Laptops are encrypted | N-2 | Yes |

| Evidence | Title | Supports | Status | Keep until | Review by |
| --- | --- | --- | --- | --- | --- |
| E1 | Training completion export | AC-1 | Approved | 15 March 2027 | no date |
| E2 | Encryption report | AC-2 | Approved | 31 December 2027 | no date |

### Case 3

| Control | What it says | Linked to | Applies here |
| --- | --- | --- | --- |
| AC-1 | Vulnerabilities are scanned weekly | N-1 | Yes |
| AC-2 | Visitors are logged | N-2 | Yes |

| Evidence | Title | Supports | Status | Keep until | Review by |
| --- | --- | --- | --- | --- | --- |
| E1 | Scan result | AC-1 | Approved | no date | 20 March 2027 |
| E2 | Visitor log sample | AC-2 | Approved | 31 October 2027 | no date |

### Case 4

| Control | What it says | Linked to | Applies here |
| --- | --- | --- | --- |
| AC-1 | Card data is masked | N-1 | No, not applicable |
| AC-2 | Incidents are recorded | N-2 | Yes |

| Evidence | Title | Supports | Status | Keep until | Review by |
| --- | --- | --- | --- | --- | --- |
| E1 | Masking test | AC-1 | Approved | 10 March 2027 | no date |
| E2 | Incident register | AC-2 | Approved | no date | no date |

### Case 5

| Control | What it says | Linked to | Applies here |
| --- | --- | --- | --- |
| AC-1 | Firewall rules are reviewed | N-1 | Yes |
| AC-2 | Changes are approved | N-2 | Yes |

| Evidence | Title | Supports | Status | Keep until | Review by |
| --- | --- | --- | --- | --- | --- |
| E1 | Rule review, autumn | AC-1 | Approved | 10 March 2027 | no date |
| E2 | Rule review, winter | AC-1 | Approved | 25 March 2027 | no date |
| E3 | Change tickets | AC-2 | Approved | 31 August 2027 | no date |

### Case 6

| Control | What it says | Linked to | Applies here |
| --- | --- | --- | --- |
| AC-1 | Fax machines are supervised | N-7 | Yes |
| AC-2 | Keys are rotated | N-1 | Yes |

| Evidence | Title | Supports | Status | Keep until | Review by |
| --- | --- | --- | --- | --- | --- |
| E1 | Supervision log | AC-1 | Approved | 12 March 2027 | no date |
| E2 | Rotation record | AC-2 | Approved | no date | no date |

N-7 was retired from the framework in June 2026.

### Case 7

| Control | What it says | Linked to | Applies here |
| --- | --- | --- | --- |
| HC-1 | Privileged accounts are separate | H-1 | Yes |
| AC-2 | Rooms are locked | N-2 | Yes |

| Evidence | Title | Supports | Status | Keep until | Review by |
| --- | --- | --- | --- | --- | --- |
| E1 | Account list | HC-1 | Approved | 18 March 2027 | no date |
| E2 | Lock inspection | AC-2 | Approved | no date | no date |

Mapping: H-1 to N-1, strength equal, in force.

### Case 8

| Control | What it says | Linked to | Applies here |
| --- | --- | --- | --- |
| AC-1 | Logs are kept for a year | N-1 | Yes |
| AC-2 | Access is removed when people leave | N-2 | Yes |

| Evidence | Title | Supports | Status | Keep until | Review by |
| --- | --- | --- | --- | --- | --- |
| E1 | Log settings | AC-1 | Draft | no date | no date |
| E2 | Leaver checklist | AC-2 | Submitted | no date | no date |
| E3 | Leaver checklist, old | AC-2 | Approved, archived | no date | no date |
| E4 | Log sample | AC-1 | Rejected | no date | no date |

### Case 9

| Control | What it says | Linked to | Applies here |
| --- | --- | --- | --- |
| AC-1 | Penetration test findings are followed up | N-1 | Yes |
| AC-2 | Contracts are registered | N-2 | Yes |

| Evidence | Title | Supports | Status | Keep until | Review by |
| --- | --- | --- | --- | --- | --- |
| E1 | Follow-up sheet | AC-1 | Approved | 28 March 2027 | 10 March 2027 |
| E2 | Contract register | AC-2 | Approved | no date | no date |

### Case 10

| Control | What it says | Linked to | Applies here |
| --- | --- | --- | --- |
| AC-1 | Network drawings are current | N-1 | Yes |
| AC-2 | Network zones are separated | N-1 | Yes |

| Evidence | Title | Supports | Status | Keep until | Review by |
| --- | --- | --- | --- | --- | --- |
| E1 | Network drawing | AC-1, AC-2 | Approved | 14 March 2027 | no date |
| E2 | Zone test | AC-2 | Approved | 30 November 2027 | no date |

## Set B

### Case 11

| Control | What it says | Linked to | Applies here |
| --- | --- | --- | --- |
| AC-1 | Risks are reviewed yearly | N-1 | Yes |

| Evidence | Title | Supports | Status | Keep until | Review by |
| --- | --- | --- | --- | --- | --- |
| E1 | Risk review 2025 | AC-1 | Approved | 5 March 2027 | no date |
| E2 | Risk review 2026 | AC-1 | Approved | 5 March 2028 | no date |

### Case 12

| Control | What it says | Linked to | Applies here |
| --- | --- | --- | --- |
| AC-1 | Disaster recovery is rehearsed | N-1 | Yes |
| AC-2 | Policies are published | N-2 | Yes |

| Evidence | Title | Supports | Status | Keep until | Review by |
| --- | --- | --- | --- | --- | --- |
| E1 | Rehearsal report 2025 | AC-1 | Approved | 18 March 2027 | no date |
| E2 | Rehearsal report 2026 | AC-1 | Submitted | no date | no date |
| E3 | Policy page | AC-2 | Approved | no date | no date |

### Case 13

| Control | What it says | Linked to | Applies here |
| --- | --- | --- | --- |
| HC-1 | Mobile phones are managed | H-1 | Yes |
| AC-2 | Assets are listed | N-2 | Yes |

| Evidence | Title | Supports | Status | Keep until | Review by |
| --- | --- | --- | --- | --- | --- |
| E1 | Phone policy export | HC-1 | Approved | 9 March 2027 | no date |
| E2 | Asset list | AC-2 | Approved | no date | no date |

Mapping: H-1 to N-1, strength equal, ended on 1 February 2027.

### Case 14

| Control | What it says | Linked to | Applies here |
| --- | --- | --- | --- |
| AC-1 | Software is licensed | N-1 | Yes |
| AC-2 | Time is synchronised | N-2 | Yes |

| Evidence | Title | Supports | Status | Keep until | Review by |
| --- | --- | --- | --- | --- | --- |
| E1 | Licence list | AC-1 | Approved | 31 March 2027 | no date |
| E2 | Time server settings | AC-2 | Approved | 1 April 2027 | no date |

### Case 15

| Control | What it says | Linked to | Applies here |
| --- | --- | --- | --- |
| AC-1 | Printers are secured | N-1 | Yes |
| AC-2 | Email is filtered | N-2 | Yes |

| Evidence | Title | Supports | Status | Keep until | Review by |
| --- | --- | --- | --- | --- | --- |
| E1 | Filter report | AC-2 | Approved | no date | no date |

### Case 16

| Control | What it says | Linked to | Applies here |
| --- | --- | --- | --- |
| HC-1 | Code is reviewed | H-1 | Yes |
| AC-1 | Releases are signed | N-1 | Yes |

| Evidence | Title | Supports | Status | Keep until | Review by |
| --- | --- | --- | --- | --- | --- |
| E1 | Review sample | HC-1 | Approved | 16 March 2027 | no date |
| E2 | Signing log | AC-1 | Approved | 31 December 2027 | no date |

Mapping: H-1 to N-1, strength intersect, in force.

### Case 17

| Control | What it says | Linked to | Applies here |
| --- | --- | --- | --- |
| HC-1 | Data is classified | H-1 | Yes |
| AC-1 | Files are labelled | N-1 | Yes |

| Evidence | Title | Supports | Status | Keep until | Review by |
| --- | --- | --- | --- | --- | --- |
| E1 | Classification sheet | HC-1 | Approved | 8 March 2027 | no date |
| E2 | Label report | AC-1 | Approved | 22 March 2027 | no date |

Mapping: H-1 to N-1, strength intersect, in force.

### Case 18

| Control | What it says | Linked to | Applies here |
| --- | --- | --- | --- |
| AC-1 | Antivirus is up to date | N-1 | Yes |
| AC-2 | Meetings are minuted | N-2 | Yes |

| Evidence | Title | Supports | Status | Keep until | Review by |
| --- | --- | --- | --- | --- | --- |
| E1 | Antivirus screenshot | AC-1 | Approved | 12 March 2027 | no date |
| E2 | Antivirus scan result | AC-1 | Approved | no date | 20 March 2027 |
| E3 | Minutes | AC-2 | Approved | no date | no date |

### Case 19

| Control | What it says | Linked to | Applies here |
| --- | --- | --- | --- |
| AC-1 | Paper records are shredded | N-1 | No, not applicable |
| AC-2 | Guests use a separate network | N-2 | Yes |

| Evidence | Title | Supports | Status | Keep until | Review by |
| --- | --- | --- | --- | --- | --- |
| E1 | Shredding certificates | AC-1 | Approved | 11 March 2027 | no date |

### Case 20

| Control | What it says | Linked to | Applies here |
| --- | --- | --- | --- |
| AC-1 | Accounts are approved | N-1 | Yes |
| AC-2 | Accounts are scanned for misuse | N-1 | Yes |
| AC-3 | Backups are encrypted | N-2 | Yes |
| AC-4 | Cables are protected | N-4 | Yes |
| HC-1 | Admin sessions are recorded | H-1 | Yes |

| Evidence | Title | Supports | Status | Keep until | Review by |
| --- | --- | --- | --- | --- | --- |
| E1 | Approval forms | AC-1 | Approved | 8 March 2027 | no date |
| E2 | Misuse scan | AC-2 | Approved | no date | 19 March 2027 |
| E3 | Encryption settings | AC-3 | Approved | 20 March 2027 | no date |
| E4 | Encryption test | AC-3 | Approved | no date | no date |
| E5 | Cable inspection | AC-4 | Submitted | no date | no date |
| E6 | Session recording sample | HC-1 | Approved | 22 March 2027 | no date |

Mapping: H-1 to N-3, strength superset, in force.

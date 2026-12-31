# Destructive actions — the undo-toast convention

Epic 67 established a single shared pattern for delete / unlink /
remove flows in Inflect. Every new destructive action MUST use it.
This doc is the contract — if you find yourself writing a `confirm()`
dialog or a fire-and-forget DELETE for a destructive flow, you're
inventing a one-off and the review will ask you to convert it.

## Why this pattern

A blocking confirm dialog is the wrong default for routine destruction:

- It punishes accuracy (right-click → delete → confirm × n hits a wall
  every time).
- It still doesn't catch the misclick — once the user reflexively hits
  Enter the dialog "OK"s and the row is gone with no recourse.
- It's modal: the user can't see what happens around the row they're
  about to delete.

The Gmail "undo send" pattern is strictly better for routine cases:

- One click triggers the action; the row visibly disappears.
- A toast with a 5-second countdown lets the user take it back.
- Quiet for the deliberate user, loud enough for the misclicker.
- The actual destructive write is **deferred** until the countdown
  expires, so Undo is real cancellation — not a cosmetic "we'll go
  fetch it back from the trash."

## The canonical wiring

A row that came from `useTenantSWR` is taken out of what that read hands
to the screen, by the read's key, for as long as the toast is open:

```tsx
import { useToastWithUndo } from '@/components/ui/hooks';

export function MyComponent() {
    const apiUrl = useTenantApiUrl();
    const { data } = useTenantSWR<Items>('/items');
    const triggerUndoToast = useToastWithUndo();
    // …

    const handleRemove = (id: string) => {
        // The toast hides the row now and schedules the actual DELETE.
        triggerUndoToast({
            message: 'Item removed',
            undoMessage: 'Undo',
            removedFrom: [{
                key: apiUrl('/items'),
                without: (a: Items) => ({ ...a, rows: a.rows.filter((x) => x.id !== id) }),
            }],
            action: async () => {
                const res = await fetch(apiUrl(`/items/${id}`), { method: 'DELETE' });
                if (!res.ok) throw new Error('Remove failed');
            },
            onError: () => toast.error('Remove failed'),
        });
    };
}
```

The hook does the rest. The cached answer stays whole, so a read of it
during the window (a focus, a neighbour's `mutate`) brings in what is new
and not the row. Undo and a failed `action` show the row again, among what
was read since. A finished `action` takes it out of the cache and reads the
named keys again; other reads that count it are the caller's to refresh.

- `without` may be asked more than once, also for an answer that no longer
  holds the row: take out by id, and correct a count by what was taken out.
- `key` may be a question over the keys, for a list that is read at several
  addresses. `rowsTakenOff(listUrl, ids)` (`@/lib/hooks/pending-removals`)
  is that for a list and its filtered views, as a bulk delete needs it.
- A read of your own with `useSWR` is wrapped in `useWithoutHeldRemovals`
  (`TraceabilityPanel.tsx`).
- **A row that can be put back by hand** (a member picked again, a link made
  again) gives the toast a `subject`, a name built from the same ids on both
  sides, and whatever puts it back calls `takeBackRemoval(subject)` before it
  sends: the toast goes, the row is shown and the removal is never sent.
  Without it the server, which still has the row, answers the add with "already
  there", the row stays hidden, and the removal then takes away what was just
  put back. When the call answers `true` and the add says nothing new of the row,
  there is nothing left to send. The same holds for a value that is set again
  while its clearing waits (an item's answer, a project's initiative).

A component that reads with `fetch` and keeps the answer in its own state
keeps the whole answer, and shows it through `useWithoutHeld`. No snapshot:
one put back on Undo hides whatever was read or added since (#6872).

```tsx
const [read, setRead] = useState<Item[]>([]);
const items = useWithoutHeld(listUrl, read);

const without = (rows: Item[]) => rows.filter((x) => x.id !== id);
triggerUndoToast({
    message: 'Item removed',
    undoMessage: 'Undo',
    removedFrom: [{ key: listUrl, without }],
    action: async () => {
        /* DELETE, and throw when it is refused */
        setRead(without);
    },
    onError: () => toast.error('…'),
});
```

`listUrl` is only a name here, so any address works that no other list has.

A delayed step that is not a removal follows the same rule for what comes after
it: protecting an account again, or deciding a row another way, first takes back
the release or the confirmation that still waits, or that one is sent last.

## The four invariants

A wired site MUST satisfy all four:

1. **The row vanishes on click.** No "saving…" spinner, no row-level
   pending indicator — the toast IS the indicator. Consistency across
   sites is more valuable than any bespoke per-row affordance.

2. **It stays away until the toast is gone.** Name the read in
   `removedFrom`. Do not write the shorter list into the SWR cache: the
   next read brings the row back while the toast says that it is removed.
   `useTenantSWR` leaves such rows out of its answers. A list read page by
   page passes its pages through `useWithoutHeldFromPages`, a `useSWR` of
   its own its response through `useWithoutHeldRemovals`, and a component's
   own state goes through `useWithoutHeld` (`src/lib/hooks/pending-removals.ts`).

3. **DELETE inside `action`, never outside, and first in it.** The whole
   point is the defer; calling `fetch(..., { method: 'DELETE' })` directly
   in the click handler defeats it. The structural ratchet at
   `tests/guards/epic-67-rollout-coverage.test.ts` enforces this for
   the rolled-out sites. First, because a page that is left (a reload, a
   closed tab, a link out) starts every waiting `action` at once, and only
   a request sent before the first `await` outlives the page.

4. **Undo and a failure both bring the row back.** `removedFrom` does it.
   The user expects "the row came back" to look the same in both cases, and
   to be told why on a failure, so `onError` always says something.

## Message tone

- Past tense, passive voice: `"Risk unlinked"`, `"Document removed"`.
- Domain-specific verbs: `unlinked` for graph edges, `unmapped` for
  framework requirement mappings, `removed` for owned children,
  `deleted` for top-level entities.
- Undo button is always exactly `"Undo"`.

## When NOT to use this pattern

The undo-toast pattern is for **routine, reversible** destructive
actions. It is the wrong tool for:

- **Top-level entity deletion with cascading consequences.** Deleting
  a tenant, an organization, a framework — the cleanup is too
  consequential for a 5-second window. Use a typed-confirmation modal
  ("type the name to delete") instead.
- **Actions that aren't truly reversible by re-creating.** If the
  server-side delete cascades into immutable audit rows or external
  side-effects (email sent, integration token revoked), Undo can't
  put it back. Don't lie to the user with an undo button that wouldn't
  actually undo.
- **Multi-step destructive flows** (e.g. wizard "are you sure?" pages
  that cover multiple downstream effects). Those need a dedicated
  confirmation surface; an undo toast is the wrong primitive.

When in doubt: ask whether the user could click Undo, and have the
state be exactly as it was before the click. If yes, use this pattern.
If no, use a confirmation modal instead.

## Foundation reference

| File | Role |
|---|---|
| `src/components/ui/hooks/use-toast-with-undo.ts` | Hook + module-level pending Map |
| `src/lib/hooks/pending-removals.ts` | What waits behind a toast, left out of the reads that hold it |
| `src/components/ui/undo-toast.tsx` | Visual variant with countdown progress bar + ARIA contract |
| `src/components/ui/hooks/__tests__/use-toast-with-undo.test.ts` | Hook hardening (rapid-fire, unmount, cancel races, sync-throw) |
| `tests/rendered/use-toast-with-undo.test.tsx` | Hook baseline (delay default + custom, undo cancel, concurrent triggers) |
| `tests/rendered/undo-toast-removed-rows.test.tsx` | A hidden row against a fresh read, Undo, a refusal and a page that is left |
| `tests/rendered/pm-removal-taken-back.test.tsx`, `tests/rendered/removal-taken-back-on-pages.test.tsx` | What is put back by hand while its removal waits, for each writer that can do so |
| `tests/rendered/undo-toast.test.tsx` | UI variant tests (countdown, ARIA, keyboard) |
| `tests/rendered/traceability-panel-undo.test.tsx` | Representative integration test for a wired surface |
| `tests/guards/epic-67-rollout-coverage.test.ts` | Structural ratchet — every wired site imports the hook + dispatches via the trigger |

## Adding a new destructive flow

1. Wire the handler using the canonical pattern above.
2. Add the new site to the ratchet at
   `tests/guards/epic-67-rollout-coverage.test.ts::SITE_CONTRACTS`.
3. If the page is the first wired surface for a new domain area,
   add a focused render test alongside `traceability-panel-undo.
   test.tsx` to lock in the optimistic-remove + delayed-commit
   contract for that surface.

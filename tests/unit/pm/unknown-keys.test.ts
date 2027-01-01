/** Which words of an agent's text are looked up as work item keys (gate H7); what is found of them is `tests/integration/pm-delegate-runs.test.ts`. */
import { keysNamedIn } from '@/app-layer/usecases/pm/unknown-keys';

it.each<[string, string[]]>([
    ['ENG-12 blocks ENG-7, and ENG-12 is late.', ['ENG-12', 'ENG-7']],
    ['(ENG-12), „ENG-7“ и ENG-9: готови.', ['ENG-12', 'ENG-7', 'ENG-9']],
    // Looked up as well: the projects of the workspace say that it is no key.
    ['As ISO-27001 asks.', ['ISO-27001']],
    // Another word, a part of one, an id, a date, an address.
    ['eng-12 sprint-4 X-1 ENG-12a XENG_ENG-12 A1-B2-ENG-3 2026-12-31 ENG-12-34 ENG-', []],
    ['Нищо.', []],
])('%s', (text, keys) => {
    expect(keysNamedIn(text)).toEqual(keys);
});

it('looks at the first fifty of one text', () => {
    expect(keysNamedIn(Array.from({ length: 80 }, (_, i) => `ENG-${i + 1}`).join(' '))).toHaveLength(50);
});

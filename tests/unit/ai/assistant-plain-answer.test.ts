/**
 * The marks a model writes are taken off an answer, and nothing else of it is
 * (`src/components/assistant/plain-answer.ts`).
 */
import { plainAnswer } from '@/components/assistant/plain-answer';

describe('the marks of Markdown', () => {
    it.each([
        ['bold', 'В проекта има **3 отворени** елемента.', 'В проекта има 3 отворени елемента.'],
        ['bold that ends in a sign', '**Срок:** 20 февруари', 'Срок: 20 февруари'],
        ['italic', 'It is *late*, by a week.', 'It is late, by a week.'],
        ['both', '***Late***', 'Late'],
        ['italic in bold', '**one *two* three**', 'one two three'],
        ['a code span', 'Open `WEB-12` first.', 'Open WEB-12 first.'],
        ['a heading', '### Open items ###', 'Open items'],
        ['a bold heading', '## **Open items**', 'Open items'],
        ['a bullet', '* WEB-1\n  * WEB-2\n+ WEB-3', '- WEB-1\n  - WEB-2\n- WEB-3'],
        ['a link', 'See [the plan](https://example.com/a_(b)?q=1).', 'See the plan.'],
        ['a link in bold', '**[WEB-1](/x)** is first', 'WEB-1 is first'],
        ['an image', 'Here: ![chart](https://example.com/c.png)', 'Here:'],
        ['an escaped mark', 'Rated 5\\* by \\_us\\_', 'Rated 5* by _us_'],
        ['a rule', 'One\n\n---\n\nTwo', 'One\n\nTwo'],
        ['a fenced text', 'Run:\n```sh\nls **/*.ts\n# all\n```\nThen', 'Run:\nls **/*.ts\n# all\nThen'],
        ['a table', '| Key | State |\n|---|:--:|\n| WEB-1 | **Done** |', 'Key | State\nWEB-1 | Done'],
        ['a table without its edges', 'Key | State\n--- | :-\nWEB-1 | -', 'Key | State\nWEB-1 | -'],
        ['a row with nothing in it', '| Key | State |\n|:-|-:|\n| - | - |', 'Key | State\n- | -'],
    ])('%s', (_what, wrote, shown) => {
        expect(plainAnswer(wrote)).toBe(shown);
    });
});

describe('what is no mark stays', () => {
    it.each([
        'There are 3 open items, and WEB-999 is not one of them.',
        '- WEB-1\n- WEB-2\n\n1. First\n2. Second',
        '5 * 3 * 2 = 30, and 2**3**4 or 2*3*4',
        'src/**/*.ts and lib/**/*.ts',
        'Files *.ts and *.tsx',
        'The tool propose_process_map, __init__ and _private_',
        '#5 is late, #6 is not',
        'A - B --- C',
        '<b>5 < 6</b> [1] (see above) [x]',
        'A **bold that never closes',
    ])('%s', (text) => {
        expect(plainAnswer(text)).toBe(text);
    });

    it('a code span is kept to the letter', () => {
        expect(plainAnswer('Match `src/**/*.ts` and ``a `b` c``')).toBe('Match src/**/*.ts and a `b` c');
    });

    it('a long line of marks that never close is read at once', () => {
        const text = `x ${'**a *b [c `'.repeat(2_000)}`.trim();
        const from = Date.now();
        plainAnswer(text);
        plainAnswer(`${'|--'.repeat(20_000)}x`);
        expect(Date.now() - from).toBeLessThan(2_000);
    });
});

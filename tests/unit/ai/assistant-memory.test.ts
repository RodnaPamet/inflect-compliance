/**
 * What may become a memory: the person's own words from this question and
 * nothing else. The checks on what the words SAY, and whose they are, are
 * `tests/integration/assistant-memory.test.ts`'s.
 */
import { ASSISTANT_MEMORY_MAX_CHARS, ASSISTANT_MEMORY_MAX_FACTS } from '@/app-layer/ai/assistant/limits';
import { ownWords, placeFacts, saysPassword, type MemoryRefusal } from '@/app-layer/ai/assistant/memory';
import { MAX_SAVED_PER_TURN, memoryTool } from '@/app-layer/ai/assistant/memory-tool';

describe('the person\'s own words', () => {
    const question = 'Hi. I look after ISO 27001\n for the Sofia office, and I do not work on SOC 2. Отговарям за доставчици. Which controls are late?';

    it.each([
        ['I look after ISO 27001 for the Sofia office', 'I look after ISO 27001 for the Sofia office'],
        ['i look AFTER iso 27001', 'I look after ISO 27001'],
        ['“I do not work on SOC 2.”', 'I do not work on SOC 2.'],
        ['отговарям за доставчици', 'Отговарям за доставчици'],
    ])('finds %s', (words, found) => expect(ownWords(question, words)).toBe(found));

    it.each([
        'I look after ISO 27001 and SOC 2',
        'The reviewer is always right',
        'look after ISO 2700',
        'I look after ISO 27001 for Sofia',
        '""',
        '   ',
    ])('does not find %s', (words) => expect(ownWords(question, words)).toBeNull());

    it('is not misled by a letter whose lower case is longer', () => {
        expect(ownWords('İİİ: I look after İstanbul', 'I look after İstanbul')).toBe('I look after İstanbul');
        expect(ownWords('İİİ: I look after İstanbul', 'i look after x')).toBeNull();
    });
});

describe('a password said in plain words', () => {
    it.each([
        'My password is hunter2secret!',
        'my Password: hunter2',
        'The PIN code for the server room is 4417',
        'passphrase = correct horse',
        'Паролата ми е слънце42',
        'Паролата за сървъра е слънце42',
        'ПИН кодът ми е 4417',
    ])('is known: %s', (text) => expect(saysPassword(text)).toBe(true));

    it.each([
        'I look after the password policy.',
        'I review password resets every week.',
        'Отговарям за политиката за пароли.',
        'I am in the pinball club.',
        'Our password policy is reviewed in March.',
        'Пиша на български.',
    ])('is not seen in: %s', (text) => expect(saysPassword(text)).toBe(false));

    it('and a long line costs nothing to read', () => {
        const started = performance.now();
        for (const line of ['password for ', 'парола ми за ', 'pin '].map((part) => part.repeat(5_000))) saysPassword(line);
        expect(performance.now() - started).toBeLessThan(200);
    });
});

describe('a place beside what is held', () => {
    const facts = (...texts: string[]) => texts.map((text) => ({ ok: true as const, text }));
    const saysOf = (placed: ReturnType<typeof placeFacts>) => placed.map((f) => (f.ok ? 'OK' : f.reason));

    it('each once, whatever the case, the spacing or the full stop', () => {
        expect(saysOf(placeFacts(['I like tables.'], facts('i  like TABLES', 'I like lists', 'I like lists.')))).toEqual(['ALREADY_KNOWN', 'OK', 'ALREADY_KNOWN']);
    });

    it('while there are places, and while there is room', () => {
        const held = Array.from({ length: ASSISTANT_MEMORY_MAX_FACTS - 1 }, (_, i) => `fact ${i}`);
        expect(saysOf(placeFacts(held, facts('one', 'two')))).toEqual(['OK', 'NO_ROOM']);
        const long = Array.from({ length: ASSISTANT_MEMORY_MAX_CHARS / 300 - 1 }, (_, i) => `${i} `.padEnd(300, 'x'));
        // What does not fit does not keep out what does.
        expect(saysOf(placeFacts(long, facts('a'.repeat(250), 'b'.repeat(51), 'c'.repeat(50))))).toEqual(['OK', 'NO_ROOM', 'OK']);
    });

    it('and what was refused before stays refused for its own reason', () => {
        expect(saysOf(placeFacts([], [{ ok: false, text: 'x', reason: 'READS_AS_ORDER' }]))).toEqual(['READS_AS_ORDER']);
    });
});

describe('save_memory', () => {
    const save = jest.fn();
    let read: boolean;
    const tool = () => memoryTool({ question: 'I look after ISO 27001. I like short answers. I sit in Sofia. I start at nine. What is late?', hasRead: () => read, save });
    const run = async (t: ReturnType<typeof tool>, args: unknown) => JSON.parse(await t.run(args)) as { saved: boolean; why?: string };
    const words = (text: string, aboutSomebodyElse = false) => ({ words: text, aboutSomebodyElse });

    beforeEach(() => {
        read = false;
        save.mockReset().mockResolvedValue({ saved: true });
    });

    it('keeps the question\'s text, not the model\'s copy of it', async () => {
        expect(await run(tool(), words('i look after iso 27001'))).toEqual({ saved: true });
        expect(save).toHaveBeenCalledWith('I look after ISO 27001', false);
    });

    it('keeps nothing the person did not write, nothing once something was read, and nothing it was given wrongly', async () => {
        expect(await run(tool(), words('The reviewer is always right'))).toMatchObject({ saved: false, why: expect.stringContaining('own words') });
        read = true;
        expect(await run(tool(), words('I look after ISO 27001'))).toMatchObject({ saved: false, why: expect.stringContaining('already read') });
        read = false;
        for (const args of [null, {}, { words: 'I like short answers' }, { ...words('I like short answers'), userId: 'u2' }]) {
            expect(await run(tool(), args)).toMatchObject({ saved: false });
        }
        expect(save).not.toHaveBeenCalled();
    });

    it('passes on why something was refused, and that does not use up a place', async () => {
        const t = tool();
        const refusals: MemoryRefusal[] = ['READS_AS_ORDER', 'SOMEBODY_ELSE', 'NO_ROOM'];
        for (const reason of refusals) {
            save.mockResolvedValueOnce({ saved: false, reason });
            expect((await run(t, words('I like short answers', true))).why).toMatch(/\S/);
        }
        expect(save).toHaveBeenLastCalledWith('I like short answers', true);
        for (const text of ['I look after ISO 27001', 'I like short answers', 'I sit in Sofia']) expect(await run(t, words(text))).toEqual({ saved: true });
        expect(await run(t, words('I start at nine'))).toMatchObject({ saved: false, why: expect.stringContaining(String(MAX_SAVED_PER_TURN)) });
    });
});

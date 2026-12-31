/**
 * What one request asks once (`src/lib/server/request-once.ts`): inside a request that
 * carries several reads an answer stands for that request, and for nothing else.
 */
import { askTogether, atEndOfRequest, forgetForRequest, keptForRequest, oncePerRequest } from '@/lib/server/request-once';

const asked = jest.fn(async (who: string, where: string | null): Promise<string> => `${who} in ${where}`);
const once = oncePerRequest(asked);

beforeEach(() => asked.mockClear());

it('asks once for equal words, and again for other ones', async () => {
    await askTogether(async () => {
        expect(await Promise.all([once('ann', 'acme'), once('ann', 'acme')])).toEqual(['ann in acme', 'ann in acme']);
        expect(await once('bob', 'acme')).toBe('bob in acme');
        // Neither a missing word nor a joined one is taken for another.
        await once('ann', null);
        await once('ann', 'null');
        await once('ann","acme', 'x');
        await once('ann', 'acme","x');
    });
    expect(asked.mock.calls).toEqual([['ann', 'acme'], ['bob', 'acme'], ['ann', null], ['ann', 'null'], ['ann","acme', 'x'], ['ann', 'acme","x']]);
});

it('for another request, and outside of one, asks again', async () => {
    await askTogether(() => once('ann', 'acme'));
    await askTogether(() => once('ann', 'acme'));
    await once('ann', 'acme');
    await once('ann', 'acme');
    expect(asked).toHaveBeenCalledTimes(4);
});

it('keeps two requests that run at the same time apart', async () => {
    const seen = await Promise.all(
        ['ann', 'bob'].map((who) =>
            askTogether(async () => {
                const own = {};
                keptForRequest(own, 'who', () => who);
                await new Promise((next) => setTimeout(next, 5));
                await once('ann', 'acme');
                return keptForRequest(own, 'who', () => 'somebody else');
            }),
        ),
    );
    expect(seen).toEqual(['ann', 'bob']);
    expect(asked).toHaveBeenCalledTimes(2);
});

it('a refusal stands for its request too, and not for the next', async () => {
    asked.mockRejectedValueOnce(new Error('refused'));
    await askTogether(async () => {
        await expect(once('ann', 'acme')).rejects.toThrow('refused');
        await expect(once('ann', 'acme')).rejects.toThrow('refused');
    });
    await expect(askTogether(() => once('ann', 'acme'))).resolves.toBe('ann in acme');
});

it('ends what a request opened when it is over, also when it failed', async () => {
    const ends: string[] = [];
    const own = {};
    await expect(
        askTogether(async () => {
            atEndOfRequest(async () => void ends.push('closed'));
            keptForRequest(own, 'line', () => 'open');
            forgetForRequest(own, 'line');
            expect(keptForRequest(own, 'line', () => 'opened again')).toBe('opened again');
            expect(ends).toEqual([]);
            throw new Error('the read failed');
        }),
    ).rejects.toThrow('the read failed');
    expect(ends).toEqual(['closed']);
    expect(keptForRequest(own, 'line', () => 'open')).toBeNull();
});

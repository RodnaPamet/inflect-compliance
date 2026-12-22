/**
 * The pace a site asks for (D-L1-13): each request to an origin that asked for
 * a delay waits its turn, a wait past the budget is refused rather than cut
 * short, and what is remembered stays bounded.
 */
import { CrawlPace } from '@/lib/web-bot-auth/crawl-pace';

const A = 'https://a.example';
const B = 'https://b.example';

describe('an origin that asked for a delay', () => {
    it('has its requests spaced by it, counted from the last one', () => {
        const pace = new CrawlPace();
        pace.hold(A, 10_000, 1_000);
        expect(pace.take(A, 10_000, 30_000, 3_000)).toBe(8_000);
        // The turn just taken starts at 11 s, so the next is at 21 s.
        expect(pace.take(A, 10_000, 30_000, 12_000)).toBe(9_000);
    });

    it('does not slow another origin', () => {
        const pace = new CrawlPace();
        pace.hold(A, 10_000, 0);
        expect(pace.take(B, 0, 30_000, 0)).toBe(0);
    });

    it('refuses a wait longer than the budget, and takes no turn for it', () => {
        const pace = new CrawlPace();
        pace.hold(A, 10_000, 0);
        expect(pace.take(A, 10_000, 9_999, 0)).toBeNull();
        expect(pace.take(A, 10_000, 10_000, 0)).toBe(10_000);
    });
});

it('remembers nothing for an origin that asked for no delay, and forgets one whose time has passed', () => {
    const pace = new CrawlPace();
    pace.take(A, 0, 30_000, 0);
    pace.hold(A, 0, 0);
    expect(pace.size).toBe(0);
    for (let i = 0; i < 100; i++) pace.hold(`https://${i}.example`, 5_000, i * 5_000);
    expect(pace.size).toBe(1);
});

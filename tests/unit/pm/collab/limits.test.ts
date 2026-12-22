/**
 * The PM collaboration server's caps and rate limits (Islestone module A25;
 * Islestone's `tests/unit/collab/limits.test.ts`, sub-phase 4.1b, same
 * licensor; its owner decision 362's values as amended by 438): the message,
 * byte and awareness buckets per connection, the per-address upgrade window,
 * the connection caps per person and per workspace, and the ten-minute audit
 * window.
 */
import { AuditWindow, COLLAB_LIMITS, ConnectionRate, ConnectionRegistry, TokenBucket, WindowCounter } from '@/lib/pm/collab/limits';

describe('the collaboration limits', () => {
    it("holds decision 362's values, with decision 438's caps", () => {
        expect(COLLAB_LIMITS).toEqual({
            stateBytes: 4 * 1024 * 1024,
            messageBytes: 1024 * 1024,
            messagesPerSecond: 60,
            messageBurst: 120,
            updateBytesPerMinute: 4 * 1024 * 1024,
            awarenessBytes: 2048,
            awarenessPerSecond: 20,
            connectionsPerPerson: 30,
            connectionsPerWorkspace: 600,
            upgradesPerIpPerMinute: 30,
        });
    });

    it('a token bucket refuses past its capacity and refills at its rate', () => {
        const b = new TokenBucket(2, 1, 0);
        expect([b.take(0), b.take(0), b.take(0)]).toEqual([true, true, false]);
        expect(b.take(999)).toBe(false);
        expect(b.take(1_000)).toBe(true);
    });

    it('a connection takes bursts to 120 messages, then 60 a second; and 4 MB a minute', () => {
        const r = new ConnectionRate(0);
        for (let i = 0; i < 120; i++) expect(r.message(10, 0)).toBeNull();
        expect(r.message(10, 0)).toBe('MESSAGE_RATE');
        expect(r.message(10, 1_000)).toBeNull();
        expect(r.message(COLLAB_LIMITS.messageBytes + 1, 1_000)).toBe('MESSAGE_TOO_LARGE');
        const bytes = new ConnectionRate(0);
        for (let i = 0; i < 4; i++) expect(bytes.message(COLLAB_LIMITS.messageBytes, i)).toBeNull();
        expect(bytes.message(1_000, 5)).toBe('BYTE_RATE');
    });

    it('awareness takes 20 a second', () => {
        const r = new ConnectionRate(0);
        for (let i = 0; i < 20; i++) expect(r.awarenessUpdate(0)).toBe(true);
        expect(r.awarenessUpdate(0)).toBe(false);
        expect(r.awarenessUpdate(100)).toBe(true);
    });

    it('30 upgrades a minute per address, each address on its own', () => {
        const w = new WindowCounter(COLLAB_LIMITS.upgradesPerIpPerMinute, 60_000);
        for (let i = 0; i < 30; i++) expect(w.hit('1.2.3.4', i)).toBe(true);
        expect(w.hit('1.2.3.4', 31)).toBe(false);
        expect(w.hit('5.6.7.8', 31)).toBe(true);
        expect(w.hit('1.2.3.4', 60_001)).toBe(true);
    });

    it('30 connections per person per workspace, 600 per workspace; a connection flood in one workspace leaves another working', () => {
        const reg = new ConnectionRegistry();
        for (let i = 0; i < 30; i++) reg.add(`a${i}`, 't1', 'u1');
        expect(reg.refusal('t1', 'u1')).toBe('PERSON_CONNECTIONS');
        expect(reg.refusal('t2', 'u1')).toBeNull();
        reg.remove('a0');
        expect(reg.refusal('t1', 'u1')).toBeNull();
        for (let i = 0; i < 600; i++) reg.add(`b${i}`, 't3', `p${i}`);
        expect(reg.refusal('t3', 'someone')).toBe('WORKSPACE_CONNECTIONS');
        expect(reg.refusal('t1', 'someone')).toBeNull();
        reg.add('a1', 't1', 'u1');
        expect(reg.size).toBe(629);
    });

    it('counts pages and presence rooms together against the caps, and apart by kind', () => {
        const reg = new ConnectionRegistry();
        for (let i = 0; i < 20; i++) reg.add(`p${i}`, 't1', 'u1', 'page');
        for (let i = 0; i < 10; i++) reg.add(`i${i}`, 't1', 'u1', 'item');
        expect(reg.refusal('t1', 'u1')).toBe('PERSON_CONNECTIONS');
        expect([reg.count('page'), reg.count('item')]).toEqual([20, 10]);
        reg.remove('i0');
        reg.remove('i0');
        expect([reg.count('page'), reg.count('item')]).toEqual([20, 9]);
        expect(reg.refusal('t1', 'u1')).toBeNull();
        reg.add('p0', 't1', 'u1', 'item');
        expect([reg.count('page'), reg.count('item')]).toEqual([20, 9]);
    });

    it('writes one PAGE_EDITED per person per page per ten minutes; a failed store releases the mark', () => {
        const w = new AuditWindow();
        expect(w.takeDue('p1', ['u1', 'u2'], 0)).toEqual(['u1', 'u2']);
        expect(w.takeDue('p1', ['u1'], 60_000)).toEqual([]);
        expect(w.takeDue('p2', ['u1'], 60_000)).toEqual(['u1']);
        expect(w.takeDue('p1', ['u1'], AuditWindow.WINDOW_MS)).toEqual(['u1']);
        w.release('p1', ['u2']);
        expect(w.takeDue('p1', ['u2'], AuditWindow.WINDOW_MS + 1)).toEqual(['u2']);
    });
});

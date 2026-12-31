/**
 * The few commands of Redis that a counter with a window uses, in memory: each is
 * one step, as in Redis, and `throwOn` makes one of them fail as in an outage.
 */
export function fakeRedis() {
    return {
        store: new Map<string, number>(),
        ttl: new Map<string, number>(),
        throwOn: null as null | 'get' | 'incr' | 'all',
        fail(command: 'get' | 'incr' | 'other') {
            if (this.throwOn === 'all' || this.throwOn === command) throw new Error('redis down');
        },
        async get(key: string) {
            this.fail('get');
            const v = this.store.get(key);
            return v == null ? null : String(v);
        },
        async pttl(key: string) {
            this.fail('other');
            return this.ttl.get(key) ?? (this.store.has(key) ? -1 : -2);
        },
        async incr(key: string) {
            this.fail('incr');
            const next = (this.store.get(key) ?? 0) + 1;
            this.store.set(key, next);
            return next;
        },
        async decr(key: string) {
            this.fail('other');
            const next = (this.store.get(key) ?? 0) - 1;
            this.store.set(key, next);
            return next;
        },
        async expire(key: string, seconds: number) {
            this.fail('other');
            this.ttl.set(key, seconds * 1000);
            return 1;
        },
    };
}

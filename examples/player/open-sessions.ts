/**
 * The WebTransport sessions this page has open, so that it can close them
 * itself when it is left or loads again.
 *
 * A page that goes away without closing leaves that to the browser, and a
 * browser may keep the connection: it no longer reads but still acknowledges,
 * and the relay writes media into it until the peer's window is full. Such a
 * session cannot even be told to close, and holds a relay that is draining
 * for a restart. `close()` on the way out ends it at once.
 *
 * No `window` access: the page calls `closeAll()` from its `pagehide`
 * listener and before its own reload.
 */
export interface ClosableSession {
    close(info?: { closeCode?: number; reason?: string }): void;
    readonly closed?: PromiseLike<unknown>;
}

export class OpenSessions {
    private readonly open = new Set<ClosableSession>();

    /** How many sessions are open as far as this page knows. */
    get size(): number { return this.open.size; }

    /** Keep `session` until it reports closed, for whatever reason. */
    track<T extends ClosableSession>(session: T): T {
        this.open.add(session);
        const forget = () => { this.open.delete(session); };
        try { session.closed?.then(forget, forget); } catch { /* no `closed` to wait for: kept until closeAll */ }
        return session;
    }

    /** `create` with every session it makes tracked. */
    tracking<A extends unknown[], T extends ClosableSession>(create: (...args: A) => Promise<T>): (...args: A) => Promise<T> {
        return async (...args: A) => this.track(await create(...args));
    }

    /**
     * Close every open session now, without waiting: a page that is being
     * left gets no later turn. Returns how many were asked to close. A session
     * that refuses (already closing) does not keep the others open.
     */
    closeAll(reason: string): number {
        const sessions = [...this.open];
        this.open.clear();
        for (const session of sessions) {
            try { session.close({ closeCode: 0, reason }); } catch { /* already closing or closed */ }
        }
        return sessions.length;
    }
}

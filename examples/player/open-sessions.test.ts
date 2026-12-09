import { describe, expect, it, vi } from 'vitest';
import { OpenSessions } from './open-sessions.js';

function session() {
  let settle!: () => void;
  let fail!: (error: unknown) => void;
  const closed = new Promise<void>((resolve, reject) => { settle = resolve; fail = reject; });
  closed.catch(() => {});
  return { close: vi.fn(), closed, settle, fail };
}

describe('the sessions a page has open', () => {
  it('closes every open session at once, with a clean code and the reason', () => {
    const sessions = new OpenSessions();
    const a = sessions.track(session());
    const b = sessions.track(session());
    expect(sessions.size).toBe(2);
    expect(sessions.closeAll('page left')).toBe(2);
    expect(a.close).toHaveBeenCalledWith({ closeCode: 0, reason: 'page left' });
    expect(b.close).toHaveBeenCalledTimes(1);
    // Asked once: a second leave has nothing left to close.
    expect(sessions.closeAll('page left')).toBe(0);
    expect(a.close).toHaveBeenCalledTimes(1);
  });

  it('forgets a session that ended by itself, cleanly or not', async () => {
    const sessions = new OpenSessions();
    const clean = sessions.track(session());
    const lost = sessions.track(session());
    const live = sessions.track(session());
    clean.settle();
    lost.fail(new Error('connection lost'));
    await Promise.resolve(); await Promise.resolve();
    expect(sessions.size).toBe(1);
    expect(sessions.closeAll('page left')).toBe(1);
    expect(clean.close).not.toHaveBeenCalled();
    expect(lost.close).not.toHaveBeenCalled();
    expect(live.close).toHaveBeenCalledTimes(1);
  });

  it('closes the others when one refuses, and takes a session without `closed`', () => {
    const sessions = new OpenSessions();
    const refusing = sessions.track({ close: vi.fn(() => { throw new Error('already closing'); }) });
    const plain = sessions.track({ close: vi.fn() });
    expect(sessions.closeAll('page left')).toBe(2);
    expect(refusing.close).toHaveBeenCalledTimes(1);
    expect(plain.close).toHaveBeenCalledTimes(1);
  });

  it('tracks what a transport factory makes, and nothing of a failed connect', async () => {
    const sessions = new OpenSessions();
    const made = session();
    const create = sessions.tracking(async (url: string) => {
      if (url === 'bad') throw new Error('refused');
      return made;
    });
    await expect(create('bad')).rejects.toThrow('refused');
    expect(sessions.size).toBe(0);
    expect(await create('good')).toBe(made);
    expect(sessions.size).toBe(1);
  });
});

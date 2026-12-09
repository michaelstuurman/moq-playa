import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { fixture } from './startup-lifecycle-support.js';

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

// Actual page initialization and startup, with modeled window and player APIs.
it.each(['?ns=live', '?ns=other', '?nsField=other', '?ns=other&nsField=elsewhere'])('uses the fragment over %s at player startup', async search => {
  const f = fixture(undefined, { hash: '#msf:live--catalog.2dv2&c4m=YWJj', search });
  try {
    await f.context.startPlayback();
    expect(f.playerOptions).toHaveLength(1);
    expect(f.playerOptions[0]).toMatchObject({ namespace: ['live'], catalogTrackName: 'catalog-v2' });
    expect(f.logs.filter(line => line.includes('ignored in favor'))).toEqual([
      'MSF URL: ?ns= and ?nsField= are ignored in favor of the fragment',
    ]);
    expect(f.logs.join('\n')).not.toContain('YWJj');
  } finally {
    await f.close();
  }
});

it.each([
  ['#top', '#bottom', 0],
  ['', '#top', 0],
  ['#msf:live--catalog', '#msf:live--catalog', 0],
  ['#top', '#msf:live--catalog', 1],
  ['#msf:live--catalog', '#top', 1],
  ['#msf:live--catalog', '#msf:other--catalog', 1],
  ['#msf:live--catalog&c4m=YQ', '#msf:live--catalog&c4m=Yg', 1],
  ['#msf:live', '#msf:live--catalog', 1],
  ['#MSF:live--catalog', '#top', 1],
])('reloads only for an MSF link change: %s → %s', async (oldHash, newHash, count) => {
  const f = fixture(undefined, { hash: oldHash, search: '' });
  try {
    expect(f.hashListeners).toHaveLength(1);
    for (const listener of f.hashListeners) {
      listener({ oldURL: `https://player.test/${oldHash}`, newURL: `https://player.test/${newHash}` });
    }
    expect(f.reload).toHaveBeenCalledTimes(count);
  } finally {
    await f.close();
  }
});

const relayHash = (jwt: string) => `#msf:live--catalog&relay=${encodeURIComponent(`https://relay.test/?jwt=${jwt}`)}`;

it('dials the relay of the fragment, and logs it without its token', async () => {
  const f = fixture(undefined, { hash: relayHash('SECRET1'), search: '?v=18' });
  try {
    await f.context.startPlayback();
    expect(f.playerOptions).toHaveLength(1);
    expect(f.playerOptions[0]!.url).toBe('https://relay.test/?jwt=SECRET1');
    expect(f.logs).toContain('Relay: https://relay.test/');
    expect(f.logs.join('\n')).not.toContain('SECRET1');
    expect(f.logs.join('\n')).not.toContain('Discovering');
  } finally {
    await f.close();
  }
});

it('takes a renewed relay token without loading again, for the next connection', async () => {
  const f = fixture(undefined, { hash: relayHash('SECRET1'), search: '' });
  try {
    await f.context.startPlayback();
    for (const listener of f.hashListeners) {
      listener({ oldURL: `https://player.test/${relayHash('SECRET1')}`, newURL: `https://player.test/${relayHash('SECRET2')}` });
    }
    expect(f.reload).not.toHaveBeenCalled();
    // The session in progress is left alone, and its player is told for
    // its own later connections (session rotation, GOAWAY).
    expect(f.playerOptions).toHaveLength(1);
    expect(f.instances[0]!.setUrl.mock.calls).toEqual([['https://relay.test/?jwt=SECRET2']]);
    await f.context.stopPlayback();
    await f.context.startPlayback();
    expect(f.playerOptions).toHaveLength(2);
    expect(f.playerOptions[1]!.url).toBe('https://relay.test/?jwt=SECRET2');
    expect(f.logs.join('\n')).not.toMatch(/SECRET/);
  } finally {
    await f.close();
  }
});

it.each([
  ['a relay that does not read', `#msf:live--catalog&relay=${encodeURIComponent('http://relay.test/')}`],
  ['another stream', `#msf:other--catalog&relay=${encodeURIComponent('https://relay.test/?jwt=SECRET2')}`],
  ['no relay any more', '#msf:live--catalog'],
])('loads again for %s', async (_what, newHash) => {
  const f = fixture(undefined, { hash: relayHash('SECRET1'), search: '' });
  try {
    for (const listener of f.hashListeners) {
      listener({ oldURL: `https://player.test/${relayHash('SECRET1')}`, newURL: `https://player.test/${newHash}` });
    }
    expect(f.reload).toHaveBeenCalledTimes(1);
  } finally {
    await f.close();
  }
});

it('refuses a relay in the fragment beside ?url=', async () => {
  const f = fixture(undefined, { hash: relayHash('SECRET1'), search: '?url=https%3A%2F%2Fother.test%2F' });
  try {
    await expect(f.context.startPlayback()).rejects.toThrow();
    expect(f.playerOptions).toHaveLength(0);
    expect(f.logs.join('\n')).not.toContain('SECRET1');
  } finally {
    await f.close();
  }
});

it('loads again when the player refuses the renewed relay', async () => {
  const f = fixture(player => { player.setUrl.mockImplementation(() => { throw new Error('another relay'); }); }, { hash: relayHash('SECRET1'), search: '' });
  try {
    await f.context.startPlayback();
    const other = `#msf:live--catalog&relay=${encodeURIComponent('https://other.test/?jwt=SECRET2')}`;
    for (const listener of f.hashListeners) {
      listener({ oldURL: `https://player.test/${relayHash('SECRET1')}`, newURL: `https://player.test/${other}` });
    }
    expect(f.reload).toHaveBeenCalledTimes(1);
  } finally {
    await f.close();
  }
});

it('logs the connection of a relay from the fragment without its token', async () => {
  const f = fixture(undefined, { hash: relayHash('abcdefgh'), search: '' });
  try {
    await f.context.startPlayback();
    for (const listener of f.instances[0]!.listeners.get('session_connecting') ?? []) {
      listener({ type: 'session_connecting', url: 'https://relay.test/?jwt=abcdefgh' });
    }
    expect(f.logs).toContain('Connecting to https://relay.test/...');
    expect(f.logs.join('\n')).not.toContain('abcdefgh');
  } finally {
    await f.close();
  }
});

it('hands a token renewed during startup to the player that was being made', async () => {
  let renew = () => {};
  const f = fixture((player, index) => {
    if (index !== 1) return;
    renew();
    expect(player.setUrl).not.toHaveBeenCalled();
  }, { hash: relayHash('SECRET1'), search: '' });
  renew = () => {
    for (const listener of f.hashListeners) {
      listener({ oldURL: `https://player.test/${relayHash('SECRET1')}`, newURL: `https://player.test/${relayHash('SECRET2')}` });
    }
  };
  try {
    await f.context.startPlayback();
    expect(f.playerOptions[0]!.url).toBe('https://relay.test/?jwt=SECRET1');
    expect(f.instances[0]!.setUrl.mock.calls).toEqual([['https://relay.test/?jwt=SECRET2']]);
    expect(f.reload).not.toHaveBeenCalled();
  } finally {
    await f.close();
  }
});

it('closes its sessions when the page is left', async () => {
  const f = fixture(undefined, { hash: '#msf:live--catalog', search: '' });
  try {
    expect(f.pagehideListeners).toHaveLength(1);
    const session = f.openSessions.track({ close: vi.fn() });
    for (const listener of f.pagehideListeners) listener();
    expect(session.close).toHaveBeenCalledWith({ closeCode: 0, reason: 'page left' });
    expect(f.openSessions.size).toBe(0);
  } finally {
    await f.close();
  }
});

it('closes its sessions before it loads again for another link, and not for a renewed relay token', async () => {
  const f = fixture(undefined, { hash: relayHash('ONE'), search: '' });
  try {
    const session = f.openSessions.track({ close: vi.fn(() => { expect(f.reload).not.toHaveBeenCalled(); }) });
    for (const listener of f.hashListeners) {
      listener({ oldURL: `https://player.test/${relayHash('ONE')}`, newURL: `https://player.test/${relayHash('TWO')}` });
    }
    expect(session.close).not.toHaveBeenCalled();
    expect(f.reload).not.toHaveBeenCalled();
    for (const listener of f.hashListeners) {
      listener({ oldURL: `https://player.test/${relayHash('TWO')}`, newURL: 'https://player.test/#msf:other--catalog' });
    }
    expect(session.close).toHaveBeenCalledWith({ closeCode: 0, reason: 'another link' });
    expect(f.reload).toHaveBeenCalledTimes(1);
  } finally {
    await f.close();
  }
});

it('tracks the transport the player dials with', async () => {
  const f = fixture(undefined, { hash: '#msf:live--catalog', search: '' });
  try {
    await f.context.startPlayback();
    const created = await f.playerOptions[0]!.createTransport!('https://relay.test/');
    expect(f.openSessions.size).toBe(1);
    expect(created).toBeDefined();
  } finally {
    await f.close();
  }
});

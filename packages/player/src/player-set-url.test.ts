/** A renewed relay URL (a short-lived token in its query string) reaches later connections. */
import { describe, expect, it } from 'vitest';
import type { MoqtConnection as PlayerConnection } from '@openmoq/webtransport';
import { MoqtConnection } from '../../webtransport/src/adapter.js';
import { MoqtPlayer } from './player.js';
import { urlWithoutQuery } from './player-connect.js';

const FIRST = 'https://relay.example/moq?jwt=FIRST';
const SECOND = 'https://relay.example/moq?jwt=SECOND';

function harness() {
  const dialed: string[] = [];
  const player = new MoqtPlayer({
    url: FIRST, namespace: 'live/x', draftVersion: 18,
    createConnection: () => new MoqtConnection(18) as unknown as PlayerConnection,
    createTransport: url => { dialed.push(url); return Promise.reject(new Error('refused by the test')); },
  });
  const migrate = () => player.migrate(new MoqtConnection(18) as unknown as PlayerConnection).catch(() => {});
  return { player, dialed, migrate };
}

describe('MoqtPlayer.setUrl', () => {
  it('a session rotation after a renewal dials with the new query string', async () => {
    const h = harness();
    await h.migrate();
    h.player.setUrl(SECOND);
    await h.migrate();
    expect(h.dialed).toEqual([FIRST, SECOND]);
    await h.player.destroy();
  });

  it('a later load dials with the new query string', async () => {
    const h = harness();
    h.player.setUrl(SECOND);
    await h.player.load().catch(() => {});
    expect(h.dialed).toEqual([SECOND]);
    await h.player.destroy();
  });

  it.each([
    'https://other.example/moq?jwt=SECOND',
    'https://relay.example:4443/moq?jwt=SECOND',
    'https://relay.example/other?jwt=SECOND',
    'http://relay.example/moq?jwt=SECOND',
    'https://relay.example/moq?jwt=SECOND#x',
    'https://user:pw@relay.example/moq?jwt=SECOND',
    'https://user@relay.example/moq?jwt=SECOND',
    'moqt://relay.example/moq?jwt=SECOND',
    'not a url',
  ])('refuses %s and keeps the configured URL', async url => {
    const h = harness();
    let message = '';
    try { h.player.setUrl(url); } catch (error) { message = (error as Error).message; }
    expect(message).not.toBe('');
    expect(message).not.toContain('SECOND');
    await h.migrate();
    expect(h.dialed).toEqual([FIRST]);
    await h.player.destroy();
  });

  it('tells hosts apart for a scheme whose URL origin is opaque', async () => {
    const dialed: string[] = [];
    const player = new MoqtPlayer({
      url: 'moqt://a.example/moq?jwt=FIRST', namespace: 'live/x', draftVersion: 18,
      createConnection: () => new MoqtConnection(18) as unknown as PlayerConnection,
      createTransport: url => { dialed.push(url); return Promise.reject(new Error('refused by the test')); },
    });
    expect(() => player.setUrl('moqt://b.example/moq?jwt=SECOND')).toThrow('only the query string');
    player.setUrl('moqt://a.example/moq?jwt=SECOND');
    await player.migrate(new MoqtConnection(18) as unknown as PlayerConnection).catch(() => {});
    expect(dialed).toEqual(['moqt://a.example/moq?jwt=SECOND']);
    await player.destroy();
  });

  it('shows a relay URL without its query string', () => {
    expect(urlWithoutQuery('moqt://relay.example:4443/moq?jwt=FIRST')).toBe('moqt://relay.example:4443/moq');
    expect(urlWithoutQuery('https://user:pw@relay.example/moq?jwt=FIRST')).toBe('https://relay.example/moq');
    expect(urlWithoutQuery(FIRST)).toBe('https://relay.example/moq');
    expect(urlWithoutQuery('nothing ?jwt=FIRST')).toBe('(invalid URL)');
  });
});

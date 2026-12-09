import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MoqtConnection } from '@openmoq/webtransport';
import { MoqtPlayer } from './player.js';
import { createLoopback, flush } from '../../webtransport/src/testkit/loopback.js';

// A relay that takes a short-lived token in its own address restarts and sends
// GOAWAY without a New Session URI: "reuse the current session URI". The
// viewer must come back with the token the application last gave the player,
// not with the one the session was opened with, which has expired by then.

const decoder = new TextDecoder();
const url = (jwt: string) => `https://relay.invalid/moq?jwt=${jwt}`;

function peer(draft: 18 | 22) {
  const { a, b } = createLoopback();
  const client = new MoqtConnection(draft), server = new MoqtConnection(draft, { role: 'server' });
  const requests: Array<{ id: bigint; name: string }> = [];
  server.onSubscribe = (id, _namespace, name) => { requests.push({ id, name: decoder.decode(name) }); };
  let connected: Promise<void> | undefined;
  return {
    client, server, requests,
    start() { connected ??= server.connect(b); void connected.catch(() => {}); return a; },
    async close() { await client.close(); await server.close(); await connected?.catch(() => {}); },
  };
}

beforeEach(() => vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'performance', 'Date'] }));
afterEach(() => vi.useRealTimers());

async function playing(draft: 18 | 22) {
  const peers: Array<ReturnType<typeof peer>> = [];
  const dialed: string[] = [];
  const player = new MoqtPlayer({
    url: url('FIRST'), namespace: 'live', draftVersion: draft, catalogBootstrap: 'subscribe',
    createConnection: () => { const next = peer(draft); peers.push(next); return next.client; },
    createTransport: async (to) => { dialed.push(to); return peers.at(-1)!.start(); },
    catalog: { version: 1, tracks: [{ name: 'video', role: 'video', packaging: 'loc', isLive: true,
      codec: 'avc1.640028', width: 10, height: 10, renderGroup: 1 }] },
    disableAudio: true, autoQuality: false, connectionTimeoutMs: 5000,
  });
  /** Accept the video subscription on the newest session, so a handover to it completes. */
  const serve = async () => {
    const current = peers.at(-1)!;
    await flush(256);
    const request = current.requests.find(item => item.name === 'video');
    expect(request, 'the session asked for video').toBeDefined();
    current.server.setLargestLocationProvider(() => ({ group: 0n, object: 0n }));
    await current.server.acceptSubscribe(request!.id, 50n); await flush(256);
  };
  await player.load(); await serve(); player.play();
  return {
    player, dialed, peers, serve,
    async goaway(from = peers.at(-1)!) {
      await from.server.sendGoaway({ newSessionUri: '', requestId: 100n, timeout: 0n }); await flush(256);
    },
    async close() { await player.destroy(); for (const each of peers) await each.close(); },
  };
}

describe.each([18, 22] as const)('GOAWAY without a URI after setUrl, draft%i', draft => {
  it('dials with the renewed query string', async () => {
    const f = await playing(draft);
    try {
      f.player.setUrl(url('SECOND'));
      await f.goaway();
      expect(f.dialed).toEqual([url('FIRST'), url('SECOND')]);
    } finally { await f.close(); }
  });

});

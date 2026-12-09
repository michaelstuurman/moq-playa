/**
 * The media timeline follows a session handover.
 *
 * A handover carries the media tracks to the replacement session. The
 * timeline's subscription and its authority belong to the connection they
 * were made on, so the player subscribes it again on the replacement:
 * without that, no object is dated after the first handover (no encode
 * observation, and so no delay for a page that shows one).
 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { CmafAssembler } from '../../browser/src/cmaf-assembler.js';
import { videoInit, buildChunk, SYNC_FLAGS } from '../../locmaf/test-support/cmaf.js';
import { audioPeer, identity } from '../test-support/audio-selection.js';
import { flush } from '../../webtransport/src/testkit/loopback.js';
import { MoqtPlayer } from './player.js';
import type { MediaSourceLike } from './interfaces.js';

const W = 1759924160000, namespace = ['live', 'handover'];
const ref = (name: string) => ({ namespace, name });
type Entries = Array<[number, [number, number], number]>;

beforeEach(() => vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] }));
afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); });

it('dates objects again after a handover, from the timeline of the replacement session', async () => {
  const first = audioPeer(18), next = audioPeer(18);
  const errors: string[] = [];
  let wall = W + 75;
  const peers = [first, next];
  const source: MediaSourceLike = {
    attached: true, initialize: () => true, appendChunk() {}, getTimestampOffset: () => 0, changeType: async () => {},
    reset() {}, endOfStream() {}, destroy() {}, mediaElement: null, onFirstFrame: null, onError: null, onStall: null,
  };
  const catalog = new TextEncoder().encode(JSON.stringify({
    version: 1,
    initDataList: [{ id: 'header', type: 'inline', data: Buffer.from(videoInit()).toString('base64') }],
    tracks: [
      { name: 'video', namespace: namespace.join('/'), role: 'video', packaging: 'cmaf', codec: 'avc1.640028', isLive: true, initRef: 'header', bitrate: 600000 },
      { name: 'timeline', namespace: namespace.join('/'), packaging: 'mediatimeline', type: 'mediatimeline', isLive: true, mimeType: 'application/json', depends: ['video'] },
    ],
  }));
  const player = new MoqtPlayer({
    url: 'https://handover.invalid/moq', namespace, draftVersion: 18, catalogBootstrap: 'subscribe', reconnectAttempts: 0,
    connectionTimeoutMs: 5000, cmafBootstrapTimeoutMs: 0, livenessTimeoutMs: 0, disableAudio: true, autoQuality: false,
    selection: { videoTrack: { name: 'video' } },
    clock: { now: () => 1000000 },
    createConnection: () => first.client,
    createTransport: async () => peers.shift()!.start(),
    createMediaSource: () => source,
    createCmafAssembler: callbacks => new CmafAssembler(callbacks),
  });
  player.on('error', e => errors.push(e.error.message));
  vi.spyOn(Date, 'now').mockImplementation(() => wall);
  const chunk = (pts: number) => buildChunk({ trackId: 1, bmdt: BigInt(pts) * 90n,
    samples: [{ duration: 3600, size: 4, flags: SYNC_FLAGS }], mdat: Uint8Array.of(0, 0, 0, 0) });
  const timeline = (peer: typeof first, entries: Entries, object: bigint) =>
    peer.send(ref('timeline'), new TextEncoder().encode(JSON.stringify(entries)), 0n, object);
  try {
    await player.load();
    await first.accept(ref('catalog'), 100n);
    await first.send(ref('catalog'), catalog, 1n);
    await first.accept(ref('video'), 200n);
    await first.accept(ref('timeline'), 300n);
    await timeline(first, [[1000, [1, 0], W]], 0n);
    player.play();
    await first.send(ref('video'), chunk(1000), 1n, 0n);
    expect(player.stats.videoEncodeObservation).toMatchObject({ location: { groupId: '1', objectId: '0' }, encodeToReceiptMs: 75 });

    const migrating = player.migrate(next.client);
    void migrating.catch(() => {});
    await flush(256);
    await next.accept(ref('catalog'), 500n);
    await next.send(ref('catalog'), catalog, 1n);
    await next.accept(ref('video'), 600n);
    await migrating;
    await flush(256);

    // The replacement is asked for the timeline, without being told to.
    expect(next.requests.map(request => request.name)).toContain('timeline');
    await next.accept(ref('timeline'), 700n);
    await flush(256);
    // What the retired session dated is no longer current.
    expect(player.stats.videoEncodeObservation).toBeNull();

    wall = W + 2090;
    await timeline(next, [[2000, [2, 0], W + 2000]], 0n);
    await next.send(ref('video'), chunk(2000), 2n, 0n);
    await flush(256);
    expect(player.stats.videoEncodeObservation).toMatchObject({
      source: identity(ref('video')), timeline: identity(ref('timeline')),
      location: { groupId: '2', objectId: '0' }, mediaPtsMs: 2000, encodeToReceiptMs: 90,
    });
    expect(errors).toEqual([]);
    expect(next.errors).toEqual([]);
  } finally {
    await player.destroy();
    await first.close();
    await next.close();
  }
});

import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { varint } from '@openmoq/transport';
import { CmafAssembler } from '../../browser/src/cmaf-assembler.js';
import { SubtitleControl } from '../../browser/src/subtitles.js';
import { subtitleElements } from '../../browser/test-support/subtitle-elements.js';
import { audioInit, buildChunk, SYNC_FLAGS, videoInit } from '../../locmaf/test-support/cmaf.js';
import { flush } from '../../webtransport/src/testkit/loopback.js';
import type { MediaSourceLike } from './interfaces.js';
import { audioPeer } from '../test-support/audio-selection.js';
import { MoqtPlayer, WEBVTT_EVENT_TYPE, type MoqtPlayerConfig } from './index.js';

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });
const wire = () => flush(512);
const encode = (value: unknown) => new TextEncoder().encode(JSON.stringify(value));
const b64 = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64');
const video = { name: 'video', role: 'video', packaging: 'cmaf', codec: 'avc1.640028',
  bitrate: 3000000, isLive: true, initData: b64(videoInit()) };
const audio = { name: 'audio', role: 'audio', packaging: 'cmaf', codec: 'mp4a.40.2',
  bitrate: 96000, samplerate: 48000, channelConfig: '2', isLive: true, initData: b64(audioInit()) };
const dependent = { mimeType: 'application/json', isLive: true, depends: ['video'] };
const subtitles = { ...dependent, name: 'subtitles.op47', packaging: 'eventtimeline', role: 'subtitle',
  lang: 'nl', eventType: WEBVTT_EVENT_TYPE };
const sap = { ...dependent, name: 'sap', packaging: 'eventtimeline', eventType: 'org.ietf.moq.cmsf.sap' };
const timeline = { ...dependent, name: 'time', packaging: 'mediatimeline' };
type Track = { name: string } & Record<string, unknown>;
const av = [video, audio, subtitles, sap, timeline];
const ns = ['live', 'return'];
const fixture = async (tracks: Track[] = [video], config: Partial<MoqtPlayerConfig> = {}, next?: ReturnType<typeof audioPeer>, initialVideoTime = 90000) => {
  const peer = audioPeer(22);
  const errors: string[] = [], updates: string[][] = [], media: string[] = [], restarts: string[] = [];
  let namespaceId: bigint | undefined, alias = 0n;
  const aliases = new Map<bigint, bigint>();
  const connections = [peer, ...(next ? [next] : [])], transports = [...connections];
  const appended: string[] = [], retypes: string[][] = [];
  peer.server.onSubscribeNamespace = id => { namespaceId = id; };
  const player = new MoqtPlayer({
    url: 'https://loopback.invalid', namespace: ns, draftVersion: 22, autoQuality: false,
    publisherWaitMs: 20000, livenessTimeoutMs: 30000, livenessRestartBackoffMs: 5,
    createConnection: () => connections.shift()!.client, createTransport: async () => transports.shift()!.start(),
    createCmafAssembler: cb => new CmafAssembler(cb), createMediaSource: (): MediaSourceLike => ({
      attached: true, initialize: () => true, appendChunk(kind) { appended.push(kind); if (kind === 'video') this.onFirstFrame?.(); }, getTimestampOffset: () => 0, changeType: async (role, codec) => { retypes.push([role, codec]); },
      reset() {}, endOfStream() {}, destroy() {}, mediaElement: null,
      onFirstFrame: null, onError: null, onStall: null, onStallRecovered: null,
    }), ...config,
  });
  player.on('error', e => { errors.push(e.error.message); });
  player.on('media_object', e => { media.push(e.mediaType); });
  player.on('catalog_updated', e => { updates.push(e.catalog.tracks.map(t => t.name)); });
  player.on('recovery_action', e => { if (e.action.type === 'track_restart') restarts.push(e.action.mediaType); });
  const requests = (name: string) => peer.requests.filter(r => r.name === name);
  const current = (name: string) => {
    const req = requests(name).at(-1);
    if (!req) throw new Error('No subscription for ' + name);
    return req.id;
  };
  const accept = async (name: string, reuse?: bigint) => {
    const id = current(name), chosen = reuse ?? ++alias;
    aliases.set(id, chosen);
    await peer.server.acceptSubscribe(id, chosen); await wire();
  };
  const send = async (name: string, group: bigint, data: Uint8Array) => {
    const stream = await peer.server.openSubgroup(aliases.get(current(name))!, group, 0n);
    await peer.server.sendObject(stream, 0n, data); await peer.server.closeSubgroup(stream); await wire();
  };
  const snapshot = (next = tracks, group = 0n) => send('catalog', group, encode({ version: 'draft-02', tracks: next }));
  const frame = (name: 'video' | 'audio' | 'low', group: bigint, bmdt: number) => send(name, group, buildChunk({
    trackId: name === 'audio' ? 2 : 1, bmdt, samples: [{ size: 4, duration: 3000, flags: SYNC_FLAGS }],
  }));
  const done = async (name: string, status = 0n) => { await peer.server.publishDone(current(name), varint(status), ''); await wire(); };
  const withdraw = async () => { await peer.server.sendNamespaceDone(namespaceId!, []); await wire(); };
  const announce = async () => { await peer.server.sendNamespace(namespaceId!, []); await wire(); };
  const returned = async () => { await withdraw(); await announce(); };
  const close = async () => { await player.destroy(); await peer.close(); };
  try {
    await player.load(); await wire();
    await peer.server.acceptSubscribeNamespace(namespaceId!); await announce();
    await accept('catalog'); await snapshot();
    for (const r of peer.requests.slice(1)) await accept(r.name);
    expect(player.state, errors.join(' | ')).not.toBe('error');
    player.play();
    await frame('video', 50n, initialVideoTime);
    if (requests('audio').length) await frame('audio', 50n, 48000);
    expect(player.state).toBe('playing');
  } catch (error) { await close(); throw error; }
  return { peer, player, media, appended, retypes, restarts, errors, updates, requests, current, accept, send, snapshot, frame, done,
    withdraw, announce, returned, close };
};

it.each([0, 90000])('restores ended media and dependent tracks once, without pages from the previous clock (old tfdt=%i)', async oldTime => {
  const f = await fixture(av, {}, undefined, oldTime);
  const { created, video: element, menu } = subtitleElements();
  vi.stubGlobal('document', Object.assign(new EventTarget(), { createElement: document.createElement }));
  const control = new SubtitleControl(element as unknown as HTMLVideoElement, menu as unknown as HTMLSelectElement, f.player);
  f.player.on('event_timeline', event => control.receive(event));
  f.player.on('selection_changed', () => control.update());
  f.player.on('catalog_updated', () => control.update());
  const page = (group: bigint, text: string) => f.send(subtitles.name, group, encode([{ M: 3000, data: { start: 3000, end: 10000, text } }]));
  try {
    menu.value = f.player.subtitleTracks[0]!.key; menu.onchange!();
    await page(50n, 'Previous publication'); control.update();
    const cues = () => [...created.at(-1)!.track.cues].map(cue => cue.text);
    expect(cues()).toEqual(['Previous publication']);
    const old = f.peer.requests.map(r => r.id);
    for (const t of av) await f.done(t.name, t === video ? 0n : 2n);
    await f.returned(); await f.accept('catalog'); await f.snapshot();
    expect(f.peer.requests.slice(old.length).map(r => r.name).sort()).toEqual(['catalog', ...av.map(t => t.name)].sort());
    for (const t of av) await f.accept(t.name);
    for (const id of old) {
      expect(f.peer.client.session.getSubscription(id)?.state).not.toBe('established');
      expect(f.peer.server.session.getIncomingSubscription(id)?.state).not.toBe('established');
    }
    await page(1n, 'New publication'); // arrives before the first video proves the new origin
    await f.frame('video', 1n, 0); await f.frame('audio', 1n, 0); control.update();
    expect(cues()).toEqual(['New publication']);
    expect(f.player.selection.audio?.name).toBe('audio');
  } finally { control.dispose(); await f.close(); }
});

it('repairs only the missing video and subtitle, and leaves audio eligible for its ordinary watchdog', async () => {
  const f = await fixture(av);
  try {
    const audioId = f.current('audio'), before = f.peer.requests.length;
    await f.done('video'); await f.done(subtitles.name);
    await f.withdraw(); await f.frame('audio', 51n, 51000); await f.announce();
    await f.accept('catalog'); await f.snapshot();
    expect(f.peer.requests.slice(before).map(r => r.name).sort()).toEqual(['catalog', 'subtitles.op47', 'video']);
    expect(f.peer.client.session.getSubscription(audioId)?.state).toBe('established');
    expect(f.peer.server.session.getIncomingSubscription(audioId)?.state).toBe('established');
    await f.accept('video'); await f.accept(subtitles.name); await f.frame('video', 1n, 0);
    await f.frame('audio', 52n, 54000);
    expect(f.media.filter(role => role === 'audio')).toHaveLength(3);
    expect(f.appended.filter(role => role === 'video')).toHaveLength(2);
    expect(f.appended.filter(role => role === 'audio')).toHaveLength(3);
    await vi.advanceTimersByTimeAsync(29000); await f.frame('video', 2n, 3000);
    expect(f.restarts).toEqual([]);
    await vi.advanceTimersByTimeAsync(1100); await wire();
    expect(f.restarts).toEqual(['audio']);
  } finally { await f.close(); }
});

it('restores paused media on resume and leaves an empty replacement catalog visibly unplayable', async () => {
  const f = await fixture();
  try {
    f.player.pause();
    await f.done('video'); await f.returned(); await f.accept('catalog'); await f.snapshot();
    expect(f.requests('video')).toHaveLength(1); expect(f.player.state).toBe('paused');
    f.player.play(); await wire();
    expect(f.requests('video')).toHaveLength(2); await f.accept('video'); await f.frame('video', 1n, 0);
    await f.done('video'); await f.returned(); await f.accept('catalog'); await f.snapshot([]);
    expect(f.player.state, JSON.stringify({errors:f.errors, updates:f.updates})).toBe('error'); expect(f.errors.some(s => s.includes('no playable media'))).toBe(true);
  } finally { await f.close(); }
});

it('coalesces a return during catalog recovery and restores a second complete publication independently', async () => {
  const f = await fixture();
  try {
    await f.done('video'); await f.done('catalog', 0n); // ordinary retriable catalog loss already started a candidate
    await vi.advanceTimersByTimeAsync(10001); await wire(); // Close the original catalog's terminal drain.
    expect(f.requests('catalog'), JSON.stringify(f.errors)).toHaveLength(2);
    await f.returned(); await f.returned(); expect(f.requests('catalog')).toHaveLength(2);
    await f.accept('catalog'); await f.snapshot();
    expect(f.requests('video')).toHaveLength(2); await f.accept('video'); await f.frame('video', 1n, 0);
    await f.done('video'); await f.returned(); await f.accept('catalog'); await f.snapshot();
    expect(f.requests('video')).toHaveLength(3); await f.accept('video'); await f.frame('video', 1n, 0);
    expect(f.updates).toHaveLength(2); expect(f.media).toEqual(['video', 'video', 'video']);
  } finally { await f.close(); }
});

it('respects a refused media request across another return and keeps the 30 second fallback', async () => {
  const f = await fixture();
  try {
    await f.done('video'); await f.returned(); await f.accept('catalog'); await f.snapshot();
    const reject = f.peer.server.session.rejectSubscribe.bind(f.peer.server.session);
    const response = vi.spyOn(f.peer.server.session, 'rejectSubscribe').mockImplementation((...args) => reject(...args).map(a =>
      a.type === 'send_control' && a.message.type === 'REQUEST_ERROR'
        ? { ...a, message: { ...a.message, retryInterval: varint(1001n) } } : a));
    await f.peer.server.rejectSubscribe(f.current('video'), 4n, 'unavailable'); response.mockRestore(); await wire();
    await f.returned(); await f.accept('catalog'); await f.snapshot();
    await vi.advanceTimersByTimeAsync(29999); await wire();
    expect(f.requests('video')).toHaveLength(2); expect(f.restarts).toEqual([]);
    await vi.advanceTimersByTimeAsync(100); await wire();
    expect(f.restarts, JSON.stringify({errors:f.errors, state:f.player.state, now:performance.now()})).toEqual(['video']); expect(f.requests('video')).toHaveLength(3);
    await f.accept('video'); await f.frame('video', 1n, 0); expect(f.player.state).toBe('playing');
  } finally { await f.close(); }
});

it('waits for retirement of a live catalog before sending a replacement, including a second return during retirement', async () => {
  const f = await fixture();
  const old = f.current('catalog');
  const cancel = f.peer.client.unsubscribe.bind(f.peer.client);
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const held = vi.spyOn(f.peer.client, 'unsubscribe').mockImplementation(async id => {
    if (id === old) await gate;
    return cancel(id);
  });
  try {
    await f.done('video'); await f.returned(); await f.returned();
    expect(f.requests('catalog')).toHaveLength(1);
    expect(f.peer.server.session.getIncomingSubscription(old)?.state).toBe('established');
    release(); await wire();
    expect(f.peer.server.session.getIncomingSubscription(old)?.state).not.toBe('established');
    expect(f.requests('catalog')).toHaveLength(2);
    await f.accept('catalog'); await f.snapshot(); expect(f.requests('video')).toHaveLength(2);
  } finally { release(); held.mockRestore(); await f.close(); }
});

it.each([true, false])('lets a pending quality switch settle before recovering a missing output (accepted=%s)', async accepted => {
  const f = await fixture([{ ...video, altGroup: 1 }, { ...video, name: 'low', altGroup: 1, bitrate: 300000 }],
    { startLevel: 0, selection: { videoAltGroup: 1 }, autoQuality: true });
  try {
    const switching = f.player.selectVideoTrack('low', 'bandwidth', 'downshift').then(() => true, () => false);
    await wire(); expect(f.requests('low')).toHaveLength(1);
    await f.done('video'); await f.returned(); await f.accept('catalog'); await f.snapshot();
    expect(f.requests('low')).toHaveLength(1); expect(f.requests('video')).toHaveLength(1);
    if (accepted) { await f.accept('low'); await f.frame('low', 51n, 93000); }
    else { await f.peer.server.rejectSubscribe(f.current('low'), 4n, 'no target'); await wire(); }
    // selectVideoTrack resolves when the request is issued. Its eventual
    // outcome is the committed selection and the subscriptions on the wire.
    await switching; await wire();
    expect(f.requests('low')).toHaveLength(1);
    if (!accepted) {
      expect(f.requests('video')).toHaveLength(2);
      await f.accept('video'); await f.frame('video', 1n, 0);
    }
    expect(f.player.selection.video?.name).toBe(accepted ? 'low' : 'video');
  } finally { await f.close(); }
});

it('gives a session GOAWAY ownership of reconnection when the old catalog cancellation is still pending', async () => {
  const next = audioPeer(22);
  const f = await fixture([video], { catalogBootstrap: 'subscribe' }, next);
  const old = f.current('catalog'), cancel = f.peer.client.unsubscribe.bind(f.peer.client);
  let release!: () => void;
  const gate = new Promise<void>(r => { release = r; });
  const held = vi.spyOn(f.peer.client, 'unsubscribe').mockImplementation(async id => {
    if (id === old) await gate;
    return cancel(id);
  });
  try {
    await f.returned(); expect(f.requests('catalog')).toHaveLength(1);
    await f.peer.goaway('https://loopback.invalid/new'); await wire();
    const ref = (name: string) => ({ name, namespace: ns });
    await next.accept(ref('catalog'), 1n);
    await next.send(ref('catalog'), encode({ version: 'draft-02', tracks: [video] }), 1n);
    await next.accept(ref('video'), 2n); await wire();
    release(); await wire();
    expect(f.peer.requests.map(r => r.name)).toEqual(['catalog', 'video']);
    expect(next.requests.map(r => r.name)).toEqual(['catalog', 'video']);
    await next.send(ref('video'), buildChunk({ bmdt: 0, samples: [{ size: 4, duration: 3000, flags: SYNC_FLAGS }] }), 1n);
    expect(f.media).toEqual(['video', 'video']); expect(f.player.state).toBe('playing');
  } finally { release(); held.mockRestore(); await f.close(); await next.close(); }
});

it('falls back to the startup selection when a pinned track is renamed', async () => {
  const f = await fixture([video], { selection: { videoTrack: { name: video.name } } });
  try {
    await f.done('video'); await f.returned(); await f.accept('catalog');
    await f.snapshot([{ ...video, name: 'new-video' }]); await f.accept('new-video');
    expect(f.player.selection.video).toEqual({ name: 'new-video', namespaceFields: ns });
    expect(f.requests('video')).toHaveLength(1); expect(f.requests('new-video')).toHaveLength(1);
  } finally { await f.close(); }
});

it('preserves a still-open auxiliary route even when both primary outputs have ended', async () => {
  const f = await fixture(av);
  try {
    const start = f.peer.requests.length, captions = f.current(subtitles.name);
    await f.done('video'); await f.done('audio'); await f.returned(); await f.accept('catalog'); await f.snapshot();
    expect(f.peer.requests.slice(start).map(r => r.name).sort()).toEqual(['audio', 'catalog', 'video']);
    expect(f.peer.server.session.getIncomingSubscription(captions)?.state).toBe('established');
    await f.accept('video'); await f.accept('audio'); await f.frame('video', 1n, 0); await f.frame('audio', 1n, 0);
    expect(f.appended.filter(role => role === 'video')).toHaveLength(2);
    expect(f.appended.filter(role => role === 'audio')).toHaveLength(2);
  } finally { await f.close(); }
});

it('reconfigures the returned video codec independently while accepted audio continues', async () => {
  const f = await fixture([video, audio]);
  try {
    const start = f.peer.requests.length, audioId = f.current('audio');
    await f.done('video'); await f.returned(); await f.accept('catalog');
    const changed = { ...video, codec: 'avc1.4d001f' };
    await f.snapshot([changed, audio]); await f.accept('video'); await f.frame('video', 1n, 0);
    await f.frame('audio', 51n, 51000);
    expect(f.retypes).toEqual([['video', changed.codec]]);
    expect(f.appended.slice(-2)).toEqual(['video', 'audio']);
    expect(f.peer.requests.slice(start).map(r => r.name)).toEqual(['catalog', 'video']);
    expect(f.peer.server.session.getIncomingSubscription(audioId)?.state).toBe('established');
  } finally { await f.close(); }
});

it('honours the catalog Retry Interval on another return and keeps the selected media watchdog armed', async () => {
  const f = await fixture();
  try {
    await f.done('video'); await f.returned();
    const reject = f.peer.server.session.rejectSubscribe.bind(f.peer.server.session);
    const response = vi.spyOn(f.peer.server.session, 'rejectSubscribe').mockImplementation((...args) => reject(...args).map(a =>
      a.type === 'send_control' && a.message.type === 'REQUEST_ERROR'
        ? { ...a, message: { ...a.message, retryInterval: varint(60001n) } } : a));
    await f.peer.server.rejectSubscribe(f.current('catalog'), 4n, 'return later'); response.mockRestore(); await wire();
    await f.returned(); expect(f.requests('catalog')).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(29999); expect(f.requests('video')).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(100); await wire();
    expect(f.restarts).toEqual(['video']); expect(f.requests('video')).toHaveLength(2);
    await f.accept('video'); await f.frame('video', 51n, 93000); expect(f.player.state).toBe('playing');
  } finally { await f.close(); }
});

it('does not duplicate a timeline request still preparing when another snapshot arrives', async () => {
  const f = await fixture(av);
  const original = f.peer.client.subscribe.bind(f.peer.client);
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  let held = false;
  const wait = vi.spyOn(f.peer.client, 'subscribe').mockImplementation(async (fields, name, options) => {
    if (!held && new TextDecoder().decode(name) === timeline.name) { held = true; await gate; }
    return original(fields, name, options);
  });
  try {
    await f.done(timeline.name); await f.returned(); await f.accept('catalog'); await f.snapshot();
    expect(held).toBe(true); expect(f.requests(timeline.name)).toHaveLength(1);
    await f.returned(); await f.accept('catalog'); await f.snapshot();
    release(); await wire();
    expect(f.requests(timeline.name)).toHaveLength(2); await f.accept(timeline.name);
    expect(f.requests(video.name)).toHaveLength(1); expect(f.requests(audio.name)).toHaveLength(1);
    expect(f.player.state).toBe('playing');
  } finally { release(); wait.mockRestore(); await f.close(); }
});

it('applies a changed video declaration on a surviving subscription without duplicating media', async () => {
  const f = await fixture([video, audio]);
  try {
    const start = f.peer.requests.length;
    await f.returned(); await f.accept('catalog');
    await f.snapshot([{ ...video, codec: 'avc1.4d001f' }, audio]);
    expect(f.retypes).toEqual([['video', 'avc1.4d001f']]);
    expect(f.peer.requests.slice(start).map(r => r.name)).toEqual(['catalog']);
    await f.frame('video', 51n, 93000); await f.frame('audio', 51n, 51000);
    expect(f.appended.slice(-2)).toEqual(['video', 'audio']);
  } finally { await f.close(); }
});

it('accepts reused catalog and video aliases once the previous terminal drain has completed', async () => {
  const f = await fixture();
  try {
    await f.done('catalog', 2n); await f.done('video', 2n);
    // The SDK retains the old catalog streams across DONE. A relay must
    // use a fresh alias for an immediate return during that drain.
    await vi.advanceTimersByTimeAsync(10001); await wire(); await f.returned();
    await f.accept('catalog', 1n);
    expect(f.peer.client.session.getSubscription(f.current('catalog'))?.state, JSON.stringify({ errors: f.errors,
      server: f.peer.server.session.getIncomingSubscription(f.current('catalog'))?.state, stopped: f.peer.stopped.map(String) })).toBe('established');
    await f.snapshot();
    expect(f.requests('video')).toHaveLength(2); await f.accept('video', 2n); await f.frame('video', 0n, 0);
    expect(f.appended).toEqual(['video', 'video']); expect(f.updates).toHaveLength(1);
  } finally { await f.close(); }
});

it('retains the SDK guard on an immediate alias reuse and can recover a later return with a fresh alias', async () => {
  const f = await fixture();
  try {
    await f.done('catalog', 2n); await f.done('video'); await f.returned();
    await f.accept('catalog', 1n);
    expect(f.errors.some(s => s.includes('track alias 1 is still guarded'))).toBe(true);
    expect(f.peer.client.session.getSubscription(f.current('catalog'))).toBeUndefined();
    await f.returned(); await f.accept('catalog'); await f.snapshot();
    expect(f.requests('video')).toHaveLength(2); await f.accept('video'); await f.frame('video', 1n, 0);
    expect(f.appended).toEqual(['video', 'video']); expect(f.updates).toHaveLength(1);
  } finally { await f.close(); }
});

it('restarts a subscription the relay left open but silent across a return, without waiting for the watchdog', async () => {
  const f = await fixture([video, audio]);
  try {
    const before = f.peer.requests.length;
    await vi.advanceTimersByTimeAsync(10); // the last objects are older than the withdrawal
    await f.returned(); // no PUBLISH_DONE: both media subscriptions stay established
    await f.frame('audio', 51n, 51000); // audio is still fed; video is not
    await f.accept('catalog'); await f.snapshot();
    await wire();
    expect(f.restarts, JSON.stringify(f.errors)).toEqual(['video']);
    expect(f.peer.requests.slice(before).map(r => r.name).filter(name => name === 'audio')).toEqual([]);
    expect(f.player.state).toBe('playing');
  } finally { await f.close(); }
});

it('keeps playing media when the catalog request after a return is refused', async () => {
  const f = await fixture();
  try {
    // The last object is older than the withdrawal, as it is for any track between
    // two objects: with no fresh catalog to judge by, the video is restarted once.
    await vi.advanceTimersByTimeAsync(10);
    await f.returned(); // media keeps running; only the catalog subscription is replaced
    expect(f.requests('catalog')).toHaveLength(2);
    await f.peer.server.rejectSubscribe(f.current('catalog'), 4n, 'unavailable'); await wire();
    expect(f.errors).toEqual(['catalog recovery failed (candidate catalog subscription refused) — active catalog retained, updates stopped']);
    expect(f.restarts).toEqual(['video']); expect(f.requests('video')).toHaveLength(2);
    await f.accept('video'); await f.frame('video', 51n, 93000);
    expect(f.player.state, JSON.stringify(f.errors)).toBe('playing');
    expect(f.media).toEqual(['video', 'video']);
    // The refusal carried no Retry Interval, so another return does not ask again:
    // the old catalog subscription is gone and updates stay stopped on this session.
    await f.returned();
    expect(f.requests('catalog')).toHaveLength(2);
    await f.frame('video', 52n, 96000);
    expect(f.player.state).toBe('playing');
    expect(f.media).toEqual(['video', 'video', 'video']);
  } finally { await f.close(); }
});

it('leaves a track alone that delivered between the withdrawal and a refused catalog request', async () => {
  const f = await fixture();
  try {
    await vi.advanceTimersByTimeAsync(10);
    await f.withdraw(); await vi.advanceTimersByTimeAsync(10); await f.frame('video', 51n, 93000); await f.announce();
    await f.peer.server.rejectSubscribe(f.current('catalog'), 4n, 'unavailable'); await wire();
    expect(f.restarts).toEqual([]); expect(f.requests('video')).toHaveLength(1);
    expect(f.player.state).toBe('playing');
  } finally { await f.close(); }
});

it('asks again when the relay ends the replacement of a silent survivor before any media', async () => {
  const f = await fixture([video], { livenessTimeoutMs: 10000 });
  try {
    await vi.advanceTimersByTimeAsync(10);
    await f.returned(); await f.accept('catalog'); await f.snapshot();
    expect(f.restarts).toEqual(['video']); expect(f.requests('video')).toHaveLength(2);
    await f.accept('video'); await f.done('video'); // bound to the publication that is ending
    await vi.advanceTimersByTimeAsync(11000); await wire();
    expect(f.requests('video'), JSON.stringify(f.errors)).toHaveLength(3);
    expect(f.player.state).not.toBe('error');
    await f.accept('video'); await f.frame('video', 1n, 0);
    expect(f.player.state).toBe('playing'); expect(f.errors).toEqual([]);
  } finally { await f.close(); }
});

it('waits for the publisher when the replacement of a silent survivor is refused as not existing', async () => {
  const f = await fixture();
  try {
    await vi.advanceTimersByTimeAsync(10);
    await f.returned(); await f.accept('catalog'); await f.snapshot();
    expect(f.restarts).toEqual(['video']); expect(f.requests('video')).toHaveLength(2);
    await f.peer.server.rejectSubscribe(f.current('video'), 0x10n, 'does not exist'); await wire();
    await vi.advanceTimersByTimeAsync(5000); await wire();
    expect(f.player.state, JSON.stringify(f.errors)).toBe('playing');
    expect(f.errors).toEqual(['Track "video" refused: does not exist (code=0x10)']); // reported, not fatal
  } finally { await f.close(); }
});

it('repairs a survivor whose end arrives as a completed track, once its delivery has drained', async () => {
  const f = await fixture([video, audio]);
  try {
    await f.withdraw(); await f.frame('video', 51n, 93000); await f.frame('audio', 51n, 51000); await f.announce();
    await f.accept('catalog'); await f.snapshot();
    expect(f.requests('audio')).toHaveLength(1);
    await f.done('audio', 2n); // TRACK_ENDED: retired only after the terminal drain
    await vi.advanceTimersByTimeAsync(10001); await wire();
    expect(f.requests('audio'), JSON.stringify(f.errors)).toHaveLength(2);
    expect(f.requests('video')).toHaveLength(1);
  } finally { await f.close(); }
});

it('repairs a track the relay ends only after the return was reconciled, and treats a later end of the new request as an ordinary one', async () => {
  const f = await fixture([video, audio]);
  try {
    await f.withdraw(); await f.frame('video', 51n, 93000); await f.frame('audio', 51n, 51000); await f.announce();
    await f.accept('catalog'); await f.snapshot();
    expect(f.requests('video')).toHaveLength(1); expect(f.restarts).toEqual([]); // both still delivered: kept
    await f.done('video'); // the previous publication ends late
    expect(f.requests('video'), JSON.stringify(f.errors)).toHaveLength(2);
    expect(f.requests('audio')).toHaveLength(1);
    await f.accept('video'); await f.frame('video', 1n, 0);
    expect(f.player.state).toBe('playing');
    await f.done('video'); // a relay that keeps ending it is left to the watchdog
    expect(f.requests('video')).toHaveLength(2);
  } finally { await f.close(); }
});

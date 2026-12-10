import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { MoqtConnection } from '@openmoq/webtransport';
import { varint } from '@openmoq/transport';
import { createLoopback, flush } from '../../webtransport/src/testkit/loopback.js';
import { CmafAssembler } from '../../browser/src/cmaf-assembler.js';
import { SYNC_FLAGS, buildChunk, videoInit } from '../../locmaf/test-support/cmaf.js';
import { MoqtPlayer } from './player.js';

beforeEach(() => vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] }));
afterEach(() => vi.useRealTimers());
const enc = new TextEncoder(), dec = new TextDecoder();
const cases = [
  'codec-and-format', 'identical', 'width-only', 'format-same-codec', 'renamed',
  'init-only', 'init-only-change-type', 'msf01-codec-change', 'catalog-still-open',
] as const;
type Scenario = typeof cases[number];
function snapshot(test: Scenario, returned: boolean) {
  const track = { name: 'video-main', role: 'video', packaging: 'cmaf', isLive: true,
    width: 1920, height: 1080, framerate: 25, bitrate: 3500000, codec: 'avc3.640028',
    initData: Buffer.from(videoInit()).toString('base64') };
  if (returned) {
    if (['codec-and-format', 'format-same-codec', 'catalog-still-open'].includes(test)) {
      Object.assign(track, { width: 1280, height: 720, framerate: 50 });
    }
    if (['codec-and-format', 'msf01-codec-change', 'catalog-still-open'].includes(test)) track.codec = 'avc3.640020';
    if (test === 'width-only') track.width = 1280;
    if (test === 'renamed') track.name = 'video-replacement';
    if (test.startsWith('init-only')) {
      // Append a valid, empty ISO BMFF free-space box. The init bytes change without a codec change.
      track.initData = Buffer.concat([videoInit(), Uint8Array.of(0,0,0,8,0x66,0x72,0x65,0x65)]).toString('base64');
    }
  }
  return enc.encode(JSON.stringify({version: test === 'msf01-codec-change' ? 'draft-01' : 'draft-02', tracks: [track]}));
}

it.each(cases)('restores selected video with one live catalog on return (%s)', async (test) => {
  const {a,b} = createLoopback(), client = new MoqtConnection(22), server = new MoqtConnection(22, {role:'server'});
  const req: {id:bigint,name:string}[] = [], watches:bigint[] = [], objects:number[] = [];
  const adopted: {draft02:boolean,name:string,width:number | undefined,codec:string | undefined}[] = [];
  let oldOnServer: string | null = null, oldOnClient: string | null = null;
  server.onSubscribe = (id, _ns, bytes) => {
    const name = dec.decode(bytes);
    if (name === 'catalog' && req.length > 0) {
      oldOnServer = server.session.getIncomingSubscription(req[0]!.id)?.state ?? 'absent';
      oldOnClient = client.session.getSubscription(req[0]!.id)?.state ?? 'absent';
    }
    req.push({id,name});
  };
  server.onSubscribeNamespace = id => { watches.push(id); };
  let changeTypeCalls = 0;
  const out = {...(test === 'init-only-change-type' ? {changeType:async () => { changeTypeCalls++; }} : {}),
    initialize:()=>true,appendChunk(){},reset(){},endOfStream(){},destroy(){},mediaElement:null,
    currentTime:0,duration:0,bufferedAhead:0,playbackRate:1,onFirstFrame:null,onError:null,onStall:null,onStallRecovered:null};
  const player = new MoqtPlayer({url:'https://loopback.invalid',namespace:['pr136','fysiek'],draftVersion:22,
    publisherWaitMs:20000,catalogBootstrap:'auto',disableAudio:true,autoQuality:false,
    createConnection:()=>client, createTransport:async()=>{void server.connect(b).catch(()=>{});return a;},
    createMediaSource:()=>out,
    createCmafAssembler:cb => new CmafAssembler(cb),
  });
  player.on('media_object', e => { if(e.mediaType === 'video') objects.push(1); });
  player.on('catalog_updated', e => { const t = e.catalog.tracks[0]!;
    adopted.push({draft02:e.catalog.msfDraft==='draft-02',name:t.name,width:t.width,codec:t.codec}); });
  const flushWire = () => flush(512);
  const chunk = (bmdt: number) => buildChunk({bmdt,samples:[{duration:3000,size:4,flags:SYNC_FLAGS}]});
  async function send(alias:bigint, group:bigint, bytes:Uint8Array) {
    const s = await server.openSubgroup(alias,group,0n,{publisherPriority:128});
    await server.sendObject(s,0n,bytes); await server.closeSubgroup(s); await flushWire();
  }
  try {
    await player.load(); await flushWire();
    await server.acceptSubscribeNamespace(watches[0]!); await server.sendNamespace(watches[0]!,[]); await flushWire();
    expect(req.map(r=>r.name)).toEqual(['catalog']);
    await server.acceptSubscribe(req[0]!.id,100n); await flushWire(); await send(100n,0n,snapshot(test,false));
    expect(req.map(r=>r.name)).toEqual(['catalog','video-main']);
    await server.acceptSubscribe(req[1]!.id,200n); await flushWire(); player.play();
    await send(200n,1n,chunk(0)); expect(objects.length).toBe(1);
    // Return on the same connection. No real-time watchdog ticks or connection replacement.
    if (test !== 'catalog-still-open') { await server.publishDone(req[0]!.id,varint(2n),''); await flushWire(); }
    await server.publishDone(req[1]!.id,varint(0n),'internal error'); await flushWire();
    await server.sendNamespaceDone(watches[0]!,[]); await flushWire();
    expect(req).toHaveLength(2);
    const before = req.length;
    await server.sendNamespace(watches[0]!,[]); await flushWire();
    const cat = req.slice(before).find(r=>r.name==='catalog');
    if (cat) { await server.acceptSubscribe(cat.id,300n); await flushWire(); }
    // A solution reusing the catalog feed can also consume this fresh snapshot.
    await send(cat ? 300n : 100n,2n,snapshot(test,true));
    const selected = test === 'renamed' ? 'video-replacement' : 'video-main';
    const video = req.slice(before).filter(r=>r.name===selected);
    if (video.length) { await server.acceptSubscribe(video[0]!.id,400n); await flushWire(); await send(400n,3n,chunk(3000)); }
    const result = {test,wireCatalogVersion:test === 'msf01-codec-change' ? 'draft-01' : 'draft-02',
      supportsChangeType:typeof out.changeType==='function',changeTypeCalls,afterReturn:req.slice(before).map(r=>r.name),oldCatalogAtNewRequest:{client:oldOnClient,server:oldOnServer},
      snapshots:adopted,player:player.state,videoObjectsBefore:1,videoObjectsAfter:objects.length-1,
      catalogsEstablishedAtEnd: req.filter(r=>r.name==='catalog' && server.session.getIncomingSubscription(r.id)?.state==='established').length};
    console.log('REVIEW_WIRE ' + JSON.stringify(result));
    expect(adopted).toHaveLength(1);
    expect(oldOnClient).not.toBe('established');
    expect(result.player).toBe('playing');
    expect(adopted[0]!.name).toBe(selected);
    expect(req.filter(r => r.name === 'catalog' && client.session.getSubscription(r.id)?.state === 'established')).toHaveLength(1);
    expect(oldOnServer).not.toBe('established');
    expect(result.catalogsEstablishedAtEnd).toBe(1);
    expect(video).toHaveLength(1);
    expect(objects).toHaveLength(2);
  } finally { await player.destroy(); await client.close(); await server.close(); }
});

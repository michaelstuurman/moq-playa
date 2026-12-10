import { expect, it } from 'vitest';
import { audioPeer } from '../test-support/audio-selection.js';
import { flush } from '../../webtransport/src/testkit/loopback.js';
import { videoInit } from '../../locmaf/test-support/cmaf.js';
import { CmafAssembler } from '../../browser/src/cmaf-assembler.js';
import { MoqtPlayer, WEBVTT_EVENT_TYPE } from './index.js';
import type { MediaSourceLike } from './interfaces.js';

it.each([18,22] as const)('renews the selected WebVTT timeline after each session move on draft %i', async draft => {
  const ns=['live','text'], ref=(name:string)=>({namespace:ns,name});
  const peers=[audioPeer(draft),audioPeer(draft),audioPeer(draft)], queue=[...peers];
  const enc=new TextEncoder();
  const catalog=enc.encode(JSON.stringify({
    version: draft===22?'draft-02':1,
    initDataList:[{id:'init',type:'inline',data:Buffer.from(videoInit()).toString('base64')}],
    tracks:[
      {name:'video',role:'video',altGroup:1,packaging:'cmaf',codec:'avc1.640028',isLive:true,initRef:'init',bitrate:600000},
      {name:'alternate',role:'video',altGroup:1,packaging:'cmaf',codec:'avc1.640028',isLive:true,initRef:'init',bitrate:300000},
      {name:'other.captions',role:'subtitle',packaging:'eventtimeline',eventType:WEBVTT_EVENT_TYPE,lang:'en',
        isLive:true,mimeType:'application/json',depends:['alternate']},
      {name:'subtitles.op47',role:'subtitle',packaging:'eventtimeline',eventType:WEBVTT_EVENT_TYPE,lang:'nl',
        isLive:true,mimeType:'application/json',depends:['video']},
    ],
  }));
  const src:MediaSourceLike={attached:true,initialize:()=>true,appendChunk(){},getTimestampOffset:()=>0,changeType:async()=>{},
    reset(){},endOfStream(){},destroy(){},mediaElement:null,onFirstFrame:null,onError:null,onStall:null};
  const p=new MoqtPlayer({
    url:'https://handover.invalid/moq',namespace:ns,draftVersion:draft,catalogBootstrap:'subscribe',reconnectAttempts:0,
    connectionTimeoutMs:5000,cmafBootstrapTimeoutMs:0,livenessTimeoutMs:0,disableAudio:true,autoQuality:false,
    selection:{videoTrack:{name:'video'}},createConnection:()=>peers[0]!.client,createTransport:async()=>queue.shift()!.start(),
    createMediaSource:()=>src,createCmafAssembler:cb=>new CmafAssembler(cb),
  });
  const emitted:string[]=[], keys=new Set<string|undefined>();
  p.on('event_timeline',e=>{if(e.eventType===WEBVTT_EVENT_TYPE){keys.add(e.trackKey);emitted.push((e.records[0]!.data as {text:string}).text);}});
  try{
    await p.load();
    for(let i=0;i<peers.length;i++){
      const peer=peers[i]!, moving=i===0?undefined:p.migrate(peer.client);
      void moving?.catch(()=>{});await flush(256);
      await peer.accept(ref('catalog'),100n);await peer.send(ref('catalog'),catalog,1n);await peer.accept(ref('video'),200n);
      await moving;await flush(256);
      expect(peer.requests.some(r=>r.name==='other.captions')).toBe(false);
      expect(peer.requests.filter(r=>r.name==='subtitles.op47'), 'one subtitle subscription on session '+i).toHaveLength(1);
      await peer.accept(ref('subtitles.op47'),300n);
      const start=i*1000,text='page '+i, rec={ [draft===22?'M':'m']:start, data:{start,end:start+160,text} };
      await peer.send(ref('subtitles.op47'),enc.encode(JSON.stringify([rec])),BigInt(i+1));
      expect(emitted.at(-1)).toBe(text);
    }
    expect(emitted).toEqual(['page 0','page 1','page 2']);expect(keys.size).toBe(1);expect(keys.has(undefined)).toBe(false);
    expect(peers.flatMap(peer=>peer.errors)).toEqual([]);
  }finally{await p.destroy();for(const peer of peers)await peer.close();}
});

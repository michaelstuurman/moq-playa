import { expect, it } from 'vitest';
import { MoqtConnection } from '@openmoq/webtransport';
import { parseMsfCatalog } from '@openmoq/msf';
import { createLoopback, flush } from '../../webtransport/src/testkit/loopback.js';
import { MoqtPlayer, SubtitleCues, WEBVTT_EVENT_TYPE } from './index.js';

it('subscribes to the Dutch track associated with the selected video and routes a late join snapshot',async()=>{
  const {a,b}=createLoopback();
  const client=new MoqtConnection(22), server=new MoqtConnection(22,{role:'server'});
  const requests:{id:bigint;name:string}[]=[];
  server.onSubscribe=(id,_ns,name)=>{requests.push({id,name:new TextDecoder().decode(name)});};
  const video={name:'av1-1080p',packaging:'cmaf',isLive:true,role:'video',codec:'av01.0.08M.10',bitrate:3000000,framerate:50};
  const sub={name:'subtitles.op47',packaging:'eventtimeline',eventType:WEBVTT_EVENT_TYPE,role:'subtitle',mimeType:'application/json',isLive:true,lang:'nl',depends:[video.name]};
  const catalog=parseMsfCatalog(JSON.stringify({version:'draft-02',tracks:[video,sub]}),['sdi-2']);
  let serving:Promise<void>|undefined;
  const p=new MoqtPlayer({url:'https://relay.example/moq',namespace:['sdi-2'],draftVersion:22,catalog,disableAudio:true,autoQuality:false,
    createConnection:()=>client,createTransport:async()=>{serving=server.connect(b);return a;}});
  const cues=new SubtitleCues();let key:string|undefined;
  p.on('event_timeline',e=>{key=e.trackKey;cues.add(e.records);});
  try {
    await p.load();await flush(128);
    expect(requests.map(r=>r.name)).toContain(sub.name);
    for(const r of requests)await server.acceptSubscribe(r.id,r.name===sub.name?78n:77n);
    await flush(128);
    const group=await server.openSubgroup(78n,19n,0n,{publisherPriority:128});
    const rec={M:3200,data:{start:3200,end:3360,text:'Nederlands'}};
    await server.sendObject(group,0n,new TextEncoder().encode(JSON.stringify([rec])));
    await server.closeSubgroup(group);await flush(128);
    expect(cues.entries).toEqual([rec.data]);
    expect(p.subtitleTracks).toEqual([{name:sub.name,lang:'nl',key}]);
  } finally {await p.destroy();await server.close();await serving;}
});

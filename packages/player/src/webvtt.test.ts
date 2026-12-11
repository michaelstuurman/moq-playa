import { expect, it } from 'vitest';
import { parseEventTimeline } from '@openmoq/msf';
import { SubtitleCues } from './webvtt.js';

it('deduplicates independent groups and ignores malformed or non-media records', () => {
  const cues=new SubtitleCues();
  const a={M:2400,data:{start:2400,end:2560,text:'a &lt; b'}};
  const b={M:2560,data:{start:2560,end:2720,text:'c'}};
  for(const records of [[a],[a,b,{M:2720,data:{start:10,end:15,text:'bad'}},
       {T:2720,data:{start:2720,end:2800,text:'wall'}},{M:3000,data:{start:3000,end:9,text:'empty'}}]])
    cues.add(parseEventTimeline(JSON.stringify(records),'draft-02'));
  expect(cues.entries).toEqual([a.data,b.data]);
  for(let i=0;i<600;i++)cues.add([{index:{m:i},data:{start:i,end:i+1,text:'line'}}]);
  expect(cues.entries.length).toBe(256);
});

it('joins retransmitted OP-47 slices in source order without crossing a real gap or a page change', () => {
  const page = new SubtitleCues(true);
  const put = (start: number, end: number, text: string) => page.add([{index:{m:start},data:{start,end,text}}]);
  put(100,200,'A'); put(300,400,'A'); put(200,300,'A'); put(200,300,'A');
  put(410,500,'A'); put(500,600,'B'); put(600,700,'A'); put(0,100,'A');
  put(500,600,'conflicting repeat'); put(380,470,'overlap'); put(400,540,'out of order overlap');
  expect(page.entries).toEqual([
    {start:0,end:400,text:'A'}, {start:410,end:500,text:'A'}, {start:500,end:600,text:'B'}, {start:600,end:700,text:'A'},
  ]);
  for(let i=0;i<320;i++)put(1000+i*200,1100+i*200,'New');
  expect(page.entries).toHaveLength(256);
  const kept=page.entries; put(100,200,'Old'); expect(page.entries).toEqual(kept);
});

it('accepts a source-time restart in a newer OP-47 group and ignores retired groups', () => {
  const page=new SubtitleCues(true);
  const put=(group:bigint, start:number, text:string)=>page.add([{index:{m:start},data:{start,end:start+160,text}}],group);
  for(let n=0;n<256;n++)put(100n,100000+n*200,String(n));
  put(99n,1000,'late history'); expect(page.entries).toHaveLength(256);
  put(101n,1000,'new clock'); put(100n,160000,'late old clock');
  expect(page.entries).toEqual([{start:1000,end:1160,text:'new clock'}]);
});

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

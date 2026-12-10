import { afterEach, expect, it, vi } from 'vitest';
import { WEBVTT_EVENT_TYPE } from '@openmoq/player';
import { SubtitleControl } from './subtitles.js';

afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

it('attaches the chosen language, reprojects source PTS on a new placement, and removes stale cues', () => {
  vi.useFakeTimers();
  class Opt { constructor(readonly text: string, readonly value: string) {} }
  class Cue { constructor(readonly startTime: number, readonly endTime: number, readonly text: string) {} }
  class Track {
    mode = 'disabled'; cues = new Set<Cue>();
    addCue(c: Cue) { this.cues.add(c); } removeCue(c: Cue) { this.cues.delete(c); }
  }
  const created: { track: Track; remove: () => void }[] = [];
  vi.stubGlobal('Option', Opt); vi.stubGlobal('VTTCue', Cue);
  vi.stubGlobal('document', { createElement: () => { const element={track:new Track(),remove:vi.fn()};
    created.push(element);return element; } });
  vi.stubGlobal('navigator', { language: 'nl' });
  const menu = { value:'', options:[] as Opt[], selectedOptions:[] as Opt[], onchange:null as (()=>void)|null,
    replaceChildren(...opts: Opt[]) { this.options=opts; }, add(opt:Opt) { this.options.push(opt); } };
  const p = {subtitleTracks:[{key:'one',name:'subtitles.op47',lang:'nl'}],
    subtitlePlacement:{token:{},zeroSeconds:-2} as {token:object;zeroSeconds:number}|null};
  const ctl=new SubtitleControl({append:vi.fn()} as unknown as HTMLVideoElement,menu as unknown as HTMLSelectElement,p);
  try {
    expect(menu.options).toHaveLength(2); expect(created).toHaveLength(0);
    menu.value='one';menu.selectedOptions=[menu.options[1]!];menu.onchange!();
    const records=[{index:{m:3000},data:{start:3000,end:3200,text:'Nederlands'}}];
    const event={type:'event_timeline' as const,eventType:WEBVTT_EVENT_TYPE,trackKey:'one',trackName:'subtitles.op47',records};
    ctl.receive(event);ctl.receive(event);
    const cues = [...created[0]!.track.cues];
    expect(cues).toHaveLength(1); expect(cues[0]?.startTime).toBe(1);
    expect(cues[0]?.endTime).toBeCloseTo(1.2); expect(cues[0]?.text).toBe('Nederlands');
    p.subtitlePlacement=null;vi.advanceTimersByTime(110);expect(created[0]!.track.cues.size).toBe(0);
    p.subtitlePlacement={token:{},zeroSeconds:0};vi.advanceTimersByTime(110);
    expect([...created[0]!.track.cues]).toEqual([new Cue(3,3.2,'Nederlands')]);
    menu.value='';menu.onchange!();expect(created[0]!.remove).toHaveBeenCalled();expect(created[0]!.track.cues.size).toBe(0);
  } finally { ctl.dispose(); }
});

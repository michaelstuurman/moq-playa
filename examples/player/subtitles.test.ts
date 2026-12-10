import { subtitleElements } from '../../packages/browser/test-support/subtitle-elements.js';
import { afterEach, expect, it, vi } from 'vitest';
import { WEBVTT_EVENT_TYPE } from '@openmoq/player';
import { SubtitleControl } from './subtitles.js';

afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

function fixture(name = 'subtitles.op47', pageSnapshotTracks?: readonly string[]) {
  vi.useFakeTimers();
  const {created, video, menu} = subtitleElements();
  const player = { subtitleTracks: [{key: 'one', name, lang: 'nl'}],
    subtitlePlacement: { token: {}, zeroSeconds: -2 } as {token: object; zeroSeconds: number} | null };
  const pref = { key: '' };
  const make = () => new SubtitleControl(video as unknown as HTMLVideoElement, menu as unknown as HTMLSelectElement, player, pref, {pageSnapshotTracks});
  const ctl = make();
  const select = (on: boolean) => { menu.value = on ? 'one' : ''; menu.selectedOptions = [menu.options[on ? 1 : 0]!]; menu.onchange!(); };
  const send = (start: number, end: number, text: string, groupId?: bigint) => ctl.receive({ type:'event_timeline', eventType:WEBVTT_EVENT_TYPE,
    trackKey:'one', trackName:name, ...(groupId===undefined ? {} : {groupId}), records:[{index:{m:start},data:{start,end,text}}] });
  return { created, select, send, make, video, player, ctl, menu, current: () => created.at(-1)!.track };
}

it('places the chosen language on the current video timebase and clears it when placement is lost', () => {
  const f = fixture();
  try {
    expect(f.menu.options).toHaveLength(2); expect(f.created).toHaveLength(0);
    f.select(true); f.send(3000, 3200, 'Eén'); f.send(3000, 3200, 'Eén');
    expect([...f.current().cues]).toMatchObject([{startTime:1,text:'Eén'}]);
    expect([...f.current().cues][0]!.endTime).toBeCloseTo(1.2);
    f.player.subtitlePlacement = null; vi.advanceTimersByTime(110); expect(f.current().cues.size).toBe(0);
    f.player.subtitlePlacement = {token:{},zeroSeconds:0}; vi.advanceTimersByTime(110);
    expect([...f.current().cues]).toHaveLength(0);
    f.select(false); expect(f.created[0]!.remove).toHaveBeenCalled(); expect(f.current().cues.size).toBe(0);
  } finally { f.ctl.dispose(); }
});

it('survives native cue loss, repeated toggles, and a seek back without replaying expired captions on enable', () => {
  const f = fixture();
  try {
    f.video.currentTime=2.1;
    f.send(3000,3200,'Earlier'); f.send(4000,4500,'Now'); f.select(true);
    const original=f.current();
    expect([...original.cues].map(c=>c.text)).toEqual(['Now']);
    // Chromium can asynchronously reset a newly attached text track, after addCue succeeded.
    original.forgetCues(); vi.advanceTimersByTime(110);
    expect([...original.cues].map(c=>c.text)).toEqual(['Now']);
    original.forgetCues(); f.select(false);
    expect(original.mode).toBe('disabled'); expect(f.created[0]!.remove).toHaveBeenCalledTimes(1);
    f.select(true); f.send(4000,4500,'Now'); expect(f.created).toHaveLength(2);
    f.video.currentTime=2.6; vi.advanceTimersByTime(110); expect(f.current().cues.size).toBe(0);
    f.video.currentTime=1.1; f.video.dispatchEvent(new Event('seeking'));
    expect([...f.current().cues].filter(c=>c.startTime<=1.1&&c.endTime>1.1).map(c=>c.text)).toEqual(['Earlier']);
    f.current().forgetCues(); f.ctl.dispose(); expect(f.current().mode).toBe('disabled');
  } finally { f.ctl.dispose(); }
});

it('extends one native page cue over repeated short slices; clear gaps and a following page stay separate', () => {
  const f=fixture();
  try {
    f.select(true); f.send(2000,2160,'Eén'); const cue=[...f.current().cues][0]!;
    for(let i=1;i<=320;i++) {
      f.video.currentTime=i*.16;
      f.send(2000+i*160,2160+i*160,'Eén');
    }
    expect([...f.current().cues]).toEqual([cue]); expect(cue.endTime).toBeCloseTo(51.36);
    f.send(53600,54000,'Eén'); f.send(54000,55000,'Twee'); f.select(false); f.select(true);
    f.video.currentTime=51.5; vi.advanceTimersByTime(110);
    expect([...f.current().cues].filter(c=>c.startTime<=51.5&&c.endTime>51.5)).toHaveLength(0);
    f.video.currentTime=52; vi.advanceTimersByTime(110);
    expect([...f.current().cues].map(c=>c.text)).toEqual(['Twee']);
  } finally { f.ctl.dispose(); }
});

it('preserves independent overlapping native cues on a regular WebVTT track', () => {
  const f=fixture('commentary');
  try {
    f.select(true); f.send(3000,3500,'Left'); f.send(3200,3600,'Right');
    expect([...f.current().cues].map(c=>c.text)).toEqual(['Left','Right']);
  } finally { f.ctl.dispose(); }
});

it('reconnects to the same selection with a fresh native track when the catalog arrives', () => {
  const f = fixture();
  f.select(true); f.send(3000,3500,'old'); f.ctl.dispose();
  const choices = f.player.subtitleTracks; f.player.subtitleTracks = [];
  const next = f.make();
  try {
    f.player.subtitleTracks = choices; next.update();
    expect(f.menu.value).toBe('one'); expect(f.current().cues.size).toBe(0);
    next.receive({type:'event_timeline', eventType:WEBVTT_EVENT_TYPE, trackKey:'one', trackName:'subtitles.op47',
      records:[{index:{m:3000},data:{start:3000,end:3200,text:'nieuw'}}]});
    expect([...f.current().cues].map(c => c.text)).toEqual(['nieuw']);
  } finally { next.dispose(); }
});

it('retains the first new page after a full old epoch and preserves pre-placement arrivals', () => {
  const f = fixture();
  try {
    for (let i=0;i<256;i++) f.send(100000+i*200,100100+i*200,String(i));
    f.player.subtitlePlacement = {token:{},zeroSeconds:0};
    f.send(1000,1200,'new'); f.select(true);
    expect([...f.current().cues].map(c => c.text)).toEqual(['new']);
    f.player.subtitlePlacement = null; f.send(2000,2200,'pending');
    f.player.subtitlePlacement = {token:{},zeroSeconds:-1}; vi.advanceTimersByTime(110);
    expect([...f.current().cues]).toMatchObject([{startTime:1,text:'pending'}]);
    f.player.subtitlePlacement.zeroSeconds = -0.5; vi.advanceTimersByTime(110);
    expect([...f.current().cues]).toMatchObject([{startTime:1.5,text:'pending'}]);
  } finally { f.ctl.dispose(); }
});

it.each(['subtitles.op47','ordinary'])('retains a spanning and a future cue across a proved quality change (%s)', name => {
  const f=fixture(name);
  try {
    f.select(true); f.send(2400,4000,'spanning'); f.send(5000,6000,'future');
    f.video.currentTime=1;
    f.player.subtitlePlacement=null; vi.advanceTimersByTime(110);
    f.send(4100,4300,'while waiting');
    f.player.subtitlePlacement={token:{},zeroSeconds:-1.99}; vi.advanceTimersByTime(110);
    expect([...f.current().cues].map(c=>c.text).sort()).toEqual(['future','spanning','while waiting']);
    expect([...f.current().cues].find(c=>c.text==='spanning')?.startTime).toBeCloseTo(.41);
  } finally {f.ctl.dispose();}
});

it('accepts two publisher restarts inside the retained page times with decreasing group numbers', () => {
  const f = fixture();
  try {
    f.select(true);
    for (let i=0; i<256; i++) f.send(3000+i*200, 3100+i*200, String(i), BigInt(100+i));
    for (const [zero, group, text] of [[-1, 7n, 'first'], [0, 1n, 'second']] as const) {
      f.player.subtitlePlacement = null;
      f.send(3200, 3300, text, group);
      expect(f.current().cues.size).toBe(0);
      f.player.subtitlePlacement = {token:{}, zeroSeconds:zero};
      f.ctl.update();
      expect([...f.current().cues]).toMatchObject([{text, startTime:3.2+zero}]);
    }
  } finally { f.ctl.dispose(); }
});

it('keeps the active native cue when an earlier fragment completes a renamed page', () => {
  const f = fixture('teletext.888', ['teletext.888']);
  try {
    f.select(true); f.video.currentTime=1.3;
    f.send(3200,3500,'pagina'); const active = [...f.current().cues][0]!;
    f.send(3600,3900,'pagina');
    f.send(3000,3200,'pagina');
    expect([...f.current().cues]).toContain(active);
    expect(active.startTime).toBe(1);
    f.send(3500,3600,'pagina');
    expect([...f.current().cues]).toEqual([active]);
    expect(active.endTime).toBeCloseTo(1.9);
  } finally { f.ctl.dispose(); }
});

it('can disable whole-page interpretation for a track with the conventional name', () => {
  const f = fixture('subtitles.op47', []);
  try {
    f.select(true); f.send(3000,3400,'first'); f.send(3100,3500,'second');
    expect([...f.current().cues].map(c=>c.text)).toEqual(['first','second']);
  } finally { f.ctl.dispose(); }
});

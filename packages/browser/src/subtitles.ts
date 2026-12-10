import { SubtitleCues, WEBVTT_EVENT_TYPE, type MoqtPlayer, type PlayerEventMap } from '@openmoq/player';

export interface SubtitleControlOptions {
  /** Tracks carrying snapshots of a whole page. An empty list disables joining. */
  pageSnapshotTracks?: readonly string[] | undefined;
}

/** A native, removable text track, so the browser schedules cues on video time
 * and preserves them in fullscreen. One controller owns one playback session. */
export class SubtitleControl {
  private tracks = new Map<string, SubtitleCues>();
  private element: HTMLTrackElement | null = null;
  private active = '';
  private zero = NaN;
  private pending = new Map<string, SubtitleCues>();
  private publication: object | undefined;
  private lastPlacement: { token: object; zeroSeconds: number } | null = null;
  private installed = new Map<string, VTTCue>();
  private menuState = '';
  private timer: ReturnType<typeof setInterval> | undefined;
  private disposed = false;
  private readonly refresh = () => this.render();
  constructor(private readonly video: HTMLVideoElement, private readonly menu: HTMLSelectElement,
              private readonly player: Pick<MoqtPlayer, 'subtitleTracks' | 'subtitlePlacement'> & Partial<Pick<MoqtPlayer, 'subtitleGeneration'>>,
              private readonly preference: {key: string} = {key: ''},
              private readonly options: SubtitleControlOptions = {}) {
    menu.onchange = () => { this.preference.key = this.menu.value; this.update(); };
    video.addEventListener('seeking', this.refresh);
    this.timer = setInterval(() => { if(this.menu.value) this.render(); }, 100);
    this.update();
  }
  receive(event: PlayerEventMap['event_timeline']): void {
    if (this.disposed || event.eventType !== WEBVTT_EVENT_TYPE || !event.trackKey) return;
    const stores = this.checkPlacement() ? this.tracks : this.pending;
    let store = stores.get(event.trackKey);
    if (!store) {
      const source = this.player.subtitleTracks.find(t => t.key === event.trackKey);
      if (!source || stores.size >= 16) return;
      stores.set(event.trackKey, store = new SubtitleCues((this.options.pageSnapshotTracks ?? ['subtitles.op47']).includes(source.name)));
    }
    store.add(event.records, event.groupId);
    if(event.trackKey === this.active) this.render();
  }
  update(): void {
    if (this.disposed) return;
    const choices = this.player.subtitleTracks;
    const signature = JSON.stringify(choices);
    if (signature !== this.menuState) {
      this.menuState = signature;
      const allowed = new Set(choices.map(t => t.key));
      for (const stores of [this.tracks, this.pending])
        for (const key of stores.keys()) if (!allowed.has(key)) stores.delete(key);
      const previous = this.preference.key;
      const names = new Intl.DisplayNames([navigator.language], {type:'language'});
      this.menu.replaceChildren(new Option('Subtitles off', ''));
      for (const item of choices) {
        let lang = item.lang;
        try { lang = names.of(lang) ?? lang; } catch { /* Unrecognized language tag. */ }
        this.menu.add(new Option([lang, item.label].filter(Boolean).join(' · '), item.key));
      }
      this.menu.value = choices.some(c => c.key === previous) ? previous : '';
      this.menu.disabled = !choices.length;
    }
    const selected = choices.find(c => c.key === this.menu.value);
    if ((selected?.key ?? '') !== this.active) {
      this.removeTrack(); this.active = selected?.key ?? '';
      if (selected) {
        const h = document.createElement('track');
        h.kind = 'subtitles'; h.label = this.menu.selectedOptions[0]?.text ?? selected.lang; h.srclang = selected.lang;
        this.element = h;
        h.onload = h.onerror = this.refresh;
        this.video.append(h); h.track.mode = 'showing';
      }
    }
    this.render();
  }
  private clearCues(): void {
    const track = this.element?.track;
    if (track) for (const cue of this.installed.values()) {
      if (cue.track === track) track.removeCue(cue);
    }
    this.installed.clear();
  }
  private removeTrack(): void {
    if (this.element) {
      this.element.onload = this.element.onerror = null;
      this.clearCues();
      this.element.track.mode = 'disabled';
      this.element.remove();
      this.element = null;
    }
  }
  private checkPlacement() {
    const publication = this.player.subtitleGeneration;
    if (this.publication !== publication) {
      this.publication = publication;
      this.tracks.clear(); this.pending.clear(); this.clearCues(); this.lastPlacement = null;
    }
    const p = this.player.subtitlePlacement;
    if (!p) return null;
    // A track switch or a new init invalidates the append proof, even when
    // both representations place source zero at the same video time. Allow
    // rounding of up to one 25 fps frame when comparing two proven mappings.
    const old = this.lastPlacement;
    if (old && old.token !== p.token && Math.abs(old.zeroSeconds - p.zeroSeconds) > 0.040001)
      this.tracks.clear();
    this.lastPlacement = p;
    for (const [key, waiting] of this.pending) {
      const current = this.tracks.get(key);
      if (current) current.merge(waiting);
      else this.tracks.set(key, waiting);
    }
    this.pending.clear();
    return p;
  }
  private render(): void {
    const p = this.checkPlacement();
    if (!this.element) return;
    if (!p || p.zeroSeconds !== this.zero) {
      this.clearCues(); this.zero = p?.zeroSeconds ?? NaN;
    }
    if (!p) return;
    const track = this.element.track, store = this.tracks.get(this.active);
    const now = this.video.currentTime;
    const wanted = new Map<string, {start: number; end: number; text: string}>();
    for (const s of store?.entries ?? []) {
      const start = Math.max(0, p.zeroSeconds+s.start/1000), end = p.zeroSeconds+s.end/1000;
      if (end <= start || end <= now) continue;
      const key = JSON.stringify(store?.pageSnapshots ? [s.start,s.text] : [s.start,s.end,s.text]);
      wanted.set(key, {start,end,text:s.text});
    }
    // Loading a native track can detach cues asynchronously. Check the browser's
    // owner before removing or reusing one. A stale map entry cannot prove ownership.
    if (store?.pageSnapshots) {
      // A late prefix or middle fragment can join several previously separate
      // intervals. Prefer the cue already on screen even if another key matches.
      for (const [key, s] of wanted) {
        const match = this.installed.get(key);
        if (match?.track === track && (match.startTime <= now && now < match.endTime ||
            !(s.start <= now && now < s.end))) continue;
        const candidates = [...this.installed].filter(([, c]) => c.track === track &&
          c.text === s.text && c.startTime < s.end && s.start < c.endTime);
        const owner = candidates.find(([, c]) => c.startTime <= now && now < c.endTime) ?? candidates[0];
        if (!owner || owner[0] === key) continue;
        if (match?.track === track) track.removeCue(match);
        this.installed.delete(owner[0]);
        this.installed.set(key, owner[1]);
      }
    }
    for (const [k,cue] of this.installed) {
      if (wanted.has(k) && cue.track === track) continue;
      if (cue.track === track) track.removeCue(cue);
      this.installed.delete(k);
    }
    for (const [k,s] of wanted) {
      const existing = this.installed.get(k);
      if (existing) {
        if (existing.startTime !== s.start) existing.startTime = s.start;
        if (existing.endTime !== s.end) existing.endTime = s.end;
      } else {
        const cue = new VTTCue(s.start,s.end,s.text);
        track.addCue(cue); this.installed.set(k,cue);
      }
    }
  }
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.video.removeEventListener('seeking', this.refresh);
    clearInterval(this.timer); this.removeTrack(); this.tracks.clear(); this.pending.clear(); this.menu.onchange = null;
    this.menu.replaceChildren(new Option('Subtitles off','')); this.menu.disabled = true;
  }
}

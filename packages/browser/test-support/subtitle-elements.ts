import { vi } from 'vitest';

class Cue {
  track: Track | null = null;
  constructor(public startTime: number, public endTime: number, readonly text: string) {}
}
class Track {
  mode = 'disabled';
  cues = new Set<Cue>();
  addCue(c: Cue) { this.cues.add(c); c.track = this; }
  removeCue(c: Cue) {
    if (c.track !== this) throw new DOMException('Cue no longer belongs to track', 'NotFoundError');
    this.cues.delete(c); c.track = null;
  }
  forgetCues() { for (const c of [...this.cues]) this.removeCue(c); }
}
class Opt { constructor(readonly text: string, readonly value: string) {} }
export function subtitleElements() {
  const created: { track: Track; remove: () => void }[] = [];
  vi.stubGlobal('Option', Opt); vi.stubGlobal('VTTCue', Cue);
  vi.stubGlobal('document', { createElement: () => {
    const element = { track: new Track(), remove: vi.fn() };
    created.push(element); return element;
  } });
  vi.stubGlobal('navigator', { language: 'nl' });
  const menu = { value: '', options: [] as Opt[], selectedOptions: [] as Opt[], onchange: null as (() => void) | null,
    replaceChildren(...opts: Opt[]) { this.options = opts; }, add(opt: Opt) { this.options.push(opt); } };
  const video = Object.assign(new EventTarget(), { currentTime: 0, append: vi.fn() });
  return { created, video, menu };
}

import type { EventTimelineRecord } from '@openmoq/msf';

export const WEBVTT_EVENT_TYPE = 'urn:msf:captions:webvtt';
export interface SubtitleCue { readonly start: number; readonly end: number; readonly text: string }

/** The plain cue payload defined in draft-wilaw-moq-webvtt-msf-00, in media milliseconds.
 * The MSF parser already normalizes draft-02 M and earlier m to index.m. */
export class SubtitleCues {
  private cues = new Map<string, SubtitleCue>();
  private pages: SubtitleCue[] = [];

  /** OP-47 supplies successive closed intervals for a whole page. Ordinary WebVTT
   * cues have independent lifetimes and can overlap, including cues with the same text. */
  constructor(readonly pageSnapshots = false) {}

  add(records: readonly EventTimelineRecord[]): void {
    if (records.length > 256) return;
    for (const { index, data } of records) {
      if (!('m' in index) || !data || typeof data !== 'object' || Array.isArray(data)) continue;
      const { start, end, text } = data as Partial<SubtitleCue>;
      if (typeof start !== 'number' || typeof end !== 'number' || index.m !== start || start < 0 || end <= start
          || !Number.isSafeInteger(Math.round(start * 1000)) || !Number.isSafeInteger(Math.round(end * 1000))
          || typeof text !== 'string' || text.length > 4096) continue;
      if (this.pageSnapshots) {
        this.addPage({start, end, text});
      } else {
        const key = JSON.stringify([start, end, text]);
        if (!this.cues.has(key)) this.cues.set(key, { start, end, text });
      }
    }
    while (this.cues.size > 256) this.cues.delete(this.cues.keys().next().value!);
  }

  private addPage(cue: SubtitleCue): void {
    // Independent groups repeat history and can arrive out of order. Join only
    // touching or overlapping copies of the same text. Never extend across silence.
    const pages = this.pages;
    let i = pages.findIndex(p => p.start > cue.start);
    if (i < 0) i = pages.length;
    let {start, end, text} = cue;
    const prev = pages[i-1];
    if (prev && prev.end > start && prev.text !== text) return;
    if (prev?.text === text && prev.end >= start) {
      if (prev.end >= end) return;
      start = prev.start;
      i--;
    }
    let j = i;
    while (j < pages.length && pages[j]!.start <= end) {
      const next = pages[j]!;
      if (next.text !== text) {
        // A whole page cannot contain two different snapshots at one instant.
        // Keep the accepted closed interval if an inconsistent repeat overlaps it.
        if (next.start < end) return;
        break;
      }
      end = Math.max(end, next.end);
      j++;
    }
    pages.splice(i, j-i, {start, end, text});
    if (pages.length > 256) pages.shift();
  }

  get entries(): readonly SubtitleCue[] { return this.pageSnapshots ? [...this.pages] : [...this.cues.values()]; }
}

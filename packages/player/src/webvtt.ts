import type { EventTimelineRecord } from '@openmoq/msf';

export const WEBVTT_EVENT_TYPE = 'urn:msf:captions:webvtt';
export interface SubtitleCue { readonly start: number; readonly end: number; readonly text: string }

/** The plain cue payload defined in draft-wilaw-moq-webvtt-msf-00, in media milliseconds.
 * The MSF parser already normalizes draft-02 M and earlier m to index.m. */
export class SubtitleCues {
  private cues = new Map<string, SubtitleCue>();
  add(records: readonly EventTimelineRecord[]): void {
    if (records.length > 256) return;
    for (const { index, data } of records) {
      if (!('m' in index) || !data || typeof data !== 'object' || Array.isArray(data)) continue;
      const { start, end, text } = data as Partial<SubtitleCue>;
      if (typeof start !== 'number' || typeof end !== 'number' || index.m !== start || start < 0 || end <= start
          || !Number.isSafeInteger(Math.round(start * 1000)) || !Number.isSafeInteger(Math.round(end * 1000))
          || typeof text !== 'string' || text.length > 4096) continue;
      const key = JSON.stringify([start, end, text]);
      if (!this.cues.has(key)) this.cues.set(key, { start, end, text });
    }
    while (this.cues.size > 256) this.cues.delete(this.cues.keys().next().value!);
  }
  get entries(): readonly SubtitleCue[] { return [...this.cues.values()]; }
}

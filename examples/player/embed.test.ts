import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { embedClasses } from './embed.js';

describe('the page in a frame', () => {
  it('is as it always was without ?embed=1', () => {
    for (const search of ['', '?stats=1', '?embed=0', '?embed=', '?embed=true', '?pagelog=1', '?embed=2&pagelog=1']) {
      expect(embedClasses(search), search).toEqual([]);
    }
  });

  it('shows only the picture with ?embed=1, and the log again with ?pagelog=1', () => {
    expect(embedClasses('?embed=1')).toEqual(['embed']);
    expect(embedClasses('?v=22&embed=1&stats=1')).toEqual(['embed']);
    expect(embedClasses('?embed=1&pagelog=0')).toEqual(['embed']);
    expect(embedClasses('?embed=1&pagelog=1')).toEqual(['embed', 'pagelog']);
  });

  it('has the rules that hide the header and the log, and the page applies the classes', () => {
    const read = (file: string) => readFileSync(new URL(file, import.meta.url), 'utf8');
    const html = read('./index.html');
    expect(html).toMatch(/body\.embed \.header\s*\{\s*display:\s*none/);
    expect(html).toMatch(/body\.embed:not\(\.pagelog\) #log\s*\{\s*display:\s*none/);
    // The log element stays in the page: it is written to whether shown or not.
    expect(html).toContain('<pre id="log"></pre>');
    expect(read('./main.ts')).toContain('document.body.classList.add(...embedClasses(window.location.search))');
  });
});

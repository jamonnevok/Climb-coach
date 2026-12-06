import { describe, expect, it } from 'vitest';
import { renderToString } from 'react-dom/server';
import { Services } from '../src/app/services';
import { Repo } from '../src/data/repo';
import { MemoryStorage } from '../src/data/storage';
import { DataSection, KilterImportPreviewCard } from '../src/ui/pages/settings/DataSection';
import { StoreProvider } from '../src/ui/store';
import { previewKilterCsv } from '../src/sync/kilter';

const HEADER = 'board,angle,climb_name,date,logged_grade,displayed_grade,is_benchmark,tries,is_mirror,sessions_count,tries_total,is_repeat,is_ascent,comment';
const now = new Date('2026-11-24T08:00:00Z');

describe('Kilter import UI', () => {
  it('shows local CSV import instructions and confirmation preview', async () => {
    const svc = new Services(new Repo(new MemoryStorage(), () => now), () => now);
    await svc.boot();
    const initial = await svc.derived();
    const dataHtml = renderToString(<StoreProvider svc={svc} initial={initial}><DataSection /></StoreProvider>);
    expect(dataHtml).toContain('Import Kilter logbook');
    expect(dataHtml).toContain('Your Kilter password is not required');
    expect(dataHtml).toContain('Choose Kilter CSV');

    const preview = previewKilterCsv(
      `${HEADER}\nKilter,40,Blue,2026-11-20,6B,6B+/V4,,1,,1,1,false,true,\nKilter,40,Red,2026-11-20,6A,6A/V3,,2,,1,2,false,false,`,
      [],
      '2026-11-24',
    );
    const previewHtml = renderToString(<KilterImportPreviewCard preview={preview} onImport={() => undefined} />).replace(/<!-- -->/g, '');
    expect(previewHtml).toContain('1 ascents');
    expect(previewHtml).toContain('1 attempts/failures');
    expect(previewHtml).toContain('2 new');
    expect(previewHtml).toContain('Confirm import');
  });
});

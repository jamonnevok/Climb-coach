import { describe, expect, it } from 'vitest';
import { renderToString } from 'react-dom/server';
import { Services } from '../src/app/services';
import { Repo } from '../src/data/repo';
import { MemoryStorage } from '../src/data/storage';
import { DataSection, KilterImportPreviewCard } from '../src/ui/pages/settings/DataSection';
import { StatsPage } from '../src/ui/pages/Stats';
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

  it('labels Kilter load as Estimated and explains that it is not measured force', async () => {
    const svc = new Services(new Repo(new MemoryStorage(), () => now), () => now);
    await svc.boot();
    await svc.importKilterLogbook(previewKilterCsv(
      `${HEADER}\nKilter,45,Blue,2026-11-20,6B,6B+/V4,,3,,1,3,false,true,`,
      [],
      '2026-11-24',
    ));
    const initial = await svc.derived();
    const statsHtml = renderToString(<StoreProvider svc={svc} initial={initial}><StatsPage /></StoreProvider>).replace(/<!-- -->/g, '');
    expect(statsHtml).toContain('Kilter board load · Estimated');
    expect(statsHtml).toContain('Estimated finger-training exposure from Kilter grade, board angle and tries');
    expect(statsHtml).toContain('not measured finger force or tendon load');
    expect(statsHtml).toContain('excluded from ACWR and the weekly-load totals');
    expect(statsHtml).toContain('selected period');
    expect(statsHtml).toContain('45°');
  });

  it('shows only Kilter days inside the selected Stats period while retaining all imported history', async () => {
    const rangeNow = new Date('2026-12-06T08:00:00Z');
    const svc = new Services(new Repo(new MemoryStorage(), () => rangeNow), () => rangeNow);
    await svc.boot();
    const rows = [
      ...Array.from({ length: 6 }, (_, index) => `Kilter,45,May-${index},2026-05-23,6B,6B,,2,,1,2,false,true,`),
      'Kilter,45,Sep-1,2026-09-19,6B,6B,,2,,1,2,false,true,',
      'Kilter,45,Sep-2,2026-09-19,6B,6B,,1,,1,1,false,true,',
      'Kilter,45,Sep-3,2026-09-19,6B,6B,,1,,1,1,false,true,',
      'Kilter,45,Sep-4,2026-09-19,6B,6B,,1,,1,1,false,true,',
      'Kilter,45,Sep-5,2026-09-19,6B,6B,,1,,1,1,false,true,',
      'Kilter,45,Sep-6,2026-09-19,6B,6B,,1,,1,1,false,true,',
      'Kilter,45,Nov-1,2026-11-01,6B,6B,,2,,1,2,false,true,',
      'Kilter,45,Nov-2,2026-11-01,6B,6B,,2,,1,2,false,true,',
      'Kilter,45,Nov-3,2026-11-01,6B,6B,,2,,1,2,false,true,',
    ];
    const result = await svc.importKilterLogbook(previewKilterCsv(
      `${HEADER}\r\n${rows.join('\r\n')}`,
      [],
      '2026-12-06',
    ));
    expect(result.created).toBe(15);

    const initial = await svc.derived();
    expect(initial.d.kilterLoad.days).toHaveLength(3);
    expect(initial.d.kilterLoad.totalAttempts).toBe(25);
    expect(initial.d.kilterLoad.days.flatMap((day) => day.problems)).toHaveLength(15);

    const statsHtml = renderToString(<StoreProvider svc={svc} initial={initial}><StatsPage /></StoreProvider>).replace(/<!-- -->/g, '');
    expect(statsHtml).toContain('13 tries · 2 board day(s) · selected period');
  });
});

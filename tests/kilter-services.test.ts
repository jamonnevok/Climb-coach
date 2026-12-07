import { describe, expect, it } from 'vitest';
import { Services } from '../src/app/services';
import { Repo } from '../src/data/repo';
import { MemoryStorage } from '../src/data/storage';
import { previewKilterCsv } from '../src/sync/kilter';
import type { InjuryEpisode, SessionLog } from '../src/data/schema';
import { constraintForInjury } from '../src/engine/injuryConstraints';

const HEADER = 'board,angle,climb_name,date,logged_grade,displayed_grade,is_benchmark,tries,is_mirror,sessions_count,tries_total,is_repeat,is_ascent,comment';
const csv = (comment = '') =>
  `${HEADER}\r\nKilter,40,Blue V4,2026-11-20,6B,6B+/V4,,3,,1,3,false,true,"${comment}"`;
const now = new Date('2026-11-24T08:00:00Z');

describe('Kilter import service', () => {
  it('is idempotent, updates imported metadata, and never overwrites a manual climb', async () => {
    const repo = new Repo(new MemoryStorage(), () => now);
    const svc = new Services(repo, () => now);
    const manual = await svc.saveClimb({
      date: '2026-11-20',
      name: 'Manual log',
      discipline: 'boulder',
      grade: '6A',
      style: 'redpoint',
      angle: 'vertical',
      setting: 'indoor',
      grips: ['half_crimp'],
      attempts: 2,
    });

    const first = await svc.importKilterLogbook(previewKilterCsv(csv(), [], '2026-11-24'));
    expect(first).toMatchObject({ created: 1, updated: 0, skipped: 0, rejected: 0 });
    const firstEstimate = (await svc.derived()).d.kilterLoad.totalFlu;

    const imported = (await repo.list('climbs')).find((climb) => climb.kilter)!;
    const second = await svc.importKilterLogbook(previewKilterCsv(csv(), [imported], '2026-11-24'));
    expect(second).toMatchObject({ created: 0, updated: 0, skipped: 1, rejected: 0 });
    expect((await svc.derived()).d.kilterLoad.totalFlu).toBe(firstEstimate);

    const richer = await svc.importKilterLogbook(previewKilterCsv(csv('added detail'), [imported], '2026-11-24'));
    expect(richer).toMatchObject({ created: 0, updated: 1, skipped: 0, rejected: 0 });

    const climbs = await repo.list('climbs');
    expect(climbs).toHaveLength(2);
    expect(climbs.find((climb) => climb.id === manual.id)).toEqual(manual);
    expect(climbs.find((climb) => climb.kilter)?.notes).toBe('added detail');

    const restored = new Services(new Repo(new MemoryStorage(), () => now), () => now);
    await restored.importJSON(await svc.exportJSON(), 'replace');
    expect((await restored.repo.list('climbs')).find((climb) => climb.kilter)?.kilter).toEqual(climbs.find((climb) => climb.kilter)?.kilter);
  });

  it('reports parser rejects and exact duplicate input rows as skipped', async () => {
    const repo = new Repo(new MemoryStorage(), () => now);
    const svc = new Services(repo, () => now);
    const duplicateCsv = `${HEADER}\r\n${csv().split('\r\n')[1]}\r\n${csv().split('\r\n')[1]}\r\nKilter,99,Invalid,2026-11-20,6B,6B+/V4,,3,,1,3,false,true,`;
    const preview = previewKilterCsv(duplicateCsv, [], '2026-11-24');
    expect(preview.duplicateRows).toBe(1);
    expect(preview.rejectedRows).toHaveLength(1);
    const result = await svc.importKilterLogbook(preview);
    expect(result).toMatchObject({ created: 1, updated: 0, skipped: 1, rejected: 1 });
  });

  it('keeps Kilter estimates separate from manual FLU and warns during prohibited recovery loading', async () => {
    const repo = new Repo(new MemoryStorage(), () => now);
    const svc = new Services(repo, () => now);
    await svc.boot();
    const manual: SessionLog = {
      id: 'manual-overlap',
      createdAt: '',
      updatedAt: '',
      date: '2026-11-20',
      startedAt: null,
      kind: 'training',
      durationMin: 60,
      sessionRPE: 5,
      location: 'gym',
      sets: [],
      globalLoad: 300,
      fingerLoad: 17,
      restrictedGripLoad: 0,
      source: 'manual',
    };
    const injury: Omit<InjuryEpisode, 'id' | 'createdAt' | 'updatedAt'> = {
      start: '2026-11-18',
      end: null,
      location: { region: 'finger', side: 'right', finger: 'middle', structure: 'A2' },
      cause: 'overuse',
      protocolId: 'pulley_strain',
      protocolStage: 1,
      recoveryAccepted: true,
      status: 'active',
    };
    const savedManual = await repo.save('sessions', manual);
    await svc.saveInjury(injury);
    const highLoadCsv = [
      HEADER,
      'Kilter,60,Hard board problem,2026-11-20,7A,7A,,8,,1,8,false,true,',
    ].join('\r\n');
    await svc.importKilterLogbook(previewKilterCsv(highLoadCsv, [], '2026-11-24'));

    const { d } = await svc.derived();
    const day = d.kilterLoad.days[0];
    const savedInjury = (await repo.list('injuries'))[0];
    expect(day).toMatchObject({ possibleManualOverlap: true, manualSessionCount: 1 });
    expect(day.flu).toBeGreaterThan(10);
    expect(d.kilterRecoveryWarnings.map((warning) => warning.date)).toEqual(['2026-11-20']);
    expect(d.kilterRecoveryWarnings[0].flu).toBe(day.flu);
    expect(constraintForInjury(savedInjury)?.allowFingerTraining).toBe(false);
    expect(constraintForInjury(savedInjury)?.loadFactor).toBe(0);
    expect(d.loads).toEqual([expect.objectContaining({ date: manual.date, fingerLoad: 5 })]);
    expect(d.finger.series.find((point) => point.date === manual.date)?.load).toBe(5);
    expect(await repo.list('sessions')).toEqual([savedManual]);
    expect(d.kilterLoad.totalFlu).not.toBe(manual.fingerLoad);
  });
});

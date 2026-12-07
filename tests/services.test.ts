import { describe, expect, it } from 'vitest';
import { MemoryStorage } from '../src/data/storage';
import { Repo } from '../src/data/repo';
import { Services } from '../src/app/services';
import { derive } from '../src/app/derive';
import { buildColdStartSeed, SUGGESTED_COLD_START } from '../src/engine/coldStart';
import { allSessions } from '../src/engine/planOps';
import { buildLibrary } from '../src/engine/library';
import { analyseInjuries } from '../src/engine/injuryPatterns';
import { estimatePlannedSession } from '../src/engine/load';
import { addDays } from '../src/lib/dates';
import { BENCHMARKS } from './fixtures';
import type { InjuryEpisode, PlannedItem, PlannedSession } from '../src/data/schema';

function make(iso = '2026-11-23T08:00:00Z') {
  let now = new Date(iso);
  const repo = new Repo(new MemoryStorage(), () => now);
  const svc = new Services(repo, () => now);
  return { svc, repo, setNow: (s: string) => (now = new Date(s)) };
}

async function seeded() {
  const m = make();
  await m.svc.boot();
  await m.svc.updateSettings({ coldStart: buildColdStartSeed(SUGGESTED_COLD_START, '2026-11-23'), newbornSuggestFrom: '2027-03-01', onboardingDone: true });
  for (const b of BENCHMARKS) await m.svc.saveBenchmark({ ...b, id: undefined, createdAt: undefined, updatedAt: undefined });
  return m;
}

const injury = (protocolStage = 1): Omit<InjuryEpisode, 'id' | 'createdAt' | 'updatedAt'> => ({
  start: '2026-11-23',
  end: null,
  location: { region: 'finger', side: 'right', finger: 'middle', structure: 'A2' },
  cause: 'overuse',
  protocolId: 'pulley_strain',
  protocolStage,
  recoveryAccepted: true,
  status: 'active',
});

function plannedItem(exerciseId: string, id: string, value: number): PlannedItem {
  const ex = buildLibrary().get(exerciseId)!;
  return {
    id,
    exerciseId,
    role: 'main',
    timer: { ...ex.timer },
    load: { mode: ex.loadMode, value },
    grip: ex.defaultGrip,
    edgeMm: ex.edgeMm,
  };
}

function containsAnyExercise(sessions: PlannedSession[], ids: string[]): boolean {
  return sessions.some((s) => s.status === 'planned' && s.date >= '2026-11-23' && s.items.some((i) => ids.includes(i.exerciseId)));
}

describe('services end-to-end', () => {
  it('saves an optional review and snapshots the retained guided work', async () => {
    const { svc } = await seeded();
    const plan = await svc.generatePlan();
    const planned = allSessions(plan).find((s) => s.items.some((i) => buildLibrary().get(i.exerciseId)?.category === 'finger'))!;
    const skipped = planned.items.filter((item) => buildLibrary().get(item.exerciseId)?.category === 'finger');
    const { d } = await svc.derived();
    const retained = { ...planned, items: planned.items.filter((item) => !skipped.includes(item)) };
    const expected = estimatePlannedSession(retained, d.ctx).fingerLoad;
    const guided = await svc.saveSession({
      date: planned.date, startedAt: null, kind: planned.kind, plannedSessionId: planned.id,
      durationMin: 60, sessionRPE: 6, location: 'gym', source: 'guided', sets: [],
      globalLoad: 0, fingerLoad: 0, restrictedGripLoad: 0,
      review: { feeling: 'harder', fingers: 'tender' },
    }, [], skipped.map((item) => item.id));
    expect(guided.fingerLoad).toBeCloseTo(Math.round(expected * 12) / 10);
    expect(guided.review?.fingers).toBe('tender');
    const quick = await svc.saveSession({
      date: planned.date, startedAt: null, kind: 'technique', durationMin: 60, sessionRPE: 5,
      location: 'gym', source: 'quick', sets: [], globalLoad: 0, fingerLoad: 0, restrictedGripLoad: 0,
    });
    expect(quick.fingerLoad).toBe(5);
    expect(quick.review).toBeUndefined();
  });

  it('keeps an explicitly chosen quick-log stimulus when a climb is added', async () => {
    const { svc, repo } = await seeded();
    const quick = await svc.saveSession({
      date: '2026-11-23', startedAt: null, kind: 'training', durationMin: 60, sessionRPE: 6,
      location: 'gym', source: 'quick', sets: [], globalLoad: 0, fingerLoad: 0, restrictedGripLoad: 0,
      relativeFingerLoadBase: 10, relativeLoadManual: true, review: { feeling: 'easier' },
    });
    expect(quick.fingerLoad).toBe(8);
    await svc.saveClimb({
      sessionLogId: quick.id, date: quick.date, discipline: 'boulder', grade: '6B', style: 'attempt',
      angle: 'overhang', setting: 'board', grips: [], attempts: 2,
    });
    expect((await repo.list('sessions')).find((session) => session.id === quick.id)?.fingerLoad).toBe(8);
  });

  it('boot -> generate -> validate -> target-matched work stays and comfortable repeated work can progress', async () => {
    const { svc, setNow } = await seeded();
    const plan = await svc.generatePlan();
    expect(plan.version).toBe(1);
    await svc.validateAllWeeks();
    let { d } = await svc.derived();
    expect(d.plan!.status).toBe('active');
    expect(d.plan!.version).toBe(2);
    const tue = allSessions(d.plan!).find((s) => s.date === '2026-11-24' && s.kind === 'training')!;
    const mh = tue.items.find((i) => i.exerciseId === 'max_hang_20_hc')!;
    setNow('2026-11-24T19:00:00Z');
    const log = await svc.saveSession({
      date: '2026-11-24', startedAt: null, kind: 'training', plannedSessionId: tue.id, durationMin: 85, sessionRPE: 7, location: 'gym', source: 'guided',
      globalLoad: 0, fingerLoad: 0, restrictedGripLoad: 0,
      sets: [0, 1, 2].map((i) => ({ id: `s${i}`, exerciseId: 'max_hang_20_hc', setIndex: i, completed: true, reps: 1, workS: 10, load: { ...mh.load }, rpe: 7, at: '2026-11-24T18:30:00Z' })),
    });
    expect(log.globalLoad).toBe(595);
    expect(log.fingerLoad > 0).toBe(true);
    ({ d } = await svc.derived());
    expect(allSessions(d.plan!).find((s) => s.id === tue.id)!.status).toBe('done');
    expect(d.pending.filter((p) => p.kind === 'progression')).toHaveLength(0);

    const thu = allSessions(d.plan!).find((s) => s.date > '2026-11-24' && s.items.some((i) => i.exerciseId === 'max_hang_20_hc'))!;
    const thuMh = thu.items.find((i) => i.exerciseId === 'max_hang_20_hc')!;
    setNow('2026-11-26T19:00:00Z');
    await svc.saveSession({
      date: '2026-11-26', startedAt: null, kind: 'training', plannedSessionId: thu.id, durationMin: 85, sessionRPE: 6, location: 'gym', source: 'guided',
      globalLoad: 0, fingerLoad: 0, restrictedGripLoad: 0,
      sets: [0, 1, 2].map((i) => ({ id: `t${i}`, exerciseId: 'max_hang_20_hc', setIndex: i, completed: true, reps: 1, workS: 10, load: { ...thuMh.load }, rpe: 6, at: '2026-11-26T18:30:00Z' })),
    });
    ({ d } = await svc.derived());
    const prog = d.pending.filter((p) => p.kind === 'progression');
    expect(prog).toHaveLength(1);
    await svc.acceptProposal(prog[0].id);
    ({ d } = await svc.derived());
    const nextMhSession = allSessions(d.plan!).find((s) => s.status === 'planned' && s.date > thu.date && s.items.some((i) => i.exerciseId === 'max_hang_20_hc'))!;
    const nextMh = nextMhSession.items.find((i) => i.exerciseId === 'max_hang_20_hc')!;
    expect(nextMh.load.value).toBe(prog[0].payload.value as number);
    await svc.generatePlan('Accepted progression regeneration');
    ({ d } = await svc.derived());
    const regeneratedMh = allSessions(d.plan!).find((s) => s.status === 'planned' && s.date > thu.date && s.items.some((i) => i.exerciseId === 'max_hang_20_hc'))!.items.find((i) => i.exerciseId === 'max_hang_20_hc')!;
    expect(regeneratedMh.load.value).toBe(prog[0].payload.value as number);
  });

  it('regenerates after plan-preference changes without losing completed sessions or logs', async () => {
    const { svc } = await seeded();
    const initial = await svc.generatePlan();
    const completed = allSessions(initial).find((session) => session.status === 'planned' && session.kind !== 'prehab')!;
    const log = await svc.saveSession({
      date: completed.date,
      startedAt: null,
      kind: completed.kind,
      plannedSessionId: completed.id,
      durationMin: completed.estDurationMin,
      sessionRPE: completed.estSessionRPE,
      location: 'gym',
      sets: [],
      globalLoad: 0,
      fingerLoad: 0,
      restrictedGripLoad: 0,
      source: 'guided',
    });

    await svc.updateSettings({
      performanceBlockWeeks: 2,
      trainingDayVenues: [
        { day: 1, venue: 'kilter', equipment: ['kilter', 'hangboard'] },
        { day: 3, venue: 'climbing_gym', equipment: ['wall', 'climbing_wall', 'rope'] },
        { day: 5, venue: 'strength_gym', equipment: ['hangboard', 'weights', 'no_hang_device', 'loading_pin', 'pullup_bar', 'pulley', 'tindeq', 'band'] },
      ],
    });
    const regenerated = await svc.generatePlan('Training preferences changed');
    const preserved = allSessions(regenerated).find((session) => session.id === completed.id);
    const { data } = await svc.derived();

    expect(preserved?.status).toBe('done');
    expect(preserved?.logId).toBe(log.id);
    expect(data.sessions.some((session) => session.id === log.id)).toBe(true);
    expect(regenerated.macro.some((block) => block.kind === 'performance' && block.weeks === 2)).toBe(true);
  });

  it('rejecting a progression keeps the prescription through refresh and regeneration', async () => {
    const { svc, setNow } = await seeded();
    await svc.generatePlan();
    await svc.validateAllWeeks();
    let { d } = await svc.derived();
    const tue = allSessions(d.plan!).find((s) => s.date === '2026-11-24' && s.kind === 'training')!;
    const mh = tue.items.find((i) => i.exerciseId === 'max_hang_20_hc')!;
    setNow('2026-11-24T19:00:00Z');
    await svc.saveSession({
      date: '2026-11-24', startedAt: null, kind: 'training', plannedSessionId: tue.id, durationMin: 85, sessionRPE: 6, location: 'gym', source: 'guided',
      globalLoad: 0, fingerLoad: 0, restrictedGripLoad: 0,
      sets: [0, 1].map((i) => ({ id: `k${i}`, exerciseId: 'max_hang_20_hc', setIndex: i, completed: true, reps: 1, workS: 10, load: { ...mh.load }, rpe: 6, at: '2026-11-24T18:30:00Z' })),
    });
    const thu = allSessions((await svc.derived()).d.plan!).find((s) => s.date > '2026-11-24' && s.items.some((i) => i.exerciseId === 'max_hang_20_hc'))!;
    const thuMh = thu.items.find((i) => i.exerciseId === 'max_hang_20_hc')!;
    setNow('2026-11-26T19:00:00Z');
    await svc.saveSession({
      date: '2026-11-26', startedAt: null, kind: 'training', plannedSessionId: thu.id, durationMin: 85, sessionRPE: 6, location: 'gym', source: 'guided',
      globalLoad: 0, fingerLoad: 0, restrictedGripLoad: 0,
      sets: [0, 1].map((i) => ({ id: `k2${i}`, exerciseId: 'max_hang_20_hc', setIndex: i, completed: true, reps: 1, workS: 10, load: { ...thuMh.load }, rpe: 6, at: '2026-11-26T18:30:00Z' })),
    });
    ({ d } = await svc.derived());
    const proposal = d.pending.find((p) => p.kind === 'progression');
    expect(proposal).toBeTruthy();
    const before = proposal!.payload.currentValue as number;
    await svc.rejectProposal(proposal!.id);
    await svc.refreshProposals();
    await svc.generatePlan('Keep prescription');
    ({ d } = await svc.derived());
    const after = allSessions(d.plan!).find((s) => s.status === 'planned' && s.date > thu.date && s.items.some((i) => i.exerciseId === 'max_hang_20_hc'))!.items.find((i) => i.exerciseId === 'max_hang_20_hc')!.load.value;
    expect(after).toBe(before);
  });

  it('missed session -> proposal; rejecting it prevents re-proposal', async () => {
    const { svc, setNow } = await seeded();
    await svc.generatePlan();
    await svc.validateAllWeeks();
    setNow('2026-11-25T08:00:00Z');
    expect(await svc.refreshProposals()).toBeGreaterThan(0);
    let { d } = await svc.derived();
    const missed = d.pending.find((p) => String(p.payload.key).startsWith('missed:'))!;
    expect(['reschedule', 'drop'].includes(missed.kind)).toBe(true);
    await svc.rejectProposal(missed.id);
    await svc.refreshProposals();
    ({ d } = await svc.derived());
    expect(d.pending.some((p) => p.payload.key === missed.payload.key)).toBe(false);
  });

  it('newborn proposal from 1 March 2027; accepting switches mode and regenerates', async () => {
    const { svc, setNow } = await seeded();
    await svc.generatePlan();
    setNow('2027-03-01T08:00:00Z');
    await svc.refreshProposals();
    let { d } = await svc.derived();
    const p = d.pending.find((x) => x.kind === 'mode_change')!;
    await svc.acceptProposal(p.id);
    ({ d } = await svc.derived());
    expect(d.settings.mode).toBe('newborn');
    expect(d.plan!.macro[0].kind).toBe('newborn');
    await svc.setMode('normal');
    ({ d } = await svc.derived());
    expect(d.settings.mode).toBe('return_ramp');
    expect(d.plan!.macro[0].kind).toBe('return_ramp');
  });

  it('weekly review creates a stored review and keyed proposals', async () => {
    const { svc, setNow } = await seeded();
    await svc.generatePlan();
    await svc.validateAllWeeks();
    setNow('2026-11-29T18:00:00Z');
    await svc.completeWeeklyReview('2026-11-23');
    const { data, d } = await svc.derived();
    expect(data.weeklyReviews).toHaveLength(1);
    expect(d.reviewDone).toBe(true);
    expect(data.weeklyReviews[0].summary.adherencePct).toBe(0);
  });

  it('rebuilding a week with an outdoor day keeps rules', async () => {
    const { svc, repo } = await seeded();
    const plan = await svc.generatePlan();
    const w = plan.weeks[1];
    await repo.save('plans', { ...plan, weeks: plan.weeks.map((x) => (x.id === w.id ? { ...x, outdoorDays: [addDays(w.startDate, 6)] } : x)) });
    const p2 = await svc.rebuildWeek(w.id);
    const wk = p2.weeks.find((x) => x.id === w.id)!;
    expect(wk.sessions.some((s) => s.location === 'outdoor' && s.date === addDays(w.startDate, 6))).toBe(true);
  });

  it('derive() works on an empty database', async () => {
    const { svc } = make();
    const data = await svc.loadAll();
    const d = derive(data, '2026-11-23');
    expect(d.global.zone).toBe('none');
    expect(d.plan).toBeUndefined();
  });

  it('adapts an existing plan in place and preserves its structure and history', async () => {
    const { svc, repo } = await seeded();
    const initial = await svc.generatePlan();
    const target = allSessions(initial).find((s) => s.status === 'planned' && s.date >= '2026-11-23' && s.kind !== 'prehab')!;
    const historicalDone = allSessions(initial).find((s) => s.id !== target.id && s.kind !== 'prehab')!;
    const historicalPast = allSessions(initial).find((s) => s.id !== target.id && s.id !== historicalDone.id && s.kind !== 'prehab')!;
    const done: PlannedSession = { ...historicalDone, status: 'done', logId: 'log-preserved' };
    const past: PlannedSession = { ...historicalPast, date: '2026-11-22' };
    const customized: PlannedSession = {
      ...target,
      items: [
        plannedItem('max_hang_20_hc', 'item-hang', 25),
        plannedItem('weighted_pullup', 'item-pull', 17.5),
      ],
    };
    const original = {
      ...initial,
      currentBlockIndex: 1,
      weeks: initial.weeks.map((w) => ({
        ...w,
        sessions: w.sessions.map((s) => s.id === target.id ? customized : s.id === done.id ? done : s.id === past.id ? past : s),
      })),
    };
    await repo.save('plans', original);
    const previousVersions = (await repo.list('planVersions')).filter((v) => v.planId === initial.id).length;

    await svc.saveInjury({ id: 'injury-in-place', ...injury() });

    const { data, d } = await svc.derived();
    const current = d.plan!;
    const currentSessions = allSessions(current);
    const adapted = currentSessions.find((s) => s.id === target.id)!;
    expect(current.id).toBe(initial.id);
    expect(current.macro).toEqual(original.macro);
    expect(current.currentBlockIndex).toBe(1);
    expect(current.weeks.map((w) => w.id)).toEqual(original.weeks.map((w) => w.id));
    expect(currentSessions.map((s) => s.id)).toEqual(allSessions(original).map((s) => s.id));
    expect(adapted.items.map((i) => i.exerciseId)).not.toContain('max_hang_20_hc');
    expect(adapted.items.find((i) => i.id === 'item-pull')?.load.value).toBe(17.5);
    expect(currentSessions.find((s) => s.id === done.id)).toEqual(done);
    expect(currentSessions.find((s) => s.id === past.id)).toEqual(past);
    expect(currentSessions.find((s) => s.id === done.id)?.logId).toBe('log-preserved');
    expect(data.planVersions.filter((v) => v.planId === initial.id)).toHaveLength(previousVersions + 1);
    const injuryVersion = data.planVersions.find((v) => v.planId === initial.id && v.version === current.version)!;
    expect(injuryVersion.reason.toLowerCase()).toContain('active injury adaptation');
    expect(injuryVersion.actor).toBe('user');
    expect(allSessions(injuryVersion.snapshot).find((s) => s.id === target.id)?.items).toEqual(adapted.items);
  });

  it('constrains plans generated after an injury is already active', async () => {
    const { svc } = await seeded();
    await svc.saveInjury({ id: 'injury-before-plan', ...injury() });

    const plan = await svc.generatePlan();

    expect(containsAnyExercise(allSessions(plan), ['max_hang_20_hc', 'limit_bouldering', 'board_power_moves'])).toBe(false);
  });

  it('does not create another PlanVersion for an injury save with no effective plan change', async () => {
    const { svc, repo } = await seeded();
    await svc.generatePlan();
    const savedInjury = await svc.saveInjury({ id: 'injury-no-op', ...injury() });
    const before = (await repo.list('planVersions')).length;

    await svc.saveInjury(savedInjury);

    expect(await repo.list('planVersions')).toHaveLength(before);
  });

  it('reconciles week rebuilds and next-block generation while an injury is active', async () => {
    const { svc } = await seeded();
    await svc.saveInjury({ id: 'injury-generation-paths', ...injury() });
    const initial = await svc.generatePlan();

    const rebuilt = await svc.rebuildWeek(initial.weeks[0].id);
    expect(containsAnyExercise(allSessions(rebuilt), ['max_hang_20_hc', 'limit_bouldering', 'board_power_moves'])).toBe(false);

    const nextBlock = await svc.startNextBlock();
    expect(containsAnyExercise(allSessions(nextBlock), ['max_hang_20_hc', 'limit_bouldering', 'board_power_moves'])).toBe(false);
  });

  it('restores a permitted recovery exercise from its original prescription after stage relaxation', async () => {
    const { svc } = await seeded();
    const initial = await svc.generatePlan();
    const target = allSessions(initial).find((s) => s.status === 'planned' && s.date >= '2026-11-23' && s.kind !== 'prehab')!;
    const customized: PlannedSession = {
      ...target,
      items: [plannedItem('tendon_iso_low', 'item-iso', 30), plannedItem('weighted_pullup', 'item-pull', 17.5)],
    };
    await svc.savePlanEdit({
      ...initial,
      weeks: initial.weeks.map((w) => ({ ...w, sessions: w.sessions.map((s) => s.id === target.id ? customized : s) })),
    }, 'Set baseline load');
    const injuryRecord = await svc.saveInjury({ id: 'injury-stage-relaxation', ...injury() });
    const stageOne = (await svc.derived()).d.plan!;
    const stageOneSession = allSessions(stageOne).find((s) => s.date === target.date && s.kind === target.kind)!;
    expect(stageOneSession.items.some((i) => i.exerciseId === 'tendon_iso_low')).toBe(false);

    await svc.saveInjury({ ...injuryRecord, protocolStage: 4 });

    const stageFour = (await svc.derived()).d.plan!;
    const restored = allSessions(stageFour).find((s) => s.id === stageOneSession.id)!;
    expect(restored.items.find((i) => i.id === 'item-iso')?.load.value).toBe(21);
  });
});

describe('what preceded my injuries', () => {
  it('flags a finger-load spike before an episode and lists recurring patterns', () => {
    const loads = [];
    for (let w = 0; w < 16; w++) for (const dd of [1, 3, 5]) {
      const date = addDays('2026-06-01', w * 7 + dd);
      const spike = w === 6 || w === 13;
      loads.push({ date, globalLoad: 600, fingerLoad: spike ? 110 : 55, restrictedGripLoad: spike ? 40 : 3 });
    }
    const inj = (start: string) => ({
      id: start, createdAt: '', updatedAt: '', start, end: addDays(start, 21), cause: 'crimp', status: 'resolved' as const,
      location: { region: 'finger' as const, side: 'right' as const, finger: 'ring' as const, structure: 'A2' as const },
    });
    const r = analyseInjuries([inj('2026-07-20'), inj('2026-09-07')], loads, [], null, '2026-10-01');
    expect(r.episodes).toHaveLength(2);
    expect(r.episodes[0].flags.some((f) => f.includes('jump'))).toBe(true);
    expect(r.recurring.length > 0).toBe(true);
  });
});

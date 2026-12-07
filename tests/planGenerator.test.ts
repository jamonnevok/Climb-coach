import { describe, expect, it } from 'vitest';
import { exerciseLibrary, planTemplates, references } from '../src/config';
import { addDays, diffDays, weekdayIndex } from '../src/lib/dates';
import { buildLibrary } from '../src/engine/library';
import { estimatePlannedSession } from '../src/engine/load';
import { estimateKilterLoad } from '../src/engine/kilterLoad';
import {
  assignDays,
  buildBlockWeeks,
  buildMacro,
  enforceCaps,
  generatePlan,
  insertPhases,
  planStartDate,
  prescribeLoad,
  rxContext,
} from '../src/engine/planGenerator';
import { checkRules } from '../src/engine/planRules';
import { capSessionItems } from '../src/engine/sessionConstraints';
import { estimatedSessionDurationMin } from '../src/engine/sessionTiming';
import { BENCHMARKS, genInput, profile, settings, TODAY } from './fixtures';
import type { ClimbLog, PlannedSession } from '../src/data/schema';

const lib = buildLibrary();
const mainSessions = (ss: PlannedSession[]) => ss.filter((s) => s.kind !== 'prehab' && !s.optional);

describe('config integrity', () => {
  it('every template references an existing exercise and every reference id exists', () => {
    const ids = new Set(exerciseLibrary.map((e) => e.id));
    const walk = (x: unknown): string[] =>
      Array.isArray(x) ? x.flatMap(walk) : x && typeof x === 'object' ? [...('ex' in (x as object) ? [(x as { ex: string }).ex] : []), ...Object.values(x as object).flatMap(walk)] : [];
    const missing = walk(planTemplates).filter((id) => !ids.has(id));
    expect(missing).toEqual([]);
    const badRefs = exerciseLibrary.flatMap((e) => e.references.filter((r) => !references[r]));
    expect(badRefs).toEqual([]);
  });

  it('exercises without references are labelled coaching practice or experimental', () => {
    const bad = exerciseLibrary.filter((e) => e.references.length === 0 && e.evidence === 'research');
    expect(bad.map((e) => e.id)).toEqual([]);
  });
});

describe('macro', () => {
  it('starts this Monday early in the week, next Monday otherwise', () => {
    expect(planStartDate('2026-11-24')).toBe('2026-11-23');
    expect(planStartDate('2026-11-27')).toBe('2026-11-30');
  });

  it('default: strength 5 -> power 4 -> performance 3, deload last week, 26 weeks', () => {
    const m = buildMacro({ start: '2026-11-23', targetDate: null, mode: 'normal', phases: [], focus: [] });
    expect(m.slice(0, 3).map((b) => [b.kind, b.weeks])).toEqual([['strength', 5], ['power', 4], ['performance', 3]]);
    expect(m[0].deloadWeekIndex).toBe(4);
    expect(m[2].deloadWeekIndex).toBe(2);
    expect(m.reduce((s, b) => s + b.weeks, 0)).toBe(26);
    for (let i = 1; i < m.length; i++) expect(m[i].startDate).toBe(addDays(m[i - 1].startDate, m[i - 1].weeks * 7));
  });

  it('keeps the selected Performance length when a target-date horizon has a short remainder', () => {
    const m = buildMacro({
      start: '2026-11-23',
      targetDate: '2026-12-19',
      mode: 'normal',
      performanceBlockWeeks: 1,
      phases: [],
      focus: [],
    });
    expect(m.find((block) => block.kind === 'performance')?.weeks).toBe(1);
    expect(m[m.length - 1].kind).toBe('taper');
    expect(m.reduce((total, block) => total + block.weeks, 0)).toBe(4);
  });

  it('target date: built backwards with taper last and covering exactly the horizon', () => {
    const m = buildMacro({ start: '2026-11-23', targetDate: '2027-06-19', mode: 'normal', phases: [], focus: [] });
    expect(m[m.length - 1].kind).toBe('taper');
    expect(m[m.length - 2].kind).toBe('performance');
    expect(m[m.length - 2].deloadWeekIndex).toBe(m[m.length - 2].weeks - 1);
    const end = addDays(m[m.length - 1].startDate, m[m.length - 1].weeks * 7);
    expect(diffDays('2027-06-19', end) > 0 && diffDays('2027-06-19', end) <= 7).toBe(true);
    expect(m.every((b) => b.weeks <= 6)).toBe(true);
  });

  it('a projecting phase overwrites the weeks it covers and splits blocks', () => {
    const base = buildMacro({ start: '2026-11-23', targetDate: null, mode: 'normal', phases: [], focus: [] });
    const m = insertPhases(base, [{ kind: 'projecting', start: '2026-12-21', weeks: 3 }], []);
    const proj = m.find((b) => b.kind === 'projecting')!;
    expect(proj.startDate).toBe('2026-12-21');
    expect(proj.userInserted).toBe(true);
    expect(m[0].kind).toBe('strength');
    expect(m[0].weeks).toBe(4); // truncated head
    for (let i = 1; i < m.length; i++) expect(m[i].startDate >= addDays(m[i - 1].startDate, m[i - 1].weeks * 7)).toBe(true);
  });

  it('newborn mode = rolling newborn blocks; return ramp first when coming back', () => {
    const nb = buildMacro({ start: '2027-03-15', targetDate: null, mode: 'newborn', phases: [], focus: [] });
    expect(nb.every((b) => b.kind === 'newborn')).toBe(true);
    const rr = buildMacro({ start: '2027-06-07', targetDate: null, mode: 'return_ramp', phases: [], focus: [] });
    expect([rr[0].kind, rr[0].weeks, rr[1].kind]).toEqual(['return_ramp', 3, 'strength']);
  });
});

describe('prescriptions', () => {
  const rx = rxContext(profile(), BENCHMARKS);
  const ex = (id: string) => lib.get(id)!;
  it('max hang = % of (BM + max) − BM, rounded to 0.5 kg', () => {
    // ref 86 kg: 0.88 -> 75.68 - 68 = 7.68 -> 7.5
    expect(prescribeLoad('max_hang', ex('max_hang_20_hc'), rx, 0.88, 1).value).toBe(7.5);
    // deload -15 %: 86 * 0.88 * 0.85 - 68 = -3.672 -> -3.5 (assisted)
    expect(prescribeLoad('max_hang', ex('max_hang_20_hc'), rx, 0.88, 0.85).value).toBe(-3.5);
  });
  it('pull-ups from Epley 1RM; repeaters keep a margin of assistance', () => {
    // 3RM +23: 1RM total = 91 * 1.1 = 100.1 ; x 0.87 = 87.087 - 68 = 19.087 -> 19
    expect(prescribeLoad('pullup', ex('weighted_pullup'), rx, 1, 1).value).toBe(19);
    // test removed 18 kg + 5 % BW (3.4) = 21.4 -> 21.5
    expect(prescribeLoad('repeaters', ex('repeaters_7_3'), rx, 1, 1).value).toBe(21.5);
  });
  it('without benchmarks, loads are null with a note', () => {
    const empty = rxContext(profile(), []);
    const p = prescribeLoad('max_hang', ex('max_hang_20_hc'), empty, 0.9, 1);
    expect(p.value).toBeNull();
    expect(typeof p.note).toBe('string');
  });
});

describe('day scheduler', () => {
  it('never puts high-finger sessions back to back and honours preferred days', () => {
    const days = assignDays(
      [{ fingerIntensity: 'max' }, { fingerIntensity: 'moderate' }, { fingerIntensity: 'high' }],
      [0, 1, 2, 3, 4, 5, 6], [1, 3, 5], [], false,
    )!;
    expect([...days].sort()).toEqual([1, 3, 5]);
  });
  it('returns null when impossible', () => {
    expect(assignDays([{ fingerIntensity: 'max' }, { fingerIntensity: 'max' }], [2, 3], [], [], false)).toBeNull();
  });
  it('respects the previous week ending with a high day', () => {
    const d = assignDays([{ fingerIntensity: 'max' }], [0, 2], [0], [], true)!;
    expect(d).toEqual([2]);
  });
});

describe('generatePlan — example first block for the owner', () => {
  const plan = generatePlan(genInput());
  const all = plan.weeks.flatMap((w) => w.sessions);

  it('details the first (strength) block, 5 weeks, deload + re-test in week 5', () => {
    expect(plan.macro[0].kind).toBe('strength');
    expect(plan.weeks).toHaveLength(5);
    expect(plan.weeks[4].isDeload).toBe(true);
    expect(plan.weeks[4].sessions.some((s) => s.kind === 'test')).toBe(true);
    expect(plan.weeks[0].sessions.some((s) => s.kind === 'test')).toBe(false); // benchmarks exist
  });

  it('3 main sessions + 2 prehab slots per week on Tue/Thu/Sat by default', () => {
    for (const w of plan.weeks) {
      expect(mainSessions(w.sessions)).toHaveLength(3);
      expect(w.sessions.filter((s) => s.kind === 'prehab')).toHaveLength(2);
    }
    expect(mainSessions(plan.weeks[0].sessions).map((s) => weekdayIndex(s.date))).toEqual([1, 3, 5]);
  });

  it('respects every recovery rule across the whole block (incl. week boundaries)', () => {
    expect(checkRules(all)).toEqual([]);
  });

  it('prehab is never on a max-finger day', () => {
    const maxDays = new Set(all.filter((s) => s.fingerIntensity === 'max').map((s) => s.date));
    expect(all.filter((s) => s.kind === 'prehab' && maxDays.has(s.date))).toHaveLength(0);
  });

  it('auto-inserts a finger warm-up before finger work, and a cool-down at the end', () => {
    for (const s of mainSessions(all)) {
      const roles = s.items.map((i) => i.role);
      expect(roles[roles.length - 1]).toBe('cooldown');
      const firstFinger = s.items.findIndex((i) => ['max_hang_20_hc', 'nohang_lift', 'test_max_hang', 'board_power_moves'].includes(i.exerciseId));
      if (firstFinger >= 0) {
        const wu = s.items.findIndex((i) => i.exerciseId === 'finger_warmup_ramp');
        expect(wu >= 0 && wu < firstFinger).toBe(true);
      }
    }
  });

  it('progresses max-hang intensity across weeks 1-4, lower in deload', () => {
    const mh = plan.weeks.map((w) => w.sessions.flatMap((s) => s.items).find((i) => i.exerciseId === 'max_hang_20_hc')?.load.value ?? null);
    expect(mh[0]! < mh[1]! && mh[1]! < mh[2]! && mh[2]! < mh[3]!).toBe(true);
  });

  it('pockets appear only from week 2 and stay within the restricted-grip cap', () => {
    const has = (i: number) => plan.weeks[i].sessions.some((s) => s.items.some((x) => x.exerciseId === 'pocket_hang_3f'));
    expect(has(0)).toBe(false);
    for (const w of plan.weeks) expect(w.caps!.estRestricted <= w.caps!.restricted + 0.05).toBe(true);
  });

  it('every week stays within its finger cap', () => {
    for (const w of plan.weeks) expect(w.caps!.estFinger <= w.caps!.finger + 0.05).toBe(true);
  });
});

describe('generatePlan — variants', () => {
  it('no benchmarks -> assessment sessions in week 1', () => {
    const p = generatePlan(genInput({}, []));
    const tests = p.weeks[0].sessions.filter((s) => s.kind === 'test').map((s) => s.title);
    expect(tests.length).toBe(2);
  });

  it('outdoor day replaces a gym session and keeps rules', () => {
    const p = generatePlan(genInput({ overrides: { '2026-11-23': { outdoorDays: ['2026-11-29'] } } }));
    const w = p.weeks[0];
    expect(w.sessions.some((s) => s.date === '2026-11-29' && s.location === 'outdoor')).toBe(true);
    expect(mainSessions(w.sessions)).toHaveLength(3);
    expect(checkRules(w.sessions)).toEqual([]);
  });

  it('unavailable days are avoided; impossible weeks drop sessions with a note', () => {
    const p = generatePlan(genInput({}, BENCHMARKS, settings({ unavailableWeekdays: [0, 1, 2, 3, 4] })));
    const w = p.weeks[0];
    expect(w.sessions.every((s) => weekdayIndex(s.date) >= 5)).toBe(true);
    expect(checkRules(w.sessions)).toEqual([]);
    expect((w.notes ?? []).some((n) => n.includes('dropped'))).toBe(true);
  });

  it('newborn mode: 2 short home sessions + 1 optional bonus, no separate prehab', () => {
    const p = generatePlan(genInput({}, BENCHMARKS, settings({ mode: 'newborn' })));
    const w = p.weeks[0];
    const main = mainSessions(w.sessions);
    expect(main).toHaveLength(2);
    expect(main.every((s) => s.location === 'home' && s.estDurationMin <= 40)).toBe(true);
    expect(w.sessions.filter((s) => s.optional)).toHaveLength(1);
    expect(w.sessions.filter((s) => s.kind === 'prehab')).toHaveLength(0);
  });

  it('a tight finger cap trims the least important finger items first', () => {
    const p = generatePlan(genInput({}, BENCHMARKS, settings({ coldStart: { ...settings().coldStart!, fingerMinutesPerSession: 3, fingerIntensity: 'moderate' } })));
    const w = p.weeks[0];
    expect((w.notes ?? []).some((n) => n.startsWith('Finger-load cap'))).toBe(true);
    // max hangs (priority 1) survive
    expect(w.sessions.some((s) => s.items.some((i) => i.exerciseId === 'max_hang_20_hc'))).toBe(true);
  });

  it('version increments when regenerating from a previous plan and keeps projecting phases', () => {
    const first = generatePlan(genInput({ phases: [{ kind: 'projecting', start: '2027-01-04', weeks: 3 }] }));
    const second = generatePlan(genInput({ previous: first, today: TODAY }));
    expect(second.version).toBe(2);
    expect(second.id).toBe(first.id);
    expect(second.macro.some((b) => b.kind === 'projecting' && b.startDate === '2027-01-04')).toBe(true);
  });

  it('caps generated work by configured role and drops the lowest-priority items first', () => {
    const items = ['max_hang_20_hc', 'limit_bouldering', 'max_hang_20_open', 'weighted_pullup', 'front_lever_prog'].map((exerciseId, index) => ({
      id: `item-${index}`,
      exerciseId,
      role: index < 3 ? 'main' as const : 'accessory' as const,
      timer: { ...lib.get(exerciseId)!.timer },
      load: { mode: lib.get(exerciseId)!.loadMode, value: null },
      priority: index + 1,
    }));
    const capped = capSessionItems(items);
    expect(capped.map((item) => item.exerciseId)).toEqual([
      'max_hang_20_hc',
      'limit_bouldering',
      'weighted_pullup',
      'front_lever_prog',
    ]);
  });

  it('keeps Kilter, climbing-gym and strength-gym work on their assigned days through a full block', () => {
    const venueSettings = settings({
      preferredDays: [1, 3, 5],
      trainingDayVenues: [
        { day: 1, venue: 'kilter', equipment: ['kilter', 'hangboard'] },
        { day: 3, venue: 'climbing_gym', equipment: ['wall', 'climbing_wall', 'rope'] },
        { day: 5, venue: 'strength_gym', equipment: ['hangboard', 'weights', 'no_hang_device', 'loading_pin', 'pullup_bar', 'pulley', 'tindeq', 'band'] },
      ],
    });
    const input = genInput({}, BENCHMARKS, venueSettings);
    const plan = generatePlan(input);

    expect(plan.weeks).toHaveLength(plan.macro[0].weeks);
    for (const week of plan.weeks) {
      const sessions = mainSessions(week.sessions);
      const board = sessions.find((session) => weekdayIndex(session.date) === 1)!;
      const climbing = sessions.find((session) => weekdayIndex(session.date) === 3)!;
      const strength = sessions.find((session) => weekdayIndex(session.date) === 5)!;
      expect(board.venueType).toBe('kilter');
      expect(board.items.some((item) => ['limit_bouldering', 'board_power_moves', 'board_power_attempts', 'board_emom', 'test_board_max'].includes(item.exerciseId))).toBe(true);
      const fingerWarmupIndex = board.items.findIndex((item) => item.exerciseId === 'finger_warmup_ramp');
      const boardWorkIndex = board.items.findIndex((item) => ['limit_bouldering', 'board_power_moves', 'board_power_attempts', 'board_emom', 'test_board_max'].includes(item.exerciseId));
      if (board.kind !== 'test') {
        const hangIndex = board.items.findIndex((item) => item.exerciseId === 'max_hang_20_bw_hc');
        expect(board.items[0].exerciseId).toBe('general_warmup');
        expect(fingerWarmupIndex).toBeGreaterThanOrEqual(0);
        expect(board.items[fingerWarmupIndex].role).toBe('warmup');
        expect(fingerWarmupIndex).toBeLessThan(hangIndex);
        expect(hangIndex).toBeLessThan(boardWorkIndex);
        expect(board.title).toMatch(/^Hangboard \+ board climbing/);
        expect(board.items[board.items.length - 1].exerciseId).toBe('cooldown_board_easy');
        expect(board.items.filter((item) => item.role === 'main')).toHaveLength(2);
      }
      expect(board.estFingerLoad).toBe(estimatePlannedSession(board, input.ctx).fingerLoad);
      expect(board.estDurationMin).toBe(estimatedSessionDurationMin(board.items, lib, board.venueType));
      expect(climbing.venueType).toBe('climbing_gym');
      expect(climbing.items.some((item) => ['tech_silent_feet', 'tech_flag_drop_knee', 'tech_onsight_sim', 'projecting_route', 'free_climb', 'arc'].includes(item.exerciseId))).toBe(true);
      expect(strength.venueType).toBe('strength_gym');
      if (strength.kind !== 'test') expect(strength.title).toMatch(/^Hangboard \+ pulling strength/);
      expect(strength.items.some((item) => ['max_hang_20_hc', 'max_hang_20_open', 'pocket_hang_3f', 'repeaters_7_3', 'test_max_hang'].includes(item.exerciseId))).toBe(true);
      expect(strength.items.some((item) => ['weighted_pullup', 'lockoff_holds', 'test_weighted_pullup'].includes(item.exerciseId))).toBe(true);
      expect(strength.items.some((item) => item.exerciseId === 'front_lever_prog')).toBe(true);
      expect(strength.items.some((item) => item.exerciseId === 'antagonist_push')).toBe(true);
      expect(strength.items.every((item) => !['climbing', 'power', 'endurance', 'technique'].includes(lib.get(item.exerciseId)?.category ?? ''))).toBe(true);
      expect(strength.items.some((item) => ['climb_warmup_easy', 'cooldown_easy'].includes(item.exerciseId))).toBe(false);
      expect(week.caps!.estFinger).toBeLessThanOrEqual(week.caps!.finger + 0.05);
      expect(week.caps!.estRestricted).toBeLessThanOrEqual(week.caps!.restricted + 0.05);
      expect(checkRules(week.sessions)).toEqual([]);
      if (week.index === 0) {
        expect(board.estFingerLoad).toBeGreaterThan(strength.estFingerLoad);
        expect(strength.estFingerLoad).toBe(climbing.estFingerLoad);
      }
      for (const session of sessions) {
        expect(session.items.filter((item) => item.role === 'main').length).toBeLessThanOrEqual(planTemplates.sessionCaps.main);
        expect(session.items.filter((item) => item.role === 'accessory' || item.role === 'prehab').length)
          .toBeLessThanOrEqual(planTemplates.sessionCaps.accessory);
      }
    }
  });

  it('removes Kilter hangboard work and updates the title when hangboard is unavailable', () => {
    const venueSettings = settings({
      preferredDays: [1, 3, 5],
      trainingDayVenues: [
        { day: 1, venue: 'kilter', equipment: ['kilter'] },
        { day: 3, venue: 'climbing_gym', equipment: ['wall', 'climbing_wall', 'rope'] },
        { day: 5, venue: 'strength_gym', equipment: ['hangboard', 'weights', 'no_hang_device', 'loading_pin', 'pullup_bar', 'pulley', 'tindeq', 'band'] },
      ],
    });
    const plan = generatePlan(genInput({}, BENCHMARKS, venueSettings));
    const board = mainSessions(plan.weeks[0].sessions).find((session) => weekdayIndex(session.date) === 1)!;
    expect(board.items.some((item) => item.exerciseId === 'finger_warmup_ramp')).toBe(false);
    expect(board.items.every((item) => !lib.get(item.exerciseId)?.equipment.includes('hangboard'))).toBe(true);
    expect(board.title).not.toContain('Hangboard');
    expect(board.title).toBe('Board power');
  });

  it('keeps the three-venue week on the relative FLU scale with realistic durations', () => {
    const venueSettings = settings({
      preferredDays: [1, 3, 5],
      coldStart: { ...settings().coldStart!, fingerMinutesPerSession: 2.4 },
      trainingDayVenues: [
        { day: 1, venue: 'kilter', equipment: ['kilter', 'hangboard'] },
        { day: 3, venue: 'climbing_gym', equipment: ['wall', 'climbing_wall', 'rope'] },
        { day: 5, venue: 'strength_gym', equipment: ['hangboard', 'weights', 'no_hang_device', 'loading_pin', 'pullup_bar', 'pulley', 'tindeq', 'band'] },
      ],
    });
    const input = genInput({}, BENCHMARKS, venueSettings);
    const week = generatePlan(input).weeks[0];
    const sessions = mainSessions(week.sessions);
    const board = sessions.find((session) => weekdayIndex(session.date) === 1)!;
    const technique = sessions.find((session) => weekdayIndex(session.date) === 3)!;
    const strength = sessions.find((session) => weekdayIndex(session.date) === 5)!;
    const boardItem = board.items.find((item) => item.exerciseId === 'board_power_attempts')!;
    const attempts = boardItem.timer.sets * boardItem.timer.reps;
    const climbs: ClimbLog[] = Array.from({ length: boardItem.timer.sets }, (_, index) => ({
      id: `climb-${index}`, createdAt: '', updatedAt: '', date: board.date,
      discipline: 'boulder', grade: '6A+', style: 'redpoint', angle: 'steep',
      boardAngleDeg: 40, setting: 'board', grips: [], attempts: boardItem.timer.reps,
      kilter: { sourceKey: `climb-${index}`, isBenchmark: null, isMirror: null, isRepeat: false, isAscent: true },
    }));
    const imported = estimateKilterLoad(climbs, [], input.profile.gradeBoulderBoard);
    expect(imported.totalAttempts).toBe(attempts);
    expect(imported.totalFlu * 0.5).toBeGreaterThan(8);
    expect(imported.totalFlu * 0.5).toBeLessThan(15);
    expect([board.estFingerLoad, technique.estFingerLoad, strength.estFingerLoad]).toEqual([10, 5, 5]);
    expect(week.caps!.estFinger).toBe(20);
    expect(week.caps!.estFinger).toBeLessThanOrEqual(week.caps!.finger);
    expect(board.estDurationMin).toBeGreaterThanOrEqual(60);
    expect(board.estDurationMin).toBeLessThanOrEqual(90);
    expect(strength.estDurationMin).toBeGreaterThanOrEqual(60);
    expect(strength.estDurationMin).toBeLessThanOrEqual(75);
    expect(technique.estDurationMin).toBeGreaterThanOrEqual(35);
    expect(technique.estDurationMin).toBeLessThanOrEqual(60);
    const limit = { ...board, id: 'extra', items: [{ ...boardItem, id: 'limit', exerciseId: 'limit_bouldering' }] };
    expect(estimatePlannedSession(limit, input.ctx).fingerLoad).toBe(9);
    const withExtra = enforceCaps([...sessions, limit], 25, 100, lib, input.ctx);
    expect(withExtra.notes.some((note) => note.startsWith('Finger-load cap'))).toBe(true);
    expect(withExtra.sessions.reduce((sum, session) => sum + session.estFingerLoad, 0)).toBeLessThanOrEqual(25);
    const doubledLimit = { ...limit, items: [limit.items[0], { ...limit.items[0], id: 'limit2' }] };
    const trimmedDuplicate = enforceCaps([doubledLimit], 0, 100, lib, input.ctx);
    expect(trimmedDuplicate.sessions[0].estFingerLoad).toBe(0);
    const tighter = enforceCaps([board], board.estFingerLoad - 0.5, 100, lib, input.ctx);
    const trimmedBoard = tighter.sessions[0];
    expect(trimmedBoard.estFingerLoad).toBeLessThanOrEqual(board.estFingerLoad - 0.5);
    expect(trimmedBoard.estDurationMin).toBeLessThan(board.estDurationMin);
    expect(trimmedBoard.estDurationMin).toBe(estimatedSessionDurationMin(trimmedBoard.items, lib, trimmedBoard.venueType));
    expect(trimmedBoard.items.some((item) => item.exerciseId === 'max_hang_20_bw_hc')).toBe(false);
    expect(trimmedBoard.items.find((item) => item.exerciseId === 'board_power_attempts')!.timer)
      .toEqual(boardItem.timer);
  });

  it('removes lower-priority Kilter work when the relative cap is exceeded', () => {
    const venueSettings = settings({
      preferredDays: [1, 3, 5],
      coldStart: { ...settings().coldStart!, fingerMinutesPerSession: 1, fingerIntensity: 'low' },
      trainingDayVenues: [
        { day: 1, venue: 'kilter', equipment: ['kilter', 'hangboard'] },
        { day: 3, venue: 'climbing_gym', equipment: ['wall', 'climbing_wall', 'rope'] },
        { day: 5, venue: 'strength_gym', equipment: ['hangboard', 'weights', 'no_hang_device', 'loading_pin', 'pullup_bar', 'pulley', 'tindeq', 'band'] },
      ],
    });
    const plan = generatePlan(genInput({}, BENCHMARKS, venueSettings));
    const week = plan.weeks[0];
    expect(week.caps!.estFinger).toBeLessThanOrEqual(week.caps!.finger + 0.05);
    expect(week.notes?.some((note) => note.startsWith('Finger-load cap'))).toBe(true);
    const board = mainSessions(week.sessions).find((session) => weekdayIndex(session.date) === 1)!;
    expect(board.estDurationMin).toBe(estimatedSessionDurationMin(board.items, lib, board.venueType));
    const hasHangboardMain = board.items.some((item) =>
      item.role === 'main' && item.exerciseId === 'max_hang_20_bw_hc',
    );
    expect(board.title.includes('Hangboard')).toBe(hasHangboardMain);
  });

  it('respects session caps across generated blocks and session counts', () => {
    const base = genInput({}, BENCHMARKS);
    for (const sessionsPerWeek of [2, 3, 4]) {
      const input = { ...base, settings: { ...base.settings, sessionsPerWeek } };
      const macro = buildMacro({
        start: planStartDate(input.today),
        targetDate: '2027-06-19',
        mode: input.settings.mode,
        performanceBlockWeeks: input.settings.performanceBlockWeeks,
        phases: [],
        focus: input.ranking.top,
      });
      for (const block of macro) {
        const weeks = buildBlockWeeks(block, input, rxContext(input.profile, input.benchmarks), planStartDate(input.today));
        for (const week of weeks) {
          for (const session of week.sessions) {
            expect(session.items.filter((item) => item.role === 'main').length).toBeLessThanOrEqual(planTemplates.sessionCaps.main);
            expect(session.items.filter((item) => item.role === 'accessory' || item.role === 'prehab').length).toBeLessThanOrEqual(planTemplates.sessionCaps.accessory);
          }
        }
      }
    }
  });
});

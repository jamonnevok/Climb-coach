import { describe, expect, it } from 'vitest';
import type { ClimbLog, SessionLog } from '../src/data/schema';
import { estimateKilterLoad } from '../src/engine/kilterLoad';

function kilterClimb(
  id: string,
  options: Partial<Pick<ClimbLog, 'date' | 'grade' | 'attempts' | 'boardAngleDeg' | 'style' | 'board'>> & {
    isAscent?: boolean;
    isRepeat?: boolean;
    sourceKey?: string;
  } = {},
): ClimbLog {
  const isAscent = options.isAscent ?? options.style !== 'attempt';
  return {
    id,
    createdAt: '',
    updatedAt: '',
    date: options.date ?? '2026-11-20',
    name: id,
    discipline: 'boulder',
    grade: options.grade ?? '6B+',
    style: options.style ?? (isAscent ? 'redpoint' : 'attempt'),
    angle: 'steep',
    boardAngleDeg: options.boardAngleDeg ?? 40,
    setting: 'board',
    board: options.board ?? 'Kilter',
    grips: [],
    attempts: options.attempts ?? 1,
    kilter: {
      sourceKey: options.sourceKey ?? `kilter:${id}`,
      isBenchmark: null,
      isMirror: null,
      isRepeat: options.isRepeat ?? false,
      isAscent,
    },
  };
}

function session(date: string): SessionLog {
  return {
    id: `manual-${date}`,
    createdAt: '',
    updatedAt: '',
    date,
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
}

const estimate = (climbs: ClimbLog[], sessions: SessionLog[] = []) =>
  estimateKilterLoad(climbs, sessions, '6B+');

describe('Kilter estimated finger load', () => {
  it('increases with grade relative to the profile board grade', () => {
    const easy = estimate([kilterClimb('easy', { grade: '6A' })]).days[0].problems[0];
    const hard = estimate([kilterClimb('hard', { grade: '6C' })]).days[0].problems[0];
    expect(hard.gradeFactor).toBeGreaterThan(easy.gradeFactor);
    expect(hard.flu).toBeGreaterThan(easy.flu);
  });

  it('uses a bounded configurable angle curve with steeper angles increasing estimates', () => {
    const at20 = estimate([kilterClimb('20', { boardAngleDeg: 20 })]).days[0].problems[0];
    const at30 = estimate([kilterClimb('30', { boardAngleDeg: 30 })]).days[0].problems[0];
    const at40 = estimate([kilterClimb('40', { boardAngleDeg: 40 })]).days[0].problems[0];
    const at45 = estimate([kilterClimb('45', { boardAngleDeg: 45 })]).days[0].problems[0];
    const at50 = estimate([kilterClimb('50', { boardAngleDeg: 50 })]).days[0].problems[0];
    const at60 = estimate([kilterClimb('60', { boardAngleDeg: 60 })]).days[0].problems[0];
    expect(at20.angleFactor).toBeLessThan(at40.angleFactor);
    expect(at30.angleFactor).toBeLessThan(at40.angleFactor);
    expect(at45.angleFactor).toBeGreaterThan(at40.angleFactor);
    expect(at50.angleFactor).toBeGreaterThan(at45.angleFactor);
    expect(at60.angleFactor).toBeGreaterThan(at40.angleFactor);
    expect(at20.flu).toBeLessThan(at40.flu);
    expect(at60.flu).toBeGreaterThan(at40.flu);
  });

  it('increases with tries but caps the per-problem attempt effect', () => {
    const one = estimate([kilterClimb('one', { attempts: 1 })]).days[0].problems[0];
    const five = estimate([kilterClimb('five', { attempts: 5 })]).days[0].problems[0];
    const capped = estimate([kilterClimb('capped', { attempts: 100_000 })]).days[0].problems[0];
    const atCap = estimate([kilterClimb('at-cap', { attempts: 8 })]).days[0].problems[0];
    expect(five.flu).toBeGreaterThan(one.flu);
    expect(capped.estimatedAttempts).toBe(8);
    expect(capped.flu).toBe(atCap.flu);
    expect(capped.flu).toBeLessThanOrEqual(36);
  });

  it('gives failed tries a positive estimate and a distinct non-ascent factor', () => {
    const failed = estimate([kilterClimb('failed', { isAscent: false, attempts: 2 })]).days[0].problems[0];
    const sent = estimate([kilterClimb('sent', { isAscent: true, attempts: 2 })]).days[0].problems[0];
    expect(failed.flu).toBeGreaterThan(0);
    expect(failed.ascentFactor).toBeGreaterThan(sent.ascentFactor);
    expect(failed.flu).toBeGreaterThan(sent.flu);
  });

  it('assigns a one-try flash less total load than a multi-try hard failure', () => {
    const flash = estimate([kilterClimb('flash', { grade: '6B+', attempts: 1, isAscent: true })]).days[0].problems[0];
    const hardFailure = estimate([kilterClimb('hard-failure', { grade: '7A', attempts: 5, isAscent: false })]).days[0].problems[0];
    expect(flash.flu).toBeLessThan(hardFailure.flu);
  });

  it('retains a repeat load with the configurable repeat factor', () => {
    const first = estimate([kilterClimb('first', { attempts: 3 })]).days[0].problems[0];
    const repeat = estimate([kilterClimb('repeat', { attempts: 3, isRepeat: true })]).days[0].problems[0];
    expect(repeat.flu).toBeGreaterThan(0);
    expect(repeat.repeatFactor).toBe(0.65);
    expect(repeat.flu).toBeLessThan(first.flu);
  });

  it('uses prior board sends for relative level, but falls back conservatively with sparse history', () => {
    const priorSends = [
      kilterClimb('prior-1', { date: '2026-11-17', grade: '6A' }),
      kilterClimb('prior-2', { date: '2026-11-18', grade: '6B' }),
      kilterClimb('prior-3', { date: '2026-11-19', grade: '6B+' }),
    ];
    const relative = estimate([...priorSends, kilterClimb('target', { grade: '6C' })]).days.at(-1)!.problems[0];
    expect(relative.referenceGrade).toBe('6B+');
    expect(relative.confidence).toBe('low');
    expect(relative.explanations.join(' ')).toContain('Above the reference send grade');

    const sparse = estimate([
      kilterClimb('one-prior', { date: '2026-11-19', grade: '7A' }),
      kilterClimb('same-day-send', { grade: '9A' }),
      kilterClimb('target', { grade: '6A' }),
    ]).days.flatMap((day) => day.problems).find((problem) => problem.climbId === 'target')!;
    expect(sparse.referenceGrade).toBe('6B+');
    expect(sparse.confidence).toBe('low');
    expect(sparse.explanations.join(' ')).toContain('Sparse recent board-send history');
  });

  it('exposes its factors and states which FLU inputs are only proxies', () => {
    const problem = estimate([kilterClimb('explain', { attempts: 2, isRepeat: true, isAscent: false })]).days[0].problems[0];
    expect(problem).toMatchObject({
      gradeFactor: expect.any(Number),
      angleFactor: expect.any(Number),
      attemptFactor: 2,
      repeatFactor: 0.65,
      ascentFactor: 1.1,
      flu: expect.any(Number),
    });
    expect(problem.explanations.join(' ')).toContain('0.4 min-per-boulder-attempt proxy');
    expect(problem.explanations.join(' ')).toContain('neither contact time nor grip is measured by Kilter');
    expect(problem.explanations.join(' ')).toContain('tries_total is not added');
  });

  it('groups deterministically by calendar date, reports manual overlap, and deduplicates source keys', () => {
    const climbs = [
      kilterClimb('first', { date: '2026-11-20' }),
      kilterClimb('duplicate', { date: '2026-11-20', sourceKey: 'kilter:first' }),
      kilterClimb('another', { date: '2026-11-20', boardAngleDeg: 45 }),
      kilterClimb('next-day', { date: '2026-11-21' }),
    ];
    const result = estimate(climbs, [session('2026-11-20')]);
    expect(result.source).toBe('kilter-estimate');
    expect(result.days.map((day) => day.date)).toEqual(['2026-11-20', '2026-11-21']);
    expect(result.days[0].problems).toHaveLength(2);
    expect(result.days[0].angles).toEqual([40, 45]);
    expect(result.days[0]).toMatchObject({ possibleManualOverlap: true, manualSessionCount: 1 });
    expect(result.days[1].possibleManualOverlap).toBe(false);
  });

  it('does not replace or combine the logged SessionLog finger load', () => {
    const manual = session('2026-11-20');
    const result = estimate([kilterClimb('overlap')], [manual]);
    expect(result.days[0].possibleManualOverlap).toBe(true);
    expect(manual.fingerLoad).toBe(17);
    expect(result.days[0].flu).not.toBe(manual.fingerLoad);
    expect(result.totalFlu).toBe(result.days[0].flu);
  });
});

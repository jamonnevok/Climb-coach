import { describe, expect, it } from 'vitest';
import type { InjuryEpisode, Plan, PlannedItem, PlannedSession } from '../src/data/schema';
import { buildLibrary } from '../src/engine/library';
import { combineInjuryConstraints, constraintForInjury } from '../src/engine/injuryConstraints';
import { reconcilePlanForInjuries } from '../src/engine/injuryPlanReconciler';
import { estimatePlannedSession } from '../src/engine/load';
import { addItem, allSessions, removeItem, swapExercise, updateItem } from '../src/engine/planOps';
import { generatePlan } from '../src/engine/planGenerator';
import { BENCHMARKS, genInput, settings, TODAY } from './fixtures';
import { addDays } from '../src/lib/dates';

const input = genInput();
const lib = buildLibrary();
const ctx = input.ctx;

function pulley(stage: number): InjuryEpisode {
  return {
    id: 'pulley',
    createdAt: '',
    updatedAt: '',
    start: TODAY,
    end: null,
    location: { region: 'finger', side: 'right', finger: 'middle', structure: 'A2' },
    cause: 'overuse',
    protocolId: 'pulley_strain',
    protocolStage: stage,
    recoveryAccepted: true,
    status: 'active',
  };
}

function item(exerciseId: string, id: string, value: number): PlannedItem {
  const ex = lib.get(exerciseId)!;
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

function itemDurationSeconds(item: PlannedItem): number {
  const timer = item.timer;
  return timer.totalS ?? (
    timer.sets * timer.reps * timer.workS +
    timer.sets * Math.max(0, timer.reps - 1) * timer.restS +
    Math.max(0, timer.sets - 1) * timer.setRestS
  );
}

function addTestSessions(plan: Plan) {
  const future = allSessions(plan).find((s) => s.status === 'planned' && s.date >= TODAY && s.kind !== 'prehab')!;
  const done: PlannedSession = {
    ...allSessions(plan).find((s) => s.id !== future.id && s.kind !== 'prehab')!,
    status: 'done',
    logId: 'saved-log',
  };
  const past: PlannedSession = {
    ...allSessions(plan).find((s) => s.id !== future.id && s.id !== done.id && s.kind !== 'prehab')!,
    date: '2026-11-22',
  };
  const customized: PlannedSession = {
    ...future,
    title: 'User-edited session',
    items: [
      item('tendon_iso_low', 'source-iso', 30),
      item('weighted_pullup', 'source-pull', 17.5),
    ],
  };
  const next = {
    ...plan,
    weeks: plan.weeks.map((week) => ({
      ...week,
      sessions: week.sessions.map((session) =>
        session.id === future.id ? customized :
          session.id === done.id ? done :
            session.id === past.id ? past : session,
      ),
    })),
  };
  return { plan: next, future: customized, done, past };
}

describe('injury plan reconciler', () => {
  it('keeps recovery loading on a compatible venue and within the exercise caps', () => {
    const venueInput = genInput({}, BENCHMARKS, settings({
      preferredDays: [1, 3, 5],
      trainingDayVenues: [
        { day: 1, venue: 'kilter', equipment: ['kilter', 'hangboard'] },
        { day: 3, venue: 'climbing_gym', equipment: ['wall', 'climbing_wall', 'rope'] },
        { day: 5, venue: 'strength_gym', equipment: ['hangboard', 'weights', 'no_hang_device', 'loading_pin', 'pullup_bar', 'pulley', 'tindeq', 'band'] },
      ],
    }));
    const plan = generatePlan(venueInput);
    const stageTwo = combineInjuryConstraints([constraintForInjury(pulley(2))!])!;
    const reconciled = reconcilePlanForInjuries(plan, stageTwo, TODAY, lib, ctx).plan;
    const sessions = allSessions(reconciled);
    const recoverySessions = sessions.filter((session) =>
      session.items.some((planned) => planned.exerciseId === 'pulley_rehab_nohang_iso'),
    );

    expect(recoverySessions.length).toBeGreaterThan(0);
    expect(recoverySessions.every((session) => session.venueType === 'strength_gym')).toBe(true);
    for (const recoveryExerciseId of stageTwo.recoveryExerciseIds) {
      expect(sessions.some((session) => session.items.some((planned) => planned.exerciseId === recoveryExerciseId))).toBe(true);
    }
    for (const session of sessions) {
      expect(session.items.filter((planned) => planned.role === 'main').length).toBeLessThanOrEqual(2);
      expect(session.items.filter((planned) => planned.role === 'accessory' || planned.role === 'prehab').length)
        .toBeLessThanOrEqual(2);
      if (session.venueType === 'strength_gym') {
        expect(session.items.every((planned) => !['climbing', 'power', 'endurance', 'technique'].includes(lib.get(planned.exerciseId)?.category ?? ''))).toBe(true);
      }
    }
    for (const week of reconciled.weeks) {
      expect(week.caps!.estFinger).toBeLessThanOrEqual(week.caps!.finger + 0.05);
      expect(week.caps!.estRestricted).toBeLessThanOrEqual(week.caps!.restricted + 0.05);
    }
    const recoveryDates = recoverySessions.map((session) => session.date).sort();
    for (let index = 1; index < recoveryDates.length; index += 1) {
      expect(recoveryDates[index] >= addDays(recoveryDates[index - 1], 2)).toBe(true);
    }
  });

  it('is idempotent and preserves the unmodified baseline for stage relaxation', () => {
    const { plan, future } = addTestSessions(generatePlan(input));
    const stageOne = combineInjuryConstraints([constraintForInjury(pulley(1))!])!;
    const stageFour = combineInjuryConstraints([constraintForInjury(pulley(4))!])!;

    const protectedPlan = reconcilePlanForInjuries(plan, stageOne, TODAY, lib, ctx);
    const protectedSession = allSessions(protectedPlan.plan).find((s) => s.id === future.id)!;
    expect(protectedSession.injuryBaseline?.items.map((i) => i.exerciseId)).toEqual(['tendon_iso_low', 'weighted_pullup']);
    expect(protectedSession.items.some((i) => i.exerciseId === 'tendon_iso_low')).toBe(false);
    expect(protectedSession.items.find((i) => i.id === 'source-pull')?.load.value).toBe(17.5);
    const stageOneNote = protectedPlan.plan.weeks.find((week) => week.sessions.some((s) => s.id === future.id))!.notes!.find((note) => note.startsWith('Injury adaptation:'))!;
    expect(stageOneNote).toContain('removed:');
    expect(stageOneNote).toContain('retained:');

    const reintroduced = reconcilePlanForInjuries(protectedPlan.plan, stageFour, TODAY, lib, ctx);
    const repeated = reconcilePlanForInjuries(reintroduced.plan, stageFour, TODAY, lib, ctx);
    const restored = allSessions(reintroduced.plan).find((s) => s.id === future.id)!;
    expect(restored.title).not.toContain('(injury adapted)');
    expect(restored.injuryAdapted).toBe(true);
    expect(restored.items.find((i) => i.id === 'source-iso')?.load.value).toBe(21);
    const stageFourNote = reintroduced.plan.weeks.find((week) => week.sessions.some((s) => s.id === future.id))!.notes!.find((note) => note.startsWith('Injury adaptation:'))!;
    expect(stageFourNote).toContain('modified:');
    expect(stageFourNote).toContain('retained:');
    expect(repeated.plan).toEqual(reintroduced.plan);
    expect(repeated.changed).toBe(false);
  });

  it('restores baseline title and items when the constraint is removed', () => {
    const { plan, future } = addTestSessions(generatePlan(input));
    const stageOne = combineInjuryConstraints([constraintForInjury(pulley(1))!])!;
    const protectedPlan = reconcilePlanForInjuries(plan, stageOne, TODAY, lib, ctx);

    const restoredPlan = reconcilePlanForInjuries(protectedPlan.plan, null, TODAY, lib, ctx);
    const restored = allSessions(restoredPlan.plan).find((s) => s.id === future.id)!;
    expect(restored.injuryBaseline).toBeUndefined();
    expect(restored.title).toBe('User-edited session');
    expect(restored.items).toEqual(future.items);
  });

  it('inserts Stage 1 mobility and reallocates removed training time safely', () => {
    const plan = generatePlan(input);
    const target = allSessions(plan).find((s) => s.status === 'planned' && s.date >= TODAY && s.kind !== 'prehab')!;
    const baseline: PlannedSession = {
      ...target,
      title: 'Any baseline template',
      estDurationMin: 60,
      items: [
        item('max_hang_20_hc', 'baseline-hang', 20),
        item('limit_bouldering', 'baseline-climb', 0),
        item('weighted_pullup', 'baseline-pull', 10),
        item('front_lever_prog', 'baseline-core', 0),
      ],
    };
    const sourcePlan: Plan = {
      ...plan,
      weeks: plan.weeks.map((week) => ({
        ...week,
        sessions: week.sessions.map((session) => session.id === target.id ? baseline : session),
      })),
    };
    const stageOne = combineInjuryConstraints([constraintForInjury(pulley(1))!])!;
    const adaptedPlan = reconcilePlanForInjuries(sourcePlan, stageOne, TODAY, lib, ctx).plan;
    const adapted = allSessions(adaptedPlan).find((session) => session.id === target.id)!;
    const ids = adapted.items.map((planned) => planned.exerciseId);
    const added = ids.filter((id) => !baseline.items.some((planned) => planned.exerciseId === id));

    expect(ids).not.toContain('max_hang_20_hc');
    expect(ids).not.toContain('limit_bouldering');
    expect(ids).toContain('tendon_glides');
    expect(ids).not.toContain('pulley_rehab_nohang_iso');
    expect(added.some((id) => id !== 'tendon_glides')).toBe(true);
    expect(new Set(ids).size).toBe(ids.length);
    expect(adapted.estDurationMin).toBeLessThanOrEqual(baseline.estDurationMin);
    expect(adapted.items.reduce((sum, planned) => sum + itemDurationSeconds(planned), 0))
      .toBeLessThanOrEqual(baseline.estDurationMin * 60);
    expect(adapted.estFingerLoad).toBeLessThan(estimatePlannedSession(baseline, ctx).fingerLoad * 0.5);
    expect(adapted.title).toBe('Pulling strength + core');
    expect(adapted.title).not.toContain('(injury adapted)');
    expect(adapted.injuryAdapted).toBe(true);
    expect(allSessions(adaptedPlan).some((session) =>
      session.items.some((planned) => planned.exerciseId === 'tendon_glides') &&
      session.title === 'Recovery + mobility',
    )).toBe(true);

    for (const planned of adapted.items) {
      const exercise = lib.get(planned.exerciseId)!;
      expect(stageOne.blockedGrips).not.toContain(planned.grip ?? exercise.defaultGrip);
      expect(['none', 'low', 'moderate', 'high', 'max'].indexOf(exercise.fingerIntensity))
        .toBeLessThanOrEqual(['none', 'low', 'moderate', 'high', 'max'].indexOf(stageOne.maxFingerIntensity));
    }

    const stageTwo = combineInjuryConstraints([constraintForInjury(pulley(2))!])!;
    const stageTwoPlan = reconcilePlanForInjuries(adaptedPlan, stageTwo, TODAY, lib, ctx).plan;
    const stageTwoSessions = allSessions(stageTwoPlan);
    expect(stageTwoSessions.some((session) => session.items.some((planned) => planned.exerciseId === 'pulley_rehab_nohang_iso'))).toBe(true);
    expect(stageTwoSessions.some((session) => session.items.some((planned) => planned.exerciseId === 'pulley_rehab_easy_climbing'))).toBe(false);
    for (const stageTwoSession of stageTwoSessions) {
      expect(new Set(stageTwoSession.items.map((planned) => planned.exerciseId)).size)
        .toBe(stageTwoSession.items.length);
    }
    expect(reconcilePlanForInjuries(stageTwoPlan, stageTwo, TODAY, lib, ctx).plan).toEqual(stageTwoPlan);
    const loadingDates = stageTwoSessions
      .filter((session) => session.items.some((planned) => planned.exerciseId === 'pulley_rehab_nohang_iso'))
      .map((session) => session.date)
      .sort();
    for (let index = 1; index < loadingDates.length; index += 1) {
      expect(loadingDates[index] >= addDays(loadingDates[index - 1], 2)).toBe(true);
    }

    const stageThree = combineInjuryConstraints([constraintForInjury(pulley(3))!])!;
    const stageThreePlan = reconcilePlanForInjuries(sourcePlan, stageThree, TODAY, lib, ctx).plan;
    expect(allSessions(stageThreePlan).some((session) =>
      session.items.some((planned) => planned.exerciseId === 'pulley_rehab_easy_climbing'),
    )).toBe(true);

    const stop = {
      ...stageTwo,
      severity: 'stop' as const,
      recoveryExerciseIds: [],
      maxFingerIntensity: 'none' as const,
      allowedGrips: [],
      loadFactor: 0,
    };
    const stopped = reconcilePlanForInjuries(sourcePlan, stop, TODAY, lib, ctx).plan;
    const stoppedSession = allSessions(stopped).find((session) => session.id === target.id)!;
    expect(stoppedSession.items.map((planned) => planned.exerciseId)).not.toContain('pulley_rehab_nohang_iso');

    const cappedPlan: Plan = {
      ...sourcePlan,
      weeks: sourcePlan.weeks.map((week) => ({
        ...week,
        caps: { ...(week.caps ?? { restricted: 0, estFinger: 0, estRestricted: 0 }), finger: 0 },
      })),
    };
    const capped = reconcilePlanForInjuries(cappedPlan, stageTwo, TODAY, lib, ctx).plan;
    expect(allSessions(capped).some((session) =>
      session.items.some((planned) => planned.exerciseId === 'pulley_rehab_nohang_iso'),
    )).toBe(false);

    const restoredPlan = reconcilePlanForInjuries(adaptedPlan, null, TODAY, lib, ctx).plan;
    const restored = allSessions(restoredPlan).find((session) => session.id === target.id)!;
    expect(restored.title).toBe(baseline.title);
    expect(restored.items).toEqual(baseline.items);
    expect(restored.injuryAdapted).toBeUndefined();
  });

  it('does not reallocate pulling on consecutive days', () => {
    const plan = generatePlan(input);
    const sourceSessions = allSessions(plan)
      .filter((session) => session.status === 'planned' && session.date >= TODAY && session.kind !== 'prehab')
      .slice(0, 2);
    expect(sourceSessions).toHaveLength(2);
    const dates = [addDays(TODAY, 1), addDays(TODAY, 2)];
    const ids = new Set(sourceSessions.map((session) => session.id));
    const sourcePlan: Plan = {
      ...plan,
      weeks: plan.weeks.map((week) => ({
        ...week,
        sessions: week.sessions
          .filter((session) => ids.has(session.id))
          .map((session, index) => ({
            ...session,
            date: dates[index],
            items: [
              item('max_hang_20_hc', `hang-${index}`, 20),
              item('limit_bouldering', `climb-${index}`, 0),
            ],
          })),
      })),
    };
    const stageOne = combineInjuryConstraints([constraintForInjury(pulley(1))!])!;
    const reconciled = reconcilePlanForInjuries(sourcePlan, stageOne, TODAY, lib, ctx).plan;
    const sessions = allSessions(reconciled);
    const pullingSessions = sessions.filter((session) =>
      session.items.some((planned) => lib.get(planned.exerciseId)?.category === 'pull'),
    );
    expect(pullingSessions).toHaveLength(1);
    expect(sessions.map((session) => session.date).sort()).toEqual(dates);
  });

  it('does not alter past or non-planned sessions and recomputes week estimates', () => {
    const { plan, future, done, past } = addTestSessions(generatePlan(input));
    const stageOne = combineInjuryConstraints([constraintForInjury(pulley(1))!])!;
    const result = reconcilePlanForInjuries(plan, stageOne, TODAY, lib, ctx);
    const sessions = allSessions(result.plan);
    expect(sessions.find((s) => s.id === done.id)).toEqual(done);
    expect(sessions.find((s) => s.id === past.id)).toEqual(past);
    expect(sessions.find((s) => s.id === future.id)?.id).toBe(future.id);

    for (const week of result.plan.weeks) {
      if (!week.caps) continue;
      const active = week.sessions.filter((s) => !s.optional);
      expect(week.caps.estFinger).toBeCloseTo(active.reduce((sum, s) => sum + estimatePlannedSession(s, ctx).fingerLoad, 0), 1);
      expect(week.caps.estRestricted).toBeCloseTo(active.reduce((sum, s) => sum + estimatePlannedSession(s, ctx).restrictedGripLoad, 0), 1);
    }
  });

  it('keeps swap, update, add, and remove edits in the unadapted baseline', () => {
    const { plan, future } = addTestSessions(generatePlan(input));
    const stageFour = combineInjuryConstraints([constraintForInjury(pulley(4))!])!;
    const adapted = reconcilePlanForInjuries(plan, stageFour, TODAY, lib, ctx).plan;

    const updated = updateItem(adapted, future.id, 'source-iso', {
      load: { mode: 'target_force_kg', value: 44 },
    }, lib, ctx).plan;
    expect(allSessions(updated).find((s) => s.id === future.id)?.injuryBaseline?.items.find((i) => i.id === 'source-iso')?.load.value).toBe(44);
    const updatedAgain = reconcilePlanForInjuries(updated, stageFour, TODAY, lib, ctx).plan;
    expect(allSessions(updatedAgain).find((s) => s.id === future.id)?.items.find((i) => i.id === 'source-iso')?.load.value).toBe(30.8);

    const withAdded = addItem(adapted, future.id, lib.get('extensor_band')!, lib, ctx).plan;
    const added = allSessions(withAdded).find((s) => s.id === future.id)!;
    const addedId = added.items.find((i) => i.exerciseId === 'extensor_band')!.id;
    expect(added.injuryBaseline?.items.some((i) => i.id === addedId)).toBe(true);
    expect(allSessions(reconcilePlanForInjuries(withAdded, stageFour, TODAY, lib, ctx).plan).find((s) => s.id === future.id)?.items.some((i) => i.id === addedId)).toBe(false);

    const withoutPull = removeItem(adapted, future.id, 'source-pull', lib, ctx).plan;
    expect(allSessions(withoutPull).find((s) => s.id === future.id)?.injuryBaseline?.items.some((i) => i.id === 'source-pull')).toBe(false);
    expect(allSessions(reconcilePlanForInjuries(withoutPull, stageFour, TODAY, lib, ctx).plan).find((s) => s.id === future.id)?.items.some((i) => i.id === 'source-pull')).toBe(false);

    const swapped = swapExercise(adapted, future.id, 'source-iso', lib.get('extensor_band')!, lib, ctx).plan;
    const swappedSession = allSessions(swapped).find((s) => s.id === future.id)!;
    expect(swappedSession.injuryBaseline?.items.some((i) => i.exerciseId === 'extensor_band')).toBe(true);
    expect(swappedSession.injuryBaseline?.items.some((i) => i.id === 'source-iso')).toBe(false);
    expect(allSessions(reconcilePlanForInjuries(swapped, stageFour, TODAY, lib, ctx).plan).find((s) => s.id === future.id)?.items.some((i) => i.exerciseId === 'extensor_band')).toBe(true);
  });
});

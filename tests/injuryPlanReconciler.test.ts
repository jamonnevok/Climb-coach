import { describe, expect, it } from 'vitest';
import type { InjuryEpisode, Plan, PlannedItem, PlannedSession } from '../src/data/schema';
import { buildLibrary } from '../src/engine/library';
import { combineInjuryConstraints, constraintForInjury } from '../src/engine/injuryConstraints';
import { reconcilePlanForInjuries } from '../src/engine/injuryPlanReconciler';
import { estimatePlannedSession } from '../src/engine/load';
import { addItem, allSessions, removeItem, swapExercise, updateItem } from '../src/engine/planOps';
import { generatePlan } from '../src/engine/planGenerator';
import { genInput, TODAY } from './fixtures';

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
    expect(restored.title).toBe('User-edited session (injury adapted)');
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
    expect(allSessions(reconcilePlanForInjuries(withAdded, stageFour, TODAY, lib, ctx).plan).find((s) => s.id === future.id)?.items.some((i) => i.id === addedId)).toBe(true);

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

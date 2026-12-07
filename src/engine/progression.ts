/**
 * CONSISTENCY-FIRST PROGRESSION (proposal only).
 *  - successful, target-matched work -> hold
 *  - comfortably easy work across enough exposures -> offer one bounded step
 *  - completed but hard/incomplete/failed -> hold or conservative regression
 * Finger loads: step = 2.5 % BW, and never more than maxFingerIncreasePctBWPerWeek per week.
 * Finger progression is BLOCKED when finger status is low or recent finger pain > 2/10.
 * "removed_kg" (assisted) progresses by REMOVING LESS assistance.
 */
import { rules as defaultRules, type Rules } from '../config';
import type { ExerciseDef, LoadMode, SessionLog, SetLog } from '../data/schema';

export type ProgressionAction = 'increase' | 'hold' | 'decrease' | 'none';

export interface ProgressionInput {
  exercise: ExerciseDef;
  /** Sets of the most recent session for this exercise. */
  lastSets: SetLog[];
  /** Whether the previous attempt (session before lastSets) also failed. */
  previousFailed: boolean;
  bodyMassKg: number;
  /** Planned/current prescription. */
  current: { mode: LoadMode; value: number | null };
  /** Total increase (kg) already applied this week to this exercise (cap tracking). */
  increaseThisWeekKg?: number;
  fingerStatusLow?: boolean;
  recentFingerPainMax?: number;
  /** Target set or item RPE; when absent, rpeProgressMax is the conservative fallback. */
  targetRpe?: number;
  /** One array of sets per tolerated exposure. The current session may be included. */
  exposures?: SetLog[][];
  review?: SessionLog['review'];
  exposureReviews?: SessionLog['review'][];
  activeRelevantInjury?: boolean;
  readinessPoor?: boolean;
  isDeload?: boolean;
  recentLoadCapExceeded?: boolean;
  highStress?: boolean;
}

export interface ProgressionSuggestion {
  action: ProgressionAction;
  newValue: number | null;
  failed: boolean;
  reason: string;
}

const roundTo = (x: number, step: number) => Math.round(x / step) * step;
const isFinger = (e: ExerciseDef) => e.category === 'finger' || (e.category === 'prehab' && e.fingerIntensity !== 'none');

export function stepFor(ex: ExerciseDef, mode: LoadMode, bodyMassKg: number, r: Rules = defaultRules): number {
  const p = r.progression;
  if (mode === 'target_force_kg') return p.forceStepKg;
  if (isFinger(ex)) return Math.max(p.roundToKg, roundTo((p.fingerStepPctBW / 100) * bodyMassKg, p.roundToKg));
  return p.pullStepKg;
}

export function suggestProgression(input: ProgressionInput, r: Rules = defaultRules): ProgressionSuggestion {
  const { exercise: ex, lastSets, current } = input;
  const p = r.progression;
  const loadable: LoadMode[] = ['added_kg', 'removed_kg', 'target_force_kg', 'percent_bw'];
  if (!loadable.includes(current.mode) || current.value === null) {
    return { action: 'none', newValue: current.value, failed: false, reason: 'Not load-based, or no load set yet (run the test first).' };
  }
  if (!lastSets.length) return { action: 'none', newValue: current.value, failed: false, reason: 'No logged sets yet.' };
  if (input.review?.feeling === 'harder' || input.review?.fingers === 'tender') {
    return { action: 'hold', newValue: current.value, failed: false, reason: 'Session felt harder or fingers were tender: hold progression.' };
  }

  const failed = lastSets.some((s) => !s.completed) || lastSets.some((s) => (s.rpe ?? 0) >= 10);
  const rpes = lastSets.map((s) => s.rpe).filter((x): x is number => typeof x === 'number');
  const meanRpe = rpes.length ? rpes.reduce((a, b) => a + b, 0) / rpes.length : null;
  const step = stepFor(ex, current.mode, input.bodyMassKg, r);
  // Sign: +step means "harder". For removed_kg, harder = less assistance (value decreases).
  const dir = current.mode === 'removed_kg' ? -1 : 1;
  const pctStep = current.mode === 'percent_bw' ? p.fingerStepPctBW : null;

  if (failed) {
    if (input.previousFailed) {
      const reduceKg = current.mode === 'percent_bw' ? p.failReducePct : roundTo(((input.bodyMassKg + (current.mode === 'added_kg' ? current.value : 0)) * p.failReducePct) / 100, p.roundToKg);
      const nv = current.mode === 'removed_kg' ? current.value + reduceKg : current.value - reduceKg;
      return { action: 'decrease', newValue: Math.round(nv * 10) / 10, failed: true, reason: `Second consecutive failed session: reduce by ${p.failReducePct} %.` };
    }
    return { action: 'hold', newValue: current.value, failed: true, reason: 'A set was not completed: hold the load and retry.' };
  }

  if (input.isDeload) {
    return { action: 'hold', newValue: current.value, failed: false, reason: 'Deload week: lower effort is intentional, so progression is held.' };
  }
  if (input.activeRelevantInjury) {
    return { action: 'hold', newValue: current.value, failed: false, reason: 'Active relevant injury: no normal progression is offered.' };
  }
  if (input.readinessPoor) {
    return { action: 'hold', newValue: current.value, failed: false, reason: 'Recovery is low today: progression is held.' };
  }
  if (input.recentLoadCapExceeded) {
    return { action: 'hold', newValue: current.value, failed: false, reason: 'Recent load or spacing limits are elevated: progression is held.' };
  }
  if (isFinger(ex)) {
    if (input.fingerStatusLow) return { action: 'hold', newValue: current.value, failed: false, reason: 'Finger status low: no finger progression.' };
    if ((input.recentFingerPainMax ?? 0) > r.pain.continueMax) {
      return { action: 'hold', newValue: current.value, failed: false, reason: `Recent finger pain ${input.recentFingerPainMax}/10: no finger progression.` };
    }
  }

  if (meanRpe === null && input.review?.feeling !== 'easier') return { action: 'hold', newValue: current.value, failed: false, reason: 'No RPE logged: hold (log RPE to enable progression).' };
  if (meanRpe !== null && meanRpe > p.rpeHoldMax) return { action: 'hold', newValue: current.value, failed: false, reason: `Mean RPE ${meanRpe.toFixed(1)}: hold.` };
  const targetRpe = input.targetRpe ?? p.rpeProgressMax;
  if (input.review?.feeling !== 'easier' && meanRpe !== null && meanRpe >= targetRpe) {
    return { action: 'hold', newValue: current.value, failed: false, reason: `Today's effort matched the target (RPE ${meanRpe.toFixed(1)}). Keep the current prescription.` };
  }

  const belowTarget = targetRpe - (meanRpe ?? targetRpe);
  if (input.review?.feeling !== 'easier' && belowTarget < p.rpeBelowTargetMinimum) {
    return { action: 'hold', newValue: current.value, failed: false, reason: `Effort was only ${belowTarget.toFixed(1)} RPE below target: keep the current prescription.` };
  }

  const exposures = input.exposures?.length ? input.exposures : [lastSets];
  const comfortableExposures = exposures.filter((sets, index) => {
    if (!sets.length || sets.some((s) => !s.completed)) return false;
    const review = input.exposureReviews?.[index] ?? (sets === lastSets ? input.review : undefined);
    if (review?.feeling === 'harder' || review?.fingers === 'tender') return false;
    if (review?.feeling === 'easier') return true;
    const rpes = sets.map((s) => s.rpe).filter((x): x is number => typeof x === 'number');
    if (!rpes.length) return false;
    const mean = rpes.reduce((a, b) => a + b, 0) / rpes.length;
    return mean <= targetRpe - p.rpeBelowTargetMinimum;
  }).length;
  const required = input.highStress
    ? p.highStressComfortableExposures
    : p.comfortableExposures;
  if (comfortableExposures < required) {
    return {
      action: 'hold',
      newValue: current.value,
      failed: false,
      reason: `Comfortable exposure ${comfortableExposures}/${required}: keep the current prescription until more evidence is available.`,
    };
  }

  let inc = pctStep ?? step;
  if (isFinger(ex) && current.mode !== 'percent_bw') {
    const weeklyCapKg = roundTo((p.maxFingerIncreasePctBWPerWeek / 100) * input.bodyMassKg, p.roundToKg);
    const room = weeklyCapKg - (input.increaseThisWeekKg ?? 0);
    if (room <= 0) return { action: 'hold', newValue: current.value, failed: false, reason: 'Weekly finger-load increase cap reached.' };
    inc = Math.min(inc, room);
  }
  let nv = current.value + dir * inc;
  if (current.mode === 'removed_kg') nv = Math.max(0, nv);
  if (current.mode === 'added_kg' && nv > p.maxAddedKg) nv = p.maxAddedKg;
  if (current.mode === 'target_force_kg' && nv > p.maxTargetForceKg) nv = p.maxTargetForceKg;
  if (current.mode === 'percent_bw' && nv > p.maxPercentBw) nv = p.maxPercentBw;
  nv = Math.round(nv * 10) / 10;
  if (nv === current.value) {
    return { action: 'hold', newValue: current.value, failed: false, reason: 'Progression bound reached: keep the current prescription.' };
  }
  return {
    action: 'increase',
    newValue: nv,
    failed: false,
    reason: `Recent work was completed comfortably below target effort (${comfortableExposures}/${required} exposures). A small progression is available; keeping the current load is also valid.`,
  };
}

/** Group a session's sets by exercise. */
export function setsByExercise(sets: SetLog[]): Map<string, SetLog[]> {
  const m = new Map<string, SetLog[]>();
  for (const s of sets) (m.get(s.exerciseId) ?? m.set(s.exerciseId, []).get(s.exerciseId)!).push(s);
  return m;
}

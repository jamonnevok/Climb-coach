/**
 * Kilter logbook load is a coaching estimate, not a measurement.
 * The existing FLU model uses estimated finger-contact time x relative intensity x
 * grip/edge factors. Kilter provides grade, angle and tries, but not force, hold/grip,
 * contact time, time-under-tension or session RPE. We reuse only the existing generic
 * boulder-attempt time proxy and use explicit conservative factors for the data available.
 */
import { thresholds as defaultThresholds, type Thresholds } from '../config';
import type { ClimbLog, SessionLog } from '../data/schema';
import { addDays, type ISODate } from '../lib/dates';
import { fontIndex, gradeDelta } from '../lib/grades';

export type KilterLoadConfidence = 'low' | 'medium';

export interface KilterProblemLoadEstimate {
  climbId: string;
  sourceKey: string;
  board?: string;
  date: ISODate;
  name?: string;
  grade: string;
  attempts: number;
  estimatedAttempts: number;
  angle: number | null;
  repeat: boolean;
  ascent: boolean;
  referenceGrade: string;
  confidence: KilterLoadConfidence;
  gradeFactor: number;
  angleFactor: number;
  attemptFactor: number;
  repeatFactor: number;
  ascentFactor: number;
  flu: number;
  explanations: string[];
}

export interface KilterDayLoadEstimate {
  date: ISODate;
  flu: number;
  attempts: number;
  estimatedAttempts: number;
  angles: number[];
  boards: string[];
  confidence: KilterLoadConfidence;
  problems: KilterProblemLoadEstimate[];
  manualSessionCount: number;
  possibleManualOverlap: boolean;
}

export interface KilterLoadSummary {
  source: 'kilter-estimate';
  totalFlu: number;
  totalAttempts: number;
  days: KilterDayLoadEstimate[];
}

interface BoardReference {
  grade: string;
  confidence: KilterLoadConfidence;
  isRecent: boolean;
}

const round1 = (value: number) => Math.round(value * 10) / 10;

function boardReference(
  climb: ClimbLog,
  climbs: ClimbLog[],
  profileGrade: string,
  config: Thresholds['kilterLoadEstimate'],
): BoardReference {
  const from = addDays(climb.date, -config.recentBoardWindowDays);
  const recentSends = climbs.filter((candidate) =>
    !candidate.deleted &&
    candidate.discipline === 'boulder' &&
    candidate.setting === 'board' &&
    candidate.style !== 'attempt' &&
    candidate.date >= from &&
    candidate.date < climb.date &&
    fontIndex(candidate.grade) >= 0,
  );
  const recentMax = recentSends.reduce<string | null>((max, candidate) =>
    max === null || fontIndex(candidate.grade) > fontIndex(max) ? candidate.grade : max, null);
  if (recentMax && recentSends.length >= config.minimumRecentSends) {
    return { grade: recentMax, confidence: 'medium', isRecent: true };
  }
  const profileIndex = fontIndex(profileGrade);
  if (profileIndex >= 0) return { grade: profileGrade, confidence: 'low', isRecent: false };
  return { grade: config.fallbackReferenceGrade, confidence: 'low', isRecent: false };
}

function gradeFactorFor(delta: number, config: Thresholds['kilterLoadEstimate']): number {
  const match = config.gradeFactorByDelta
    .filter((rule) => delta >= rule.minDelta)
    .sort((a, b) => b.minDelta - a.minDelta)[0];
  return match?.factor ?? config.gradeFactorByDelta[config.gradeFactorByDelta.length - 1].factor;
}

function angleFactorFor(angle: number | undefined, config: Thresholds['kilterLoadEstimate']): number {
  if (angle === undefined || !Number.isFinite(angle)) return config.unknownAngleFactor;
  const curve = [...config.angleFactorCurve].sort((a, b) => a.degrees - b.degrees);
  const first = curve[0];
  const last = curve[curve.length - 1];
  if (angle <= first.degrees) return first.factor;
  if (angle >= last.degrees) return last.factor;
  for (let i = 1; i < curve.length; i++) {
    const upper = curve[i];
    if (angle > upper.degrees) continue;
    const lower = curve[i - 1];
    const position = (angle - lower.degrees) / (upper.degrees - lower.degrees);
    return lower.factor + position * (upper.factor - lower.factor);
  }
  return config.unknownAngleFactor;
}

function estimateProblem(
  climb: ClimbLog,
  climbs: ClimbLog[],
  profileGrade: string,
  config: Thresholds,
): KilterProblemLoadEstimate {
  const kilter = climb.kilter!;
  const estimateConfig = config.kilterLoadEstimate;
  const reference = boardReference(climb, climbs, profileGrade, estimateConfig);
  const delta = gradeDelta(climb.grade, reference.grade, 'boulder');
  const gradeFactor = delta === null
    ? estimateConfig.gradeFactorByDelta[estimateConfig.gradeFactorByDelta.length - 1].factor
    : gradeFactorFor(delta, estimateConfig);
  const angle = climb.boardAngleDeg ?? null;
  const angleFactor = angleFactorFor(climb.boardAngleDeg, estimateConfig);
  const estimatedAttempts = Math.min(
    Math.max(1, climb.attempts),
    estimateConfig.maxAttemptsPerProblem,
  );
  const repeatFactor = kilter.isRepeat ? estimateConfig.repeatFactor : 1;
  const ascentFactor = kilter.isAscent ? estimateConfig.ascentFactor : estimateConfig.nonAscentFactor;
  const fluBeforeCap =
    (config.fingerLoad.climbing.boulderAttemptMin * 60 *
      Math.pow(gradeFactor, config.fingerLoad.intensityExponent) *
      config.fingerLoad.gripFactor.mixed *
      angleFactor *
      estimatedAttempts *
      repeatFactor *
      ascentFactor) /
    config.fingerLoad.secondsPerUnit;
  const flu = round1(Math.min(fluBeforeCap, estimateConfig.maxRecordFlu));
  const confidence: KilterLoadConfidence =
    reference.confidence === 'medium' && (delta ?? 0) <= 0 ? 'medium' : 'low';
  const explanations = [
    `Grade factor ${gradeFactor.toFixed(2)} relative to ${reference.isRecent ? 'recent board sends' : 'the profile/cold-start board grade'} (${reference.grade}).`,
    `Angle factor ${angleFactor.toFixed(2)} from the configurable board-angle curve.`,
    `${estimatedAttempts} of ${climb.attempts} tries counted (cap ${estimateConfig.maxAttemptsPerProblem}); cumulative tries_total is not added because its scope may overlap row tries.`,
    `Repeat factor ${repeatFactor.toFixed(2)}; ascent factor ${ascentFactor.toFixed(2)}.`,
    `Uses the existing ${config.fingerLoad.climbing.boulderAttemptMin} min-per-boulder-attempt proxy and generic mixed-grip factor; neither contact time nor grip is measured by Kilter.`,
  ];
  if (delta !== null && delta > 0) {
    explanations.push('Above the reference send grade: intensity is estimated high, but confidence is low.');
  } else if (reference.confidence === 'low') {
    explanations.push('Sparse recent board-send history; profile/cold-start grade is used conservatively.');
  }
  if (fluBeforeCap > estimateConfig.maxRecordFlu) {
    explanations.push(`Raw estimate capped at ${estimateConfig.maxRecordFlu} FLU per problem before display scaling.`);
  }
  return {
    climbId: climb.id,
    sourceKey: kilter.sourceKey,
    board: climb.board,
    date: climb.date,
    name: climb.name,
    grade: climb.grade,
    attempts: climb.attempts,
    estimatedAttempts,
    angle,
    repeat: kilter.isRepeat,
    ascent: kilter.isAscent,
    referenceGrade: reference.grade,
    confidence,
    gradeFactor,
    angleFactor,
    attemptFactor: estimatedAttempts,
    repeatFactor,
    ascentFactor,
    flu,
    explanations,
  };
}

/** Estimate imported Kilter climbs independently from logged SessionLog loads. */
export function estimateKilterLoad(
  climbs: ClimbLog[],
  sessions: SessionLog[],
  profileBoardGrade: string,
  config: Thresholds = defaultThresholds,
): KilterLoadSummary {
  const imported = new Map<string, ClimbLog>();
  for (const climb of climbs) {
    if (!climb.deleted && climb.kilter && !imported.has(climb.kilter.sourceKey)) {
      imported.set(climb.kilter.sourceKey, climb);
    }
  }

  const allBoardClimbs = climbs.filter((climb) => !climb.deleted);
  const problems = [...imported.values()]
    .map((climb) => estimateProblem(climb, allBoardClimbs, profileBoardGrade, config))
    .sort((a, b) => a.date.localeCompare(b.date) || a.sourceKey.localeCompare(b.sourceKey));
  const sessionsByDate = new Map<ISODate, number>();
  for (const session of sessions) {
    if (!session.deleted) sessionsByDate.set(session.date, (sessionsByDate.get(session.date) ?? 0) + 1);
  }

  const byDate = new Map<ISODate, KilterProblemLoadEstimate[]>();
  for (const problem of problems) byDate.set(problem.date, [...(byDate.get(problem.date) ?? []), problem]);
  const days = [...byDate.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([date, dayProblems]) => {
    const manualSessionCount = sessionsByDate.get(date) ?? 0;
    return {
      date,
      flu: round1(dayProblems.reduce((sum, problem) => sum + problem.flu, 0)),
      attempts: dayProblems.reduce((sum, problem) => sum + problem.attempts, 0),
      estimatedAttempts: dayProblems.reduce((sum, problem) => sum + problem.estimatedAttempts, 0),
      angles: [...new Set(dayProblems.map((problem) => problem.angle).filter((angle): angle is number => angle !== null))].sort((a, b) => a - b),
      boards: [...new Set(dayProblems.map((problem) => problem.board).filter((board): board is string => !!board))].sort(),
      confidence: dayProblems.every((problem) => problem.confidence === 'medium') ? 'medium' as const : 'low' as const,
      problems: dayProblems,
      manualSessionCount,
      possibleManualOverlap: manualSessionCount > 0,
    };
  });

  return {
    source: 'kilter-estimate',
    totalFlu: round1(days.reduce((sum, day) => sum + day.flu, 0)),
    totalAttempts: days.reduce((sum, day) => sum + day.attempts, 0),
    days,
  };
}

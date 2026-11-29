/**
 * INJURY CONSTRAINTS
 *
 * Converts active recovery episodes into machine-readable training constraints.
 * Pure engine: no persistence, UI, proposals or plan mutation.
 *
 * Pain is a signal. An active injury is a persistent training constraint.
 */
import {
  RESTRICTED_GRIPS,
  type Grip,
  type InjuryEpisode,
} from '../data/schema';
import type { PainEvaluation, PainLight } from './pain';

export type ConstraintSeverity = 'modify' | 'stop';

export type ConstraintFingerIntensity =
  | 'none'
  | 'low'
  | 'moderate'
  | 'high'
  | 'max';

export interface InjuryConstraint {
  injuryId: string;
  label: string;
  severity: ConstraintSeverity;

  allowClimbing: boolean;
  allowFingerTraining: boolean;
  maxFingerIntensity: ConstraintFingerIntensity;

  allowedGrips: Grip[] | 'all';
  blockedGrips: Grip[];

  /** Normal finger-load multiplier. 0 means no normal finger loading. */
  loadFactor: number;

  /** Recovery work to insert later by the plan-adaptation layer. */
  recoveryExerciseIds: string[];

  reason: string;
}

export interface CombinedInjuryConstraint {
  severity: ConstraintSeverity;
  allowClimbing: boolean;
  allowFingerTraining: boolean;
  maxFingerIntensity: ConstraintFingerIntensity;
  allowedGrips: Grip[] | 'all';
  blockedGrips: Grip[];
  loadFactor: number;
  recoveryExerciseIds: string[];
  injuryIds: string[];
  reasons: string[];
}

const intensityRank: Record<ConstraintFingerIntensity, number> = {
  none: 0,
  low: 1,
  moderate: 2,
  high: 3,
  max: 4,
};

function minIntensity(
  a: ConstraintFingerIntensity,
  b: ConstraintFingerIntensity,
): ConstraintFingerIntensity {
  return intensityRank[a] <= intensityRank[b] ? a : b;
}

function label(injury: InjuryEpisode): string {
  const l = injury.location;

  if (l.region === 'finger') {
    const hand = l.side === 'left' ? 'L' : 'R';
    return `${hand} ${l.finger} ${l.structure}`;
  }

  const side = l.side === 'left' ? 'L' : 'R';
  return `${side} ${l.region}`;
}

function pulleyStageConstraint(
  injury: InjuryEpisode,
): InjuryConstraint {
  const stage = Math.max(
    1,
    Math.min(5, injury.protocolStage ?? 1),
  );

  const base = {
    injuryId: injury.id,
    label: label(injury),
  };

  switch (stage) {
    case 1:
      return {
        ...base,
        severity: 'modify',
        allowClimbing: false,
        allowFingerTraining: false,
        maxFingerIntensity: 'none',
        allowedGrips: [],
        blockedGrips: [...RESTRICTED_GRIPS],
        loadFactor: 0,
        recoveryExerciseIds: ['pulley_rehab_mobility'],
        reason:
          'Pulley recovery Stage 1: protect the injured finger while maintaining compatible non-finger training.',
      };

    case 2:
      return {
        ...base,
        severity: 'modify',
        allowClimbing: false,
        allowFingerTraining: false,
        maxFingerIntensity: 'low',
        allowedGrips: ['open_hand'],
        blockedGrips: [...RESTRICTED_GRIPS],
        loadFactor: 0,
        recoveryExerciseIds: ['pulley_rehab_nohang_iso'],
        reason:
          'Pulley recovery Stage 2: controlled open-hand recovery loading only; normal finger training remains paused.',
      };

    case 3:
      return {
        ...base,
        severity: 'modify',
        allowClimbing: true,
        allowFingerTraining: false,
        maxFingerIntensity: 'moderate',
        allowedGrips: ['open_hand', 'jug'],
        blockedGrips: [...RESTRICTED_GRIPS],
        loadFactor: 0,
        recoveryExerciseIds: [
          'pulley_rehab_nohang_iso',
          'pulley_rehab_easy_climbing',
        ],
        reason:
          'Pulley recovery Stage 3: easy controlled climbing and recovery loading; hard finger training and restricted grips remain blocked.',
      };

    case 4:
      return {
        ...base,
        severity: 'modify',
        allowClimbing: true,
        allowFingerTraining: true,
        maxFingerIntensity: 'moderate',
        allowedGrips: ['open_hand', 'jug', 'half_crimp'],
        blockedGrips: [...RESTRICTED_GRIPS],
        loadFactor: 0.7,
        recoveryExerciseIds: ['pulley_rehab_grip_reintro'],
        reason:
          'Pulley recovery Stage 4: moderate finger loading and progressive grip reintroduction; restricted grips remain blocked.',
      };

    default:
      return {
        ...base,
        severity: 'modify',
        allowClimbing: true,
        allowFingerTraining: true,
        maxFingerIntensity: 'high',
        allowedGrips: 'all',
        blockedGrips: [...RESTRICTED_GRIPS],
        loadFactor: 0.85,
        recoveryExerciseIds: [],
        reason:
          'Pulley recovery Stage 5: progressive return to normal training; maximum finger loading and restricted grips remain limited.',
      };
  }
}

function genericConstraint(
  injury: InjuryEpisode,
): InjuryConstraint {
  return {
    injuryId: injury.id,
    label: label(injury),
    severity: 'modify',
    allowClimbing: true,
    allowFingerTraining: true,
    maxFingerIntensity: 'high',
    allowedGrips: 'all',
    blockedGrips: [],
    loadFactor: 1,
    recoveryExerciseIds: [],
    reason:
      'Active injury: retain the specific recovery protocol constraints before progressing aggravating training.',
  };
}

/**
 * Current pain may make a stage MORE restrictive.
 * It never advances/loosens the recovery stage.
 */
function applyPainOverride(
  constraint: InjuryConstraint,
  pain: PainEvaluation | undefined,
): InjuryConstraint {
  if (!pain) return constraint;

  const stop: PainLight[] = ['red', 'red_flag'];

  if (!stop.includes(pain.light)) return constraint;

  return {
    ...constraint,
    severity: 'stop',
    allowClimbing: false,
    allowFingerTraining: false,
    maxFingerIntensity: 'none',
    allowedGrips: [],
    loadFactor: 0,
    recoveryExerciseIds: [],
    reason: `${constraint.reason} Current pain state requires stopping finger loading.`,
  };
}

/**
 * Returns no constraint for resolved injuries.
 * Previous injury history is handled later by return-ramp/history logic,
 * not as a permanent active restriction.
 */
export function constraintForInjury(
  injury: InjuryEpisode,
  pain?: PainEvaluation,
): InjuryConstraint | null {
  if (injury.deleted || injury.status === 'resolved') return null;

  let constraint: InjuryConstraint;

  if (
    injury.location.region === 'finger' &&
    injury.protocolId === 'pulley_strain'
  ) {
    constraint = pulleyStageConstraint(injury);
  } else {
    constraint = genericConstraint(injury);
  }

  return applyPainOverride(constraint, pain);
}

function intersectAllowed(
  a: Grip[] | 'all',
  b: Grip[] | 'all',
): Grip[] | 'all' {
  if (a === 'all') return b;
  if (b === 'all') return a;

  return a.filter((grip) => b.includes(grip));
}

/**
 * Multiple active injuries combine conservatively.
 * The most restrictive applicable rule wins.
 */
export function combineInjuryConstraints(
  constraints: InjuryConstraint[],
): CombinedInjuryConstraint | null {
  if (!constraints.length) return null;

  return constraints.reduce<CombinedInjuryConstraint>(
    (acc, current) => ({
      severity:
        acc.severity === 'stop' || current.severity === 'stop'
          ? 'stop'
          : 'modify',

      allowClimbing:
        acc.allowClimbing && current.allowClimbing,

      allowFingerTraining:
        acc.allowFingerTraining &&
        current.allowFingerTraining,

      maxFingerIntensity: minIntensity(
        acc.maxFingerIntensity,
        current.maxFingerIntensity,
      ),

      allowedGrips: intersectAllowed(
        acc.allowedGrips,
        current.allowedGrips,
      ),

      blockedGrips: [
        ...new Set([
          ...acc.blockedGrips,
          ...current.blockedGrips,
        ]),
      ],

      loadFactor: Math.min(
        acc.loadFactor,
        current.loadFactor,
      ),

      recoveryExerciseIds: [
        ...new Set([
          ...acc.recoveryExerciseIds,
          ...current.recoveryExerciseIds,
        ]),
      ],

      injuryIds: [
        ...new Set([
          ...acc.injuryIds,
          current.injuryId,
        ]),
      ],

      reasons: [...acc.reasons, current.reason],
    }),
    {
      severity: 'modify',
      allowClimbing: true,
      allowFingerTraining: true,
      maxFingerIntensity: 'max',
      allowedGrips: 'all',
      blockedGrips: [],
      loadFactor: 1,
      recoveryExerciseIds: [],
      injuryIds: [],
      reasons: [],
    },
  );
}

/**
 * Build the effective whole-athlete constraint from current active injuries.
 */
export function effectiveInjuryConstraint(
  injuries: InjuryEpisode[],
  painEvaluations: PainEvaluation[] = [],
): CombinedInjuryConstraint | null {
  const constraints = injuries
    .map((injury) => {
      const pain = painEvaluations.find((p) => {
        const l = injury.location;
        const pl = p.location;

        if (l.region !== pl.region) return false;
        if (l.side !== pl.side) return false;

        if (
          l.region === 'finger' &&
          pl.region === 'finger'
        ) {
          return (
            l.finger === pl.finger &&
            l.structure === pl.structure
          );
        }

        return true;
      });

      return constraintForInjury(injury, pain);
    })
    .filter(
      (x): x is InjuryConstraint => x !== null,
    );

  return combineInjuryConstraints(constraints);
}

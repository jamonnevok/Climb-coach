/**
 * INJURY PLAN ADAPTER
 *
 * Pure transformation of planned sessions according to an effective injury
 * constraint. Does not persist, create PlanVersions or mutate completed history.
 */
import type {
  ExerciseDef,
  FingerIntensity,
  PlannedItem,
  PlannedSession,
  VenueEquipment,
  VenueType,
} from '../data/schema';
import type { Library } from './library';
import { estimatePlannedSession, type LoadContext } from './load';
import { refreshSession } from './planOps';
import { estimatedItemSeconds, estimatedSessionDurationMin } from './sessionTiming';
import type { CombinedInjuryConstraint } from './injuryConstraints';
import type { WeaknessRanking } from './assessment';
import { capSessionItems, exerciseSupportsVenue } from './sessionConstraints';

export type InjuryItemAction = 'keep' | 'modify' | 'remove' | 'add';

export interface InjuryItemDecision {
  exerciseId: string;
  action: InjuryItemAction;
  reason: string;
}

export interface InjurySessionAdaptation {
  session: PlannedSession;
  changed: boolean;
  decisions: InjuryItemDecision[];
  reasons: string[];
  insertedRecoveryLoading: boolean;
}

export interface InjuryAdaptationOptions {
  ranking?: WeaknessRanking;
  allowRecoveryLoading?: boolean;
  recoveryWorkIndex?: number;
  allowAdditionalPulling?: boolean;
  maxSessionFingerLoad?: number;
  venueType?: VenueType;
  venueEquipment?: VenueEquipment[];
}

const RECOVERY_LOAD_NOTE =
  'Conservative coaching parameter: use a test-based or user-set load that keeps pain at or below 2/10 during exercise and is not worse the next morning.';

const intensityRank: Record<FingerIntensity, number> = {
  none: 0,
  low: 1,
  moderate: 2,
  high: 3,
  max: 4,
};

function exceeds(
  actual: FingerIntensity,
  allowed: CombinedInjuryConstraint['maxFingerIntensity'],
): boolean {
  return intensityRank[actual] > intensityRank[allowed];
}

function isClimbingExercise(ex: ExerciseDef): boolean {
  return (
    ex.category === 'climbing' ||
    ex.category === 'power' ||
    ex.category === 'endurance' ||
    ex.category === 'technique'
  );
}

function isFingerTraining(ex: ExerciseDef): boolean {
  return (
    ex.category === 'finger' ||
    (ex.category === 'prehab' &&
      ex.fingerIntensity !== 'none')
  );
}

function itemGrip(
  item: PlannedItem,
  ex: ExerciseDef,
) {
  return item.grip ?? ex.defaultGrip;
}

function copyItems(items: PlannedItem[]): PlannedItem[] {
  return items.map((item) => ({
    ...item,
    timer: { ...item.timer },
    load: { ...item.load },
  }));
}

function itemForExercise(
  session: PlannedSession,
  exercise: ExerciseDef,
  recovery: boolean,
): PlannedItem {
  const loadRequired = exercise.loadMode !== 'none' && exercise.loadMode !== 'bodyweight';
  return {
    id: `injury-${session.id}-${exercise.id}`,
    exerciseId: exercise.id,
    role: recovery ? 'prehab' : 'accessory',
    timer: { ...exercise.timer },
    load: { mode: exercise.loadMode, value: null },
    grip: exercise.defaultGrip,
    edgeMm: exercise.edgeMm,
    priority: recovery ? 0 : 99,
    ...(loadRequired
      ? {
          notes: recovery
            ? RECOVERY_LOAD_NOTE
            : 'Set a conservative user-selected load and keep the movement controlled.',
        }
      : {}),
  };
}

function titleFromContents(items: PlannedItem[], lib: Library): string {
  const categories = new Set(
    items
      .filter((item) => item.role !== 'warmup' && item.role !== 'cooldown')
      .map((item) => lib.get(item.exerciseId)?.category)
      .filter((category): category is NonNullable<typeof category> => !!category),
  );
  if (categories.has('pull') && categories.has('core')) return 'Pulling strength + core';
  if (categories.has('pull')) return 'Pulling strength';
  if (categories.has('prehab')) return 'Recovery + mobility';
  if (categories.has('core')) return 'Core + body tension';
  if (categories.has('antagonist')) return 'Antagonist + mobility';

  const category = [...categories][0];
  if (!category) return 'Recovery session';
  return `${category[0].toUpperCase()}${category.slice(1)} training`;
}

function safeToAdd(
  item: PlannedItem,
  constraint: CombinedInjuryConstraint,
  lib: Library,
  venueType?: VenueType,
  venueEquipment?: VenueEquipment[],
): boolean {
  const exercise = lib.get(item.exerciseId);
  if (!exercise) return false;
  if (venueType && !exerciseSupportsVenue(exercise, venueType, venueEquipment)) return false;
  const prescribedRecovery = constraint.recoveryExerciseIds.includes(exercise.id);
  if (constraint.severity === 'stop' && exercise.fingerIntensity !== 'none') return false;
  if (!constraint.allowClimbing && isClimbingExercise(exercise)) return false;
  if (!constraint.allowFingerTraining && isFingerTraining(exercise) && !prescribedRecovery) return false;
  if (exceeds(exercise.fingerIntensity, constraint.maxFingerIntensity)) return false;
  const grip = itemGrip(item, exercise);
  if (grip && constraint.blockedGrips.includes(grip)) return false;
  if (
    grip &&
    constraint.allowedGrips !== 'all' &&
    exercise.fingerIntensity !== 'none' &&
    !constraint.allowedGrips.includes(grip)
  ) return false;
  return true;
}

function opportunityExerciseIds(ranking?: WeaknessRanking): string[] {
  const order = ranking?.ranked.map((score) => score.domain) ?? [];
  const pullIndex = order.indexOf('pull_strength');
  const coreIndex = order.indexOf('core');
  const pullFirst = pullIndex < 0 || coreIndex < 0 || pullIndex < coreIndex;
  const strength = pullFirst
    ? ['weighted_pullup', 'lockoff_holds', 'front_lever_prog']
    : ['front_lever_prog', 'weighted_pullup', 'lockoff_holds'];
  return [...strength, 'antagonist_push', 'extensor_band', 'tendon_glides'];
}

function decisionFor(
  item: PlannedItem,
  ex: ExerciseDef,
  c: CombinedInjuryConstraint,
  venueType?: VenueType,
  venueEquipment?: VenueEquipment[],
): InjuryItemDecision {
  const grip = itemGrip(item, ex);
  const prescribedRecovery = c.recoveryExerciseIds.includes(ex.id);

  if (venueType && !exerciseSupportsVenue(ex, venueType, venueEquipment)) {
    return {
      exerciseId: item.exerciseId,
      action: 'remove',
      reason: `This exercise requires equipment not available at the ${venueType.replace('_', ' ')} venue.`,
    };
  }

  if (
    c.severity === 'stop' &&
    ex.fingerIntensity !== 'none'
  ) {
    return {
      exerciseId: item.exerciseId,
      action: 'remove',
      reason: 'Current injury state requires stopping finger loading.',
    };
  }

  if (!c.allowClimbing && isClimbingExercise(ex)) {
    return {
      exerciseId: item.exerciseId,
      action: 'remove',
      reason: 'Climbing is not allowed at the current recovery stage.',
    };
  }

  if (!c.allowFingerTraining && isFingerTraining(ex) && !prescribedRecovery) {
    return {
      exerciseId: item.exerciseId,
      action: 'remove',
      reason:
        'Normal finger training is paused at the current recovery stage.',
    };
  }

  if (
    ex.fingerIntensity !== 'none' &&
    exceeds(ex.fingerIntensity, c.maxFingerIntensity)
  ) {
    return {
      exerciseId: item.exerciseId,
      action: 'remove',
      reason: `Finger intensity ${ex.fingerIntensity} exceeds the current ${c.maxFingerIntensity} limit.`,
    };
  }

  if (
    grip &&
    c.blockedGrips.includes(grip)
  ) {
    return {
      exerciseId: item.exerciseId,
      action: 'remove',
      reason: `Grip ${grip} is blocked at the current recovery stage.`,
    };
  }

  if (
    grip &&
    c.allowedGrips !== 'all' &&
    ex.fingerIntensity !== 'none' &&
    !c.allowedGrips.includes(grip)
  ) {
    return {
      exerciseId: item.exerciseId,
      action: 'remove',
      reason: `Grip ${grip} is not currently allowed.`,
    };
  }

  if (
    c.loadFactor < 1 &&
    c.loadFactor > 0 &&
    ex.fingerIntensity !== 'none' &&
    !prescribedRecovery &&
    item.load.value !== null &&
    [
      'added_kg',
      'target_force_kg',
      'percent_bw',
    ].includes(item.load.mode)
  ) {
    return {
      exerciseId: item.exerciseId,
      action: 'modify',
      reason: `Finger load reduced to ${Math.round(c.loadFactor * 100)}% of the planned prescription.`,
    };
  }

  return {
    exerciseId: item.exerciseId,
    action: 'keep',
    reason: 'Compatible with the current injury constraint.',
  };
}

function modifyItem(
  item: PlannedItem,
  c: CombinedInjuryConstraint,
): PlannedItem {
  if (
    item.load.value === null ||
    c.loadFactor >= 1 ||
    c.loadFactor <= 0
  ) {
    return item;
  }

  if (
    ![
      'added_kg',
      'target_force_kg',
      'percent_bw',
    ].includes(item.load.mode)
  ) {
    return item;
  }

  return {
    ...item,
    load: {
      ...item.load,
      value:
        Math.round(
          item.load.value *
            c.loadFactor *
            10,
        ) / 10,
    },
    notes: [
      item.notes,
      `Modified for active injury: ${Math.round(
        c.loadFactor * 100,
      )}% of planned finger load.`,
    ]
      .filter(Boolean)
      .join(' '),
  };
}

/** Adapt one future planned session from its retained baseline. */
export function adaptSessionForInjuries(
  session: PlannedSession,
  constraint: CombinedInjuryConstraint | null,
  lib: Library,
  ctx: LoadContext,
  options: InjuryAdaptationOptions = {},
): InjurySessionAdaptation {
  if (session.status !== 'planned') {
    return {
      session,
      changed: false,
      decisions: [],
      reasons: [],
      insertedRecoveryLoading: false,
    };
  }

  if (!constraint) {
    if (!session.injuryBaseline) {
      return {
        session,
        changed: false,
        decisions: [],
        reasons: [],
        insertedRecoveryLoading: false,
      };
    }
    const { injuryBaseline, injuryAdapted: _injuryAdapted, ...rest } = session;
    void _injuryAdapted;
    const restored = refreshSession(
      {
        ...rest,
        title: injuryBaseline.title,
        items: copyItems(injuryBaseline.items),
      },
      lib,
      ctx,
    );
    return {
      session: restored,
      changed: true,
      decisions: [],
      reasons: [],
      insertedRecoveryLoading: false,
    };
  }

  const baseline = session.injuryBaseline ?? {
    title: session.title,
    items: copyItems(session.items),
  };
  const source: PlannedSession = {
    ...session,
    estDurationMin: estimatedSessionDurationMin(baseline.items, lib, session.venueType),
    title: baseline.title,
    items: copyItems(baseline.items),
  };
  const decisions: InjuryItemDecision[] = [];
  const items: PlannedItem[] = [];
  let removed = false;

  for (const item of source.items) {
    const ex = lib.get(item.exerciseId);

    if (!ex) {
      items.push(item);
      decisions.push({
        exerciseId: item.exerciseId,
        action: 'keep',
        reason:
          'Exercise metadata unavailable; retained conservatively for review.',
      });
      continue;
    }

    const d = decisionFor(
      item,
      ex,
      constraint,
      session.venueType ?? options.venueType,
      session.venueEquipment ?? options.venueEquipment,
    );

    decisions.push(d);

    if (d.action === 'remove') {
      removed = true;
      continue;
    }

    items.push(
      d.action === 'modify'
        ? modifyItem(item, constraint)
        : item,
    );
  }

  const present = new Set(items.map((item) => item.exerciseId));
  let remainingSeconds = Math.max(
    0,
    source.estDurationMin * 60 - items.reduce((sum, item) => sum + estimatedItemSeconds(item, lib, source.venueType), 0),
  );
  let insertedRecoveryLoading = false;
  const addIfSafeAndFits = (
    exerciseId: string,
    recovery: boolean,
  ): boolean => {
    if (present.has(exerciseId)) return false;
    const exercise = lib.get(exerciseId);
    if (!exercise) return false;
    const item = itemForExercise(source, exercise, recovery);
    if (!safeToAdd(
      item,
      constraint,
      lib,
      session.venueType ?? options.venueType,
      session.venueEquipment ?? options.venueEquipment,
    )) return false;
    const seconds = estimatedItemSeconds(item, lib, source.venueType);
    const maxFingerLoad = options.maxSessionFingerLoad ?? Number.POSITIVE_INFINITY;
    const recoveryIds = new Set(constraint.recoveryExerciseIds);
    const removeForRecovery = (): boolean => {
      const candidates = items
        .map((current, index) => ({ current, index }))
        .filter(({ current }) =>
          !recoveryIds.has(current.exerciseId) &&
          current.role !== 'warmup' &&
          current.role !== 'cooldown',
        )
        .sort((a, b) => (b.current.priority ?? 3) - (a.current.priority ?? 3) || b.index - a.index);
      const discarded = candidates[0]?.current;
      if (!discarded) return false;
      const index = items.indexOf(discarded);
      items.splice(index, 1);
      present.delete(discarded.exerciseId);
      remainingSeconds += estimatedItemSeconds(discarded, lib, source.venueType);
      removed = true;
      decisions.push({
        exerciseId: discarded.exerciseId,
        action: 'remove',
        reason: 'Removed lower-priority normal work to preserve prescribed recovery work.',
      });
      return true;
    };
    const candidateLoad = () => estimatePlannedSession({ ...source, items: [...items, item] }, ctx).fingerLoad;
    while (
      recovery &&
      (seconds > remainingSeconds || candidateLoad() > maxFingerLoad) &&
      removeForRecovery()
    ) {}
    if (seconds > remainingSeconds || candidateLoad() > maxFingerLoad) return false;
    items.push(item);
    present.add(exerciseId);
    remainingSeconds -= seconds;
    decisions.push({
      exerciseId,
      action: 'add',
      reason: recovery
        ? 'Inserted as stage-specific recovery work.'
        : 'Added compatible work to use available session time.',
    });
    if (recovery && exercise.fingerIntensity !== 'none') {
      insertedRecoveryLoading = true;
    }
    return true;
  };

  if (constraint.severity !== 'stop') {
    const prescribed = constraint.recoveryExerciseIds
      .map((id) => lib.get(id))
      .filter((exercise): exercise is ExerciseDef => !!exercise);
    for (const exercise of prescribed.filter((candidate) => candidate.fingerIntensity === 'none')) {
      addIfSafeAndFits(exercise.id, true);
    }

    const loading = prescribed.filter((candidate) => candidate.fingerIntensity !== 'none');
    const loadingIndex = (options.recoveryWorkIndex ?? 0) % Math.max(loading.length, 1);
    const loadingExercise = loading[loadingIndex];
    if (loadingExercise && options.allowRecoveryLoading !== false) {
      addIfSafeAndFits(loadingExercise.id, true);
    }
  }

  if (removed) {
    let hasPulling = items.some((item) => lib.get(item.exerciseId)?.category === 'pull');
    let opportunityCount = 0;
    for (const exerciseId of opportunityExerciseIds(options.ranking)) {
      if (opportunityCount >= 2 || remainingSeconds <= 0) break;
      if (
        lib.get(exerciseId)?.category === 'pull' &&
        (hasPulling || options.allowAdditionalPulling === false)
      ) continue;
      if (addIfSafeAndFits(exerciseId, false)) {
        opportunityCount += 1;
        if (lib.get(exerciseId)?.category === 'pull') hasPulling = true;
      }
    }
  }

  const protectedItemIds = new Set(
    items
      .filter((item) => constraint.recoveryExerciseIds.includes(item.exerciseId))
      .map((item) => item.id),
  );
  const cappedItems = capSessionItems(items, protectedItemIds);
  for (const dropped of items.filter((item) => !cappedItems.some((kept) => kept.id === item.id))) {
    decisions.push({
      exerciseId: dropped.exerciseId,
      action: 'remove',
      reason: 'Dropped as the lowest-priority item to keep the configured session cap.',
    });
  }
  const changed = decisions.some((decision) => decision.action !== 'keep');

  if (!changed) {
    const { injuryAdapted: _injuryAdapted, ...unmarked } = source;
    void _injuryAdapted;
    return {
      session: {
        ...unmarked,
        injuryBaseline: {
          title: baseline.title,
          items: copyItems(baseline.items),
        },
      },
      changed: false,
      decisions,
      reasons: constraint.reasons,
      insertedRecoveryLoading: false,
    };
  }

  const refreshed = refreshSession(
    {
      ...source,
      title: titleFromContents(cappedItems, lib),
      items: cappedItems,
      injuryAdapted: true,
      injuryBaseline: {
        title: baseline.title,
        items: copyItems(baseline.items),
      },
    },
    lib,
    ctx,
  );

  return {
    session: refreshed,
    changed: true,
    decisions,
    reasons: constraint.reasons,
    insertedRecoveryLoading,
  };
}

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
} from '../data/schema';
import type { Library } from './library';
import type { LoadContext } from './load';
import { refreshSession } from './planOps';
import type { CombinedInjuryConstraint } from './injuryConstraints';

export type InjuryItemAction = 'keep' | 'modify' | 'remove';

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
}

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

function decisionFor(
  item: PlannedItem,
  ex: ExerciseDef,
  c: CombinedInjuryConstraint,
): InjuryItemDecision {
  const grip = itemGrip(item, ex);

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

  if (
    !c.allowFingerTraining &&
    isFingerTraining(ex)
  ) {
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

/**
 * Adapt one future planned session.
 *
 * Recovery exercises are NOT inserted here yet. D4 will own that explicitly.
 * D2 proves that unsafe normal work is removed/modified while compatible work
 * survives and FLU is recalculated by the existing load engine.
 */
export function adaptSessionForInjuries(
  session: PlannedSession,
  constraint: CombinedInjuryConstraint | null,
  lib: Library,
  ctx: LoadContext,
): InjurySessionAdaptation {
  if (session.status !== 'planned') {
    return {
      session,
      changed: false,
      decisions: [],
      reasons: [],
    };
  }

  if (!constraint) {
    if (!session.injuryBaseline) {
      return {
        session,
        changed: false,
        decisions: [],
        reasons: [],
      };
    }
    const { injuryBaseline, ...rest } = session;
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
    };
  }

  const baseline = session.injuryBaseline ?? {
    title: session.title,
    items: copyItems(session.items),
  };
  const source: PlannedSession = {
    ...session,
    title: baseline.title,
    items: copyItems(baseline.items),
  };
  const decisions: InjuryItemDecision[] = [];
  const items: PlannedItem[] = [];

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
    );

    decisions.push(d);

    if (d.action === 'remove') continue;

    items.push(
      d.action === 'modify'
        ? modifyItem(item, constraint)
        : item,
    );
  }

  const changed = decisions.some(
    (d) => d.action !== 'keep',
  );

  if (!changed) {
    return {
      session: {
        ...source,
        injuryBaseline: {
          title: baseline.title,
          items: copyItems(baseline.items),
        },
      },
      changed: false,
      decisions,
      reasons: constraint.reasons,
    };
  }

  const refreshed = refreshSession(
    {
      ...source,
      title: source.title.includes(
        '(injury adapted)',
      )
        ? source.title
        : `${source.title} (injury adapted)`,
      items,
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
  };
}

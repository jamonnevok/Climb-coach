/**
 * Reconcile the current plan's future prescriptions with active injury constraints.
 * The session baseline is retained on the same plan so adaptations can be recomputed.
 */
import type { Plan, PlannedItem, PlannedSession } from '../data/schema';
import { addDays, type ISODate } from '../lib/dates';
import type { Library } from './library';
import { estimatePlannedSession, type LoadContext } from './load';
import type { CombinedInjuryConstraint } from './injuryConstraints';
import { adaptSessionForInjuries, type InjuryItemDecision, type InjurySessionAdaptation } from './injuryPlanAdapter';
import { refreshSession } from './planOps';
import type { WeaknessRanking } from './assessment';

const INJURY_NOTE_PREFIX = 'Injury adaptation:';

export interface PlanInjuryAdaptation {
  sessionId: string;
  date: ISODate;
  decisions: InjuryItemDecision[];
  reasons: string[];
}

export interface PlanInjuryReconciliation {
  plan: Plan;
  /** Includes baseline and adaptation-note changes. */
  changed: boolean;
  /** Changes to effective prescriptions, estimates, or visible adaptation notes. */
  effectiveChanged: boolean;
  adaptations: PlanInjuryAdaptation[];
}

function cloneItems(items: PlannedItem[]): PlannedItem[] {
  return items.map((item) => ({
    ...item,
    timer: { ...item.timer },
    load: { ...item.load },
  }));
}

function sameValue(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

function effectiveSession(session: PlannedSession) {
  return {
    title: session.title,
    items: session.items,
    fingerIntensity: session.fingerIntensity,
    estFingerLoad: session.estFingerLoad,
    injuryAdapted: session.injuryAdapted,
  };
}

function summarizeAdaptation(
  date: ISODate,
  title: string,
  decisions: InjuryItemDecision[],
  lib: Library,
): string {
  const grouped = (action: InjuryItemDecision['action']) =>
    [...new Set(
      decisions
        .filter((decision) => decision.action === action)
        .map((decision) => lib.get(decision.exerciseId)?.name ?? decision.exerciseId),
    )];
  const removed = grouped('remove');
  const modified = grouped('modify');
  const retained = grouped('keep');
  const added = grouped('add');
  const parts = [
    removed.length ? `removed: ${removed.join(', ')}` : undefined,
    modified.length ? `modified: ${modified.join(', ')}` : undefined,
    added.length ? `added: ${added.join(', ')}` : undefined,
    retained.length ? `retained: ${retained.join(', ')}` : undefined,
  ].filter((part): part is string => !!part);
  return `${INJURY_NOTE_PREFIX} ${date} ${title}: ${parts.join('; ')}.`;
}

/**
 * Recompute injury effects from each session's saved unmodified prescription.
 * Only planned sessions dated today or later are eligible for adaptation.
 */
export function reconcilePlanForInjuries(
  plan: Plan,
  constraint: CombinedInjuryConstraint | null,
  today: ISODate,
  lib: Library,
  ctx: LoadContext,
  ranking?: WeaknessRanking,
): PlanInjuryReconciliation {
  let effectiveChanged = false;
  const adaptations: PlanInjuryAdaptation[] = [];
  const adaptedById = new Map<string, InjurySessionAdaptation>();

  if (constraint) {
    const usedFingerByWeek = new Map(
      plan.weeks.map((week) => {
        const fixedLoad = week.sessions
          .filter((session) =>
            !session.optional &&
            !(session.status === 'planned' && session.date >= today),
          )
          .reduce((sum, session) => sum + estimatePlannedSession(session, ctx).fingerLoad, 0);
        return [week.id, fixedLoad] as const;
      }),
    );
    const future = plan.weeks
      .flatMap((week) => week.sessions)
      .filter((session) => session.status === 'planned' && session.date >= today)
      .sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id));
    const pullingDates = new Set(
      future
        .filter((session) => {
          const items = session.injuryBaseline?.items ?? session.items;
          return items.some((item) => lib.get(item.exerciseId)?.category === 'pull');
        })
        .map((session) => session.date),
    );
    let lastRecoveryLoadDate: ISODate | undefined;
    let recoveryWorkIndex = 0;

    for (const session of future) {
      const week = plan.weeks.find((candidate) =>
        candidate.sessions.some((item) => item.id === session.id),
      )!;
      const usedFinger = usedFingerByWeek.get(week.id) ?? 0;
      const maxSessionFingerLoad = week.caps
        ? Math.max(0, week.caps.finger - usedFinger)
        : Number.POSITIVE_INFINITY;
      const hasNeighborPulling = [
        addDays(session.date, -1),
        session.date,
        addDays(session.date, 1),
      ].some((date) => pullingDates.has(date));
      const adapted = adaptSessionForInjuries(
        session,
        constraint,
        lib,
        ctx,
        {
          ranking,
          allowAdditionalPulling: !hasNeighborPulling,
          maxSessionFingerLoad,
          allowRecoveryLoading:
            !lastRecoveryLoadDate ||
            session.date >= addDays(lastRecoveryLoadDate, 2),
          recoveryWorkIndex,
        },
      );
      if (adapted.insertedRecoveryLoading) {
        lastRecoveryLoadDate = session.date;
        recoveryWorkIndex += 1;
      }
      if (adapted.session.items.some((item) => lib.get(item.exerciseId)?.category === 'pull')) {
        pullingDates.add(session.date);
      }
      if (!session.optional) {
        usedFingerByWeek.set(
          week.id,
          usedFinger + estimatePlannedSession(adapted.session, ctx).fingerLoad,
        );
      }
      adaptedById.set(session.id, adapted);
    }
  }

  const weeks = plan.weeks.map((week) => {
    const sessions = week.sessions.map((session) => {
      if (session.status !== 'planned' || session.date < today) return session;

      if (!constraint) {
        if (!session.injuryBaseline) return session;
        const { injuryBaseline, injuryAdapted: _injuryAdapted, ...rest } = session;
        void _injuryAdapted;
        const restored = refreshSession(
          {
            ...rest,
            title: injuryBaseline.title,
            items: cloneItems(injuryBaseline.items),
          },
          lib,
          ctx,
        );
        if (!sameValue(effectiveSession(session), effectiveSession(restored))) {
          effectiveChanged = true;
        }
        return restored;
      }

      const baseline = session.injuryBaseline ?? {
        title: session.title,
        items: cloneItems(session.items),
      };
      const adapted = adaptedById.get(session.id)!;
      const reconciled: PlannedSession = {
        ...adapted.session,
        injuryBaseline: {
          title: baseline.title,
          items: cloneItems(baseline.items),
        },
      };

      if (!sameValue(effectiveSession(session), effectiveSession(reconciled))) {
        effectiveChanged = true;
      }
      if (adapted.changed) {
        adaptations.push({
          sessionId: session.id,
          date: session.date,
          decisions: adapted.decisions,
          reasons: adapted.reasons,
        });
      }
      return reconciled;
    });

    const weekAdaptations = adaptations.filter((adaptation) =>
      week.sessions.some((session) => session.id === adaptation.sessionId),
    );
    const retainedNotes = (week.notes ?? []).filter(
      (note) => !note.startsWith(INJURY_NOTE_PREFIX),
    );
    const injuryNotes = constraint
      ? weekAdaptations.map((adaptation) => {
          const session = sessions.find((item) => item.id === adaptation.sessionId)!;
          return summarizeAdaptation(
            adaptation.date,
            session.injuryBaseline?.title ?? session.title,
            adaptation.decisions,
            lib,
          );
        })
      : [];
    const notes = [...retainedNotes, ...injuryNotes];

    let caps = week.caps;
    if (caps) {
      const estimates = sessions
        .filter((session) => !session.optional)
        .reduce(
          (sum, session) => {
            const estimate = estimatePlannedSession(session, ctx);
            return {
              finger: sum.finger + estimate.fingerLoad,
              restricted: sum.restricted + estimate.restrictedGripLoad,
            };
          },
          { finger: 0, restricted: 0 },
        );
      caps = {
        ...caps,
        estFinger: Math.round(estimates.finger * 10) / 10,
        estRestricted: Math.round(estimates.restricted * 10) / 10,
      };
      if (!sameValue(week.caps, caps)) effectiveChanged = true;
    }

    if (!sameValue(week.notes ?? [], notes)) effectiveChanged = true;

    return {
      ...week,
      sessions,
      ...(week.notes !== undefined || injuryNotes.length ? { notes } : {}),
      ...(caps ? { caps } : {}),
    };
  });

  const reconciledPlan = { ...plan, weeks };
  return {
    plan: reconciledPlan,
    changed: !sameValue(plan, reconciledPlan),
    effectiveChanged,
    adaptations,
  };
}

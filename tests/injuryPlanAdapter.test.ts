import { describe, expect, it } from 'vitest';
import type {
  InjuryEpisode,
  PlannedItem,
  PlannedSession,
} from '../src/data/schema';
import { genInput } from './fixtures';
import { buildLibrary } from '../src/engine/library';
import {
  constraintForInjury,
  combineInjuryConstraints,
} from '../src/engine/injuryConstraints';
import { adaptSessionForInjuries } from '../src/engine/injuryPlanAdapter';

const lib = buildLibrary();
const ctx = genInput().ctx;

function item(
  exerciseId: string,
  role: PlannedItem['role'] = 'main',
  value: number | null = null,
): PlannedItem {
  const e = lib.get(exerciseId)!;

  return {
    id: `i-${exerciseId}`,
    exerciseId,
    role,
    timer: { ...e.timer },
    load: {
      mode: e.loadMode,
      value,
    },
    grip: e.defaultGrip,
    edgeMm: e.edgeMm,
  };
}

function session(
  title: string,
  ids: string[],
): PlannedSession {
  return {
    id: `s-${title}`,
    date: '2026-12-08',
    kind: 'training',
    title,
    estDurationMin: 90,
    estSessionRPE: 8,
    fingerIntensity: 'max',
    estFingerLoad: 99,
    location: 'gym',
    items: ids.map((id) => item(id)),
    status: 'planned',
  };
}

function pulley(
  stage: number,
  override: Partial<InjuryEpisode> = {},
): InjuryEpisode {
  return {
    id: `a2-${stage}`,
    createdAt: '',
    updatedAt: '',
    start: '2026-11-29',
    end: null,
    location: {
      region: 'finger',
      side: 'right',
      finger: 'middle',
      structure: 'A2',
    },
    cause: 'overuse',
    protocolId: 'pulley_strain',
    protocolStage: stage,
    recoveryAccepted: true,
    status: 'active',
    ...override,
  };
}

describe('injury plan adapter', () => {
  it('Stage 1 removes finger strength and limit bouldering but keeps pull work', () => {
    const original = session(
      'Finger strength + limit bouldering',
      [
        'max_hang_20_hc',
        'max_hang_20_open',
        'limit_bouldering',
        'weighted_pullup',
      ],
    );

    const constraint =
      combineInjuryConstraints([
        constraintForInjury(pulley(1))!,
      ]);

    const result = adaptSessionForInjuries(
      original,
      constraint,
      lib,
      ctx,
    );

    const ids = result.session.items.map(
      (i) => i.exerciseId,
    );

    expect(result.changed).toBe(true);
    expect(ids).not.toContain(
      'max_hang_20_hc',
    );
    expect(ids).not.toContain(
      'max_hang_20_open',
    );
    expect(ids).not.toContain(
      'limit_bouldering',
    );
    expect(ids).toContain(
      'weighted_pullup',
    );
    expect(
      result.session.estFingerLoad,
    ).toBeLessThan(
      original.estFingerLoad,
    );
  });

  it('Stage 1 removes board, no-hang and pockets while retaining core/pull accessories', () => {
    const original = session(
      'Board strength + pockets + core',
      [
        'board_power_moves',
        'nohang_lift',
        'pocket_hang_3f',
        'lockoff_holds',
        'front_lever_prog',
      ],
    );

    const constraint =
      combineInjuryConstraints([
        constraintForInjury(pulley(1))!,
      ]);

    const result = adaptSessionForInjuries(
      original,
      constraint,
      lib,
      ctx,
    );

    const ids = result.session.items.map(
      (i) => i.exerciseId,
    );

    expect(ids).not.toContain(
      'board_power_moves',
    );
    expect(ids).not.toContain(
      'nohang_lift',
    );
    expect(ids).not.toContain(
      'pocket_hang_3f',
    );

    expect(ids).toContain(
      'lockoff_holds',
    );
    expect(ids).toContain(
      'front_lever_prog',
    );
  });

  it('Stage 1 strips finger-loading prehab but keeps extensor work and tendon glides', () => {
    const original = session(
      'Finger prehab',
      [
        'tendon_iso_low',
        'extensor_band',
        'tendon_glides',
      ],
    );

    const constraint =
      combineInjuryConstraints([
        constraintForInjury(pulley(1))!,
      ]);

    const result = adaptSessionForInjuries(
      original,
      constraint,
      lib,
      ctx,
    );

    const ids = result.session.items.map(
      (i) => i.exerciseId,
    );

    expect(ids).not.toContain(
      'tendon_iso_low',
    );
    expect(ids).toContain(
      'extensor_band',
    );
    expect(ids).toContain(
      'tendon_glides',
    );
  });

  it('does not modify a completed session', () => {
    const original = {
      ...session(
        'Historical session',
        ['max_hang_20_hc'],
      ),
      status: 'done' as const,
    };

    const constraint =
      combineInjuryConstraints([
        constraintForInjury(pulley(1))!,
      ]);

    const result = adaptSessionForInjuries(
      original,
      constraint,
      lib,
      ctx,
    );

    expect(result.changed).toBe(false);
    expect(result.session).toBe(original);
  });

  it('Stage 4 still blocks max-intensity hangs and restricted grips', () => {
    const original: PlannedSession = {
      ...session('Return loading', []),
      items: [
        item('max_hang_20_open', 'main', 20),
        item('max_hang_20_hc', 'main', 20),
      ],
    };

    const constraint =
      combineInjuryConstraints([
        constraintForInjury(pulley(4))!,
      ]);

    const result = adaptSessionForInjuries(
      original,
      constraint,
      lib,
      ctx,
    );

    expect(
      result.session.items.some(
        (i) => i.exerciseId === 'max_hang_20_open',
      ),
    ).toBe(false);

    expect(
      result.session.items.some(
        (i) => i.exerciseId === 'max_hang_20_hc',
      ),
    ).toBe(false);

    expect(
      result.decisions.some(
        (d) =>
          d.exerciseId === 'max_hang_20_open' &&
          d.action === 'remove',
      ),
    ).toBe(true);
  });

  it('reapplying a load modification does not compound load or notes', () => {
    const original = {
      ...session('Tendon loading', ['tendon_iso_low']),
      items: [item('tendon_iso_low', 'main', 20)],
    };
    const constraint = combineInjuryConstraints([
      constraintForInjury(pulley(4))!,
    ]);

    const first = adaptSessionForInjuries(original, constraint, lib, ctx).session;
    const second = adaptSessionForInjuries(first, constraint, lib, ctx).session;

    expect(second.items[0].load.value).toBe(first.items[0].load.value);
    expect(second.items[0].notes).toBe(first.items[0].notes);
    expect(second.title).toBe(first.title);
    expect(second.title).not.toContain('(injury adapted)');
    expect(second.injuryAdapted).toBe(true);
    expect(second.items).toEqual(first.items);
  });

  it('two injuries use the combined most restrictive constraint', () => {
    const c1 = constraintForInjury(
      pulley(4),
    )!;

    const c2 = constraintForInjury(
      pulley(1, {
        id: 'left-a3',
        location: {
          region: 'finger',
          side: 'left',
          finger: 'middle',
          structure: 'A3',
        },
      }),
    )!;

    const combined =
      combineInjuryConstraints([c1, c2]);

    const original = session(
      'Mixed session',
      [
        'max_hang_20_open',
        'weighted_pullup',
      ],
    );

    const result = adaptSessionForInjuries(
      original,
      combined,
      lib,
      ctx,
    );

    expect(
      result.session.items.some(
        (i) =>
          i.exerciseId ===
          'max_hang_20_open',
      ),
    ).toBe(false);

    expect(
      result.session.items.some(
        (i) =>
          i.exerciseId ===
          'weighted_pullup',
      ),
    ).toBe(true);
  });
});

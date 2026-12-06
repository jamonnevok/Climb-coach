import { describe, expect, it } from 'vitest';
import type { InjuryEpisode } from '../src/data/schema';
import { exerciseLibrary, references } from '../src/config';
import { buildLibrary } from '../src/engine/library';
import type { PainEvaluation } from '../src/engine/pain';
import {
  combineInjuryConstraints,
  constraintForInjury,
  effectiveInjuryConstraint,
} from '../src/engine/injuryConstraints';

function injury(
  stage: number,
  override: Partial<InjuryEpisode> = {},
): InjuryEpisode {
  return {
    id: `inj-${stage}`,
    createdAt: '',
    updatedAt: '',
    start: '2026-11-01',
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

describe('pulley injury constraints', () => {
  it('references recovery exercises present in the validated exercise library', () => {
    const ids = [1, 2, 3, 4].flatMap(
      (stage) => constraintForInjury(injury(stage))!.recoveryExerciseIds,
    );
    const library = buildLibrary();

    expect(ids.length).toBeGreaterThan(0);
    for (const id of ids) {
      const exercise = library.get(id);
      expect(exercise, `${id} exists`).toBeDefined();
      expect(exercise).toMatchObject({
        id,
        category: expect.any(String),
        fingerIntensity: expect.any(String),
        timer: {
          kind: expect.any(String),
          sets: expect.any(Number),
          reps: expect.any(Number),
          workS: expect.any(Number),
          restS: expect.any(Number),
          setRestS: expect.any(Number),
        },
        loadMode: expect.any(String),
        rationale: expect.any(String),
        references: expect.any(Array),
      });
    }

    const badReferences = exerciseLibrary
      .filter((exercise) => ids.includes(exercise.id))
      .flatMap((exercise) => exercise.references.filter((reference) => !references[reference]));
    expect(badReferences).toEqual([]);
  });

  it('Stage 1 blocks climbing and normal finger loading', () => {
    const c = constraintForInjury(injury(1))!;

    expect(c.allowClimbing).toBe(false);
    expect(c.allowFingerTraining).toBe(false);
    expect(c.maxFingerIntensity).toBe('none');
    expect(c.loadFactor).toBe(0);
    expect(c.recoveryExerciseIds).toContain('tendon_glides');
  });

  it('Stage 2 allows only controlled recovery loading', () => {
    const c = constraintForInjury(injury(2))!;

    expect(c.allowClimbing).toBe(false);
    expect(c.allowFingerTraining).toBe(false);
    expect(c.maxFingerIntensity).toBe('low');
    expect(c.allowedGrips).toEqual(['open_hand']);
    expect(c.recoveryExerciseIds).toContain(
      'pulley_rehab_nohang_iso',
    );
  });

  it('Stage 3 allows easy climbing but not normal finger training', () => {
    const c = constraintForInjury(injury(3))!;

    expect(c.allowClimbing).toBe(true);
    expect(c.allowFingerTraining).toBe(false);
    expect(c.maxFingerIntensity).toBe('moderate');
    expect(c.allowedGrips).toContain('open_hand');
    expect(c.blockedGrips).toContain('full_crimp');
    expect(c.blockedGrips).toContain(
      'pocket_2f_middle',
    );
  });

  it('Stage 4 allows moderate finger loading and half crimp', () => {
    const c = constraintForInjury(injury(4))!;

    expect(c.allowClimbing).toBe(true);
    expect(c.allowFingerTraining).toBe(true);
    expect(c.maxFingerIntensity).toBe('moderate');
    expect(c.loadFactor).toBe(0.7);
    expect(c.allowedGrips).toContain('half_crimp');
    expect(c.blockedGrips).toContain('full_crimp');
  });

  it('Stage 5 allows high but not maximum normal loading', () => {
    const c = constraintForInjury(injury(5))!;

    expect(c.allowFingerTraining).toBe(true);
    expect(c.maxFingerIntensity).toBe('high');
    expect(c.loadFactor).toBe(0.85);
    expect(c.blockedGrips).toContain('full_crimp');
  });

  it('resolved injury creates no active constraint', () => {
    expect(
      constraintForInjury(
        injury(3, {
          status: 'resolved',
          end: '2026-11-20',
        }),
      ),
    ).toBeNull();
  });

  it('red current pain overrides a later recovery stage', () => {
    const pain: PainEvaluation = {
      key: 'finger:right:middle:A2',
      location: {
        region: 'finger',
        side: 'right',
        finger: 'middle',
        structure: 'A2',
      },
      light: 'red',
      maxPain: 6,
      worseNextMorning: false,
      redFlags: [],
      aggravatingGrips: [],
      firstSeen: '2026-11-20',
      lastSeen: '2026-11-20',
      reasons: ['Pain up to 6/10.'],
    };

    const c = constraintForInjury(
      injury(4),
      pain,
    )!;

    expect(c.severity).toBe('stop');
    expect(c.allowClimbing).toBe(false);
    expect(c.allowFingerTraining).toBe(false);
    expect(c.maxFingerIntensity).toBe('none');
    expect(c.loadFactor).toBe(0);
  });

  it('combines two injuries using the most restrictive rules', () => {
    const later = constraintForInjury(injury(4))!;
    const early = constraintForInjury(
      injury(1, {
        id: 'left-a3',
        location: {
          region: 'finger',
          side: 'left',
          finger: 'middle',
          structure: 'A3',
        },
      }),
    )!;

    const c = combineInjuryConstraints([
      later,
      early,
    ])!;

    expect(c.allowClimbing).toBe(false);
    expect(c.allowFingerTraining).toBe(false);
    expect(c.maxFingerIntensity).toBe('none');
    expect(c.loadFactor).toBe(0);
    expect(c.injuryIds).toHaveLength(2);
  });

  it('builds an effective constraint from active injuries', () => {
    const c = effectiveInjuryConstraint([
      injury(3),
      injury(1, {
        id: 'left',
        location: {
          region: 'finger',
          side: 'left',
          finger: 'middle',
          structure: 'A3',
        },
      }),
    ])!;

    expect(c.allowClimbing).toBe(false);
    expect(c.maxFingerIntensity).toBe('none');
  });
});

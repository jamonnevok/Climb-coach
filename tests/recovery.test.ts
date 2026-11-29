import { describe, expect, it } from 'vitest';
import { evaluateRecoveryProgression } from '../src/engine/pain';
import type {
  InjuryEpisode,
  PainEntry,
  PainMoment,
  RedFlag,
} from '../src/data/schema';

const location = {
  region: 'finger' as const,
  side: 'right' as const,
  finger: 'ring' as const,
  structure: 'A2' as const,
};

const injury: InjuryEpisode = {
  id: 'inj',
  createdAt: '',
  updatedAt: '',
  start: '2026-11-01',
  end: null,
  location,
  cause: 'overuse',
  status: 'active',
  recoveryAccepted: true,
  protocolId: 'pulley_strain',
  protocolStage: 2,
  stageStartedAt: '2026-11-10',
  previousWeaknessActive: true,
};

let n = 0;

function pain(
  date: string,
  moment: PainMoment,
  situation: PainEntry['situation'],
  value: number,
  redFlags: RedFlag[] = [],
): PainEntry {
  return {
    id: `p${++n}`,
    createdAt: '',
    updatedAt: '',
    date,
    at: `${date}T12:00:00Z`,
    location,
    moment,
    situation,
    pain: value,
    redFlags,
  };
}

const criteria = {
  minDays: 7,
  maxRestPain: 2,
  maxLoadedPain: 2,
  requireStableNextMorning: true,
  requiredToleratedLoads: 2,
};

const good = () => [
  pain('2026-11-17', 'during', 'loaded', 2),
  pain('2026-11-18', 'next_morning', 'loaded', 1),
  pain('2026-11-19', 'during', 'rest', 1),
  pain('2026-11-19', 'during', 'loaded', 1),
  pain('2026-11-20', 'next_morning', 'loaded', 1),
];

describe('recovery progression', () => {
  it('progresses when all criteria are satisfied', () => {
    expect(
      evaluateRecoveryProgression(
        injury,
        good(),
        '2026-11-20',
        criteria,
      ).eligible,
    ).toBe(true);
  });

  it('does not progress from elapsed time alone', () => {
    const r = evaluateRecoveryProgression(
      injury,
      [],
      '2026-11-20',
      criteria,
    );

    expect(r.eligible).toBe(false);
    expect(r.missingData).toContain('Pain at rest');
    expect(r.missingData).toContain('Pain under a repeatable load');
  });

  it('blocks rest pain above threshold', () => {
    const xs = good();
    xs.push(pain('2026-11-20', 'during', 'rest', 3));

    expect(
      evaluateRecoveryProgression(
        injury,
        xs,
        '2026-11-20',
        criteria,
      ).eligible,
    ).toBe(false);
  });

  it('blocks loaded pain above threshold', () => {
    const xs = good();
    xs.push(pain('2026-11-20', 'during', 'loaded', 3));

    expect(
      evaluateRecoveryProgression(
        injury,
        xs,
        '2026-11-20',
        criteria,
      ).eligible,
    ).toBe(false);
  });

  it('blocks red flags', () => {
    const xs = good();
    xs.push(pain('2026-11-20', 'during', 'rest', 1, ['swelling']));

    expect(
      evaluateRecoveryProgression(
        injury,
        xs,
        '2026-11-20',
        criteria,
      ).eligible,
    ).toBe(false);
  });

  it('blocks worsening next-morning symptoms', () => {
    const xs = good();
    xs.push(pain('2026-11-21', 'next_morning', 'loaded', 4));

    const result = evaluateRecoveryProgression(
      injury,
      xs,
      '2026-11-21',
      criteria,
    );

    expect(result.eligible).toBe(false);
    expect(result.reasons).toContain(
      'Symptoms were worse the next morning.',
    );
  });

  it('tracks palpation pain without using it alone as a gate', () => {
    const xs = good();
    xs.push(pain('2026-11-20', 'during', 'palpation', 7));

    const result = evaluateRecoveryProgression(
      injury,
      xs,
      '2026-11-20',
      criteria,
    );

    expect(result.palpationPain).toBe(7);
    expect(result.eligible).toBe(true);
  });

  it('requires the configured number of tolerated loaded exposures', () => {
    const xs = [
      pain('2026-11-19', 'during', 'rest', 1),
      pain('2026-11-19', 'during', 'loaded', 1),
      pain('2026-11-20', 'next_morning', 'loaded', 1),
    ];

    const result = evaluateRecoveryProgression(
      injury,
      xs,
      '2026-11-20',
      criteria,
    );

    expect(result.eligible).toBe(false);
    expect(result.toleratedLoads).toBe(1);
  });
});

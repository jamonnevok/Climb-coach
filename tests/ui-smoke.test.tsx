/**
 * UI smoke test: every page renders (server-side) on an empty and on a seeded database.
 * Catches runtime errors in render paths without a browser.
 */
import { describe, expect, it } from 'vitest';
import { renderToString } from 'react-dom/server';
import { MemoryStorage } from '../src/data/storage';
import { Repo } from '../src/data/repo';
import { Services } from '../src/app/services';
import { StoreProvider } from '../src/ui/store';
import { App } from '../src/ui/App';
import { SessionReview } from '../src/ui/components/forms';
import { TodayPage } from '../src/ui/pages/Today';
import { PlanPage } from '../src/ui/pages/Plan';
import { SessionPage } from '../src/ui/pages/Session';
import { LogPage } from '../src/ui/pages/Log';
import { StatsPage } from '../src/ui/pages/Stats';
import { BodyPage } from '../src/ui/pages/Body';
import { SettingsPage } from '../src/ui/pages/Settings';
import { OnboardingPage } from '../src/ui/pages/Onboarding';
import { buildColdStartSeed, SUGGESTED_COLD_START } from '../src/engine/coldStart';
import { allSessions } from '../src/engine/planOps';
import { BENCHMARKS } from './fixtures';

const now = new Date('2026-11-24T08:00:00Z');

function pages(extra: [string, JSX.Element][] = []): [string, JSX.Element][] {
  return [
    ['today', <TodayPage />],
    ['plan', <PlanPage />],
    ['session', <SessionPage parts={['session']} />],
    ['log', <LogPage parts={['log']} />],
    ['stats', <StatsPage />],
    ['body', <BodyPage parts={['body']} />],
    ['settings', <SettingsPage />],
    ['onboarding', <OnboardingPage />],
    ['app', <App />],
    ...extra,
  ];
}

describe('UI smoke', () => {
  it('renders the optional two-question review and suggests pain logging for tenderness', () => {
    const empty = renderToString(<SessionReview review={{}} onChange={() => {}} />);
    expect(empty).toContain('How did it feel? (optional)');
    expect(empty).toContain('Fingers afterwards? (optional)');
    expect(empty).not.toContain('Consider logging pain');
    const tender = renderToString(<SessionReview review={{ fingers: 'tender' }} onChange={() => {}} />);
    expect(tender).toContain('Consider logging pain');
  });

  it('renders every page on empty and seeded data', async () => {
    const svc = new Services(new Repo(new MemoryStorage(), () => now), () => now);
    await svc.boot();
    let init = await svc.derived();
    for (const [, el] of pages()) expect(renderToString(<StoreProvider svc={svc} initial={init}>{el}</StoreProvider>).length > 0).toBe(true);
    expect(renderToString(<StoreProvider svc={svc} initial={init}><PlanPage /></StoreProvider>)).not.toContain('Recovery mode');
    expect(renderToString(<StoreProvider svc={svc} initial={init}><TodayPage /></StoreProvider>)).not.toContain('Recovery mode');

    await svc.updateSettings({ coldStart: buildColdStartSeed(SUGGESTED_COLD_START, '2026-11-01'), onboardingDone: true });
    for (const b of BENCHMARKS) await svc.saveBenchmark({ ...b, id: undefined, createdAt: undefined, updatedAt: undefined });
    await svc.generatePlan();
    await svc.validateAllWeeks();
    await svc.saveCheckin({ date: '2026-11-24', sleepQuality: 3, fatigue: 2, soreness: 3, stress: 3, motivation: 4, fingerStatus: 2 });
    await svc.savePain({ date: '2026-11-24', at: '2026-11-24T07:00:00Z', location: { region: 'finger', side: 'right', finger: 'ring', structure: 'A2' }, moment: 'next_morning', situation: 'loaded', pain: 4, redFlags: [] });
    await svc.saveInjury({ start: '2026-10-01', end: null, location: { region: 'finger', side: 'right', finger: 'ring', structure: 'A2' }, cause: 'crimp', status: 'active', protocolId: 'pulley_strain', protocolStage: 2 });
    await svc.refreshProposals();
    init = await svc.derived();
    const recoveryPlan = renderToString(<StoreProvider svc={svc} initial={init}><PlanPage /></StoreProvider>);
    expect(recoveryPlan).toContain('Recovery mode');
    expect(recoveryPlan).toContain('R ring A2 · Stage 2');
    expect(recoveryPlan).toContain('bg-teal-500/15 text-teal-300');
    const todayHtml = renderToString(<StoreProvider svc={svc} initial={init}><TodayPage /></StoreProvider>);
    expect(todayHtml).toContain('Recovery mode');
    expect(todayHtml).toContain('R ring A2 · Stage 2 · Low-load isometrics');
    expect(todayHtml).toContain('Underlying block: Strength');
    expect(todayHtml).toContain('Training is adapted while this injury recovers.');
    expect(todayHtml).toContain('Next recovery action:');
    expect(todayHtml).toContain('Linked to active injury');
    expect(todayHtml).toContain('R ring A2');
    expect(todayHtml).toContain('bg-teal-500/15 text-teal-300');
    const restDayData = { ...init, d: { ...init.d, todaySessions: [] } };
    const restDayHtml = renderToString(<StoreProvider svc={svc} initial={restDayData}><TodayPage /></StoreProvider>);
    expect(restDayHtml).toContain('Rest day.');
    expect(restDayHtml).toContain('Recovery mode');
    expect(restDayHtml).toContain('Next recovery action:');
    expect(init.d.pending.some((p) => p.title.startsWith('Drop "Finger prehab'))).toBe(false); // pre-start days skipped, not missed
    const tue = allSessions(init.d.plan!).find((s) => s.date === '2026-11-24' && s.kind !== 'prehab')!;
    const recoverySession = allSessions(init.d.plan!).find((session) =>
      session.items.some((item) => item.exerciseId === 'pulley_rehab_nohang_iso'),
    )!;
    const recoveryRunnerPlan = {
      ...init.d.plan!,
      weeks: init.d.plan!.weeks.map((week) => ({
        ...week,
        sessions: week.sessions.map((session) =>
          session.id === recoverySession.id
            ? { ...session, items: session.items.filter((item) => item.exerciseId === 'pulley_rehab_nohang_iso') }
            : session,
        ),
      })),
    };
    const recoveryRunnerData = { ...init, d: { ...init.d, plan: recoveryRunnerPlan } };
    const all = pages([
      ['runner', <SessionPage parts={['session', tue.id]} />],
      ['recovery-runner', <SessionPage parts={['session', recoverySession.id]} />],
      ['test', <SessionPage parts={['session', 'test', 'test_peak_force']} />],
    ]);
    for (const [, el] of all) expect(renderToString(<StoreProvider svc={svc} initial={init}>{el}</StoreProvider>).length > 0).toBe(true);
    expect(renderToString(
      <StoreProvider svc={svc} initial={recoveryRunnerData}>
        <SessionPage parts={['session', recoverySession.id]} />
      </StoreProvider>,
    )).toContain('Pulley recovery isometrics');
    expect(renderToString(<StoreProvider svc={svc} initial={init}><TodayPage /></StoreProvider>).includes('Proposals')).toBe(true);

    await svc.savePain({
      date: '2026-11-24',
      at: '2026-11-24T08:30:00Z',
      location: { region: 'finger', side: 'right', finger: 'ring', structure: 'A2' },
      moment: 'during',
      situation: 'loaded',
      pain: 6,
      redFlags: [],
    });
    const stopped = await svc.derived();
    const stoppedHtml = renderToString(<StoreProvider svc={svc} initial={stopped}><TodayPage /></StoreProvider>);
    expect(stoppedHtml).toContain('Recovery loading paused today');
    expect(stoppedHtml).toContain('Pain up to 6/10.');
    expect(stoppedHtml).toContain('Current pain state requires stopping finger loading.');
    expect(stoppedHtml).toContain('Linked to active injury');
    expect(stoppedHtml).toContain('R ring A2');

    await svc.saveInjury({
      start: '2026-11-10',
      end: null,
      location: { region: 'shoulder', side: 'left' },
      cause: 'overuse',
      status: 'active',
      protocolId: 'shoulder',
      protocolStage: 1,
    });
    const multiple = await svc.derived();
    const multipleHtml = renderToString(<StoreProvider svc={svc} initial={multiple}><TodayPage /></StoreProvider>);
    expect(multipleHtml).toContain('R ring A2 · Stage 2 · Low-load isometrics');
    expect(multipleHtml).toContain('L shoulder · Stage 1 · Settle');
    expect(multipleHtml).toContain('Recovery loading paused today');
  });
});

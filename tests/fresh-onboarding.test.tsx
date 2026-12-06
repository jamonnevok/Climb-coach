import { describe, expect, it } from 'vitest';
import { renderToString } from 'react-dom/server';
import { MemoryStorage } from '../src/data/storage';
import { Repo } from '../src/data/repo';
import { Services } from '../src/app/services';
import { StoreProvider } from '../src/ui/store';
import { OnboardingPage } from '../src/ui/pages/Onboarding';
import { TodayPage } from '../src/ui/pages/Today';
import { SettingsPage } from '../src/ui/pages/Settings';
import { allSessions } from '../src/engine/planOps';

const now = new Date('2026-11-24T08:00:00Z');

describe('fresh-climber onboarding', () => {
  it('starts onboarding with neutral defaults and no personal history', async () => {
    const svc = new Services(new Repo(new MemoryStorage(), () => now), () => now);
    await svc.boot();
    const init = await svc.derived();
    expect(init.d.settings.onboardingDone).toBe(false);
    expect(init.d.profile.bodyMassKg).toBe(70);
    expect(init.d.profile.injuryHistory).toBe('');
    expect(init.d.profile.goal.grade).toBe('unknown');
    expect(init.data.sessions).toEqual([]);
    expect(init.data.plans).toEqual([]);
    expect(init.data.climbs).toEqual([]);
    expect(init.data.injuries).toEqual([]);
    expect(init.data.benchmarks).toEqual([]);
  });

  it('renders simple welcome language and optional connections in neutral UI', async () => {
    const svc = new Services(new Repo(new MemoryStorage(), () => now), () => now);
    await svc.boot();
    const init = await svc.derived();
    const welcome = renderToString(<StoreProvider svc={svc} initial={init}><OnboardingPage /></StoreProvider>);
    expect(welcome).toContain('Climb Coach');
    expect(welcome).toContain('Get started');
    expect(welcome).toContain('Your data stays on this device by default');
    expect(welcome).not.toContain('GitHub token');
    expect(welcome).not.toContain('ACWR');
    expect(welcome).not.toContain('Tindeq');

    const settings = renderToString(<StoreProvider svc={svc} initial={init}><SettingsPage /></StoreProvider>);
    expect(settings).toContain('Improve personalization');
    expect(settings).toContain('Add assessment');
    expect(settings).toContain('Cloud backup');
  });

  it('generates a first plan with unknown disciplines and no integrations or benchmarks', async () => {
    const svc = new Services(new Repo(new MemoryStorage(), () => now), () => now);
    await svc.boot();
    await svc.updateProfile({
      bodyMassKg: 65,
      gradeBoulderBoard: 'unknown',
      gradeBoulderOutdoor: 'none',
      gradeSportRedpoint: 'none',
      gradeSportOnsight: 'none',
      goal: { discipline: 'boulder', style: 'onsight', grade: 'unknown', horizonMonthsMin: 3, horizonMonthsMax: 6, targetDate: null },
    });
    await svc.updateSettings({ sessionsPerWeek: 3, preferredDays: [1, 3, 5], onboardingDone: true });
    const plan = await svc.generatePlan('Initial quick start plan');
    expect(plan.weeks.length).toBeGreaterThan(0);
    expect(allSessions(plan).length).toBeGreaterThan(0);
    const init = await svc.derived();
    expect(init.d.settings.onboardingDone).toBe(true);
    expect(init.d.plan?.id).toBe(plan.id);
    expect(init.data.benchmarks).toEqual([]);
    expect(renderToString(<StoreProvider svc={svc} initial={init}><TodayPage /></StoreProvider>).length).toBeGreaterThan(0);
  });

  it('keeps optional integrations available later', async () => {
    const svc = new Services(new Repo(new MemoryStorage(), () => now), () => now);
    await svc.boot();
    const init = await svc.derived();
    const html = renderToString(<StoreProvider svc={svc} initial={init}><SettingsPage /></StoreProvider>);
    expect(html).toContain('Kilter logbook');
    expect(html).toContain('Finger force');
    expect(html).toContain('Sleep and recovery');
    expect(html).toContain('Cloud backup');
  });
});

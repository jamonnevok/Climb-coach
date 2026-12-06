/** Short first-run onboarding: welcome → level → goal → schedule → first plan. */
import { useState } from 'react';
import { useStore } from '../store';
import { navigate } from '../router';
import { Button, Card, Field, Segmented, Stepper } from '../components/ui';
import { FONT_GRADES, SPORT_GRADES } from '../../lib/grades';
import { QuestionnaireForm } from './Settings';

const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
type Discipline = 'boulder' | 'sport';
type LevelChoice = 'unknown' | 'none' | string;

export function OnboardingPage() {
  const { d, svc, run } = useStore();
  const [step, setStep] = useState(0);
  const [goalDiscipline, setGoalDiscipline] = useState<Discipline>('boulder');
  const [boardLevel, setBoardLevel] = useState<LevelChoice>(d.profile.gradeBoulderBoard);
  const [outdoorLevel, setOutdoorLevel] = useState<LevelChoice>(d.profile.gradeBoulderOutdoor);
  const [sportLevel, setSportLevel] = useState<LevelChoice>(d.profile.gradeSportRedpoint);
  const [goalGrade, setGoalGrade] = useState(d.profile.goal.grade === 'unknown' ? '' : d.profile.goal.grade);
  const [targetDate, setTargetDate] = useState('');
  const [bodyMassKg, setBodyMassKg] = useState(d.profile.bodyMassKg);
  const [sessions, setSessions] = useState(d.settings.sessionsPerWeek);
  const [preferredDays, setPreferredDays] = useState(d.settings.preferredDays);
  const [assessment, setAssessment] = useState(false);
  const steps = ['Welcome', 'Climbing level', 'Goal', 'Availability', 'Personalize', ...(assessment ? ['Assessment'] : [])];
  const nextStep = () => setStep((x) => Math.min(steps.length - 1, x + 1));

  const saveAndGenerate = () =>
    void run(async () => {
      await svc.updateProfile({
        bodyMassKg,
        gradeBoulderBoard: boardLevel,
        gradeBoulderOutdoor: outdoorLevel,
        gradeSportRedpoint: sportLevel,
        gradeSportOnsight: sportLevel,
        goal: {
          discipline: goalDiscipline,
          style: 'onsight',
          grade: goalGrade || 'unknown',
          horizonMonthsMin: 3,
          horizonMonthsMax: 6,
          targetDate: targetDate || null,
        },
      });
      await svc.updateSettings({ sessionsPerWeek: sessions, preferredDays, onboardingDone: true });
      await svc.generatePlan('Initial quick start plan');
      sessionStorage.setItem('climbcoach:firstPlanReady', 'true');
      navigate('today');
    }, 'Your first training block is ready');

  return (
    <div className="space-y-5 max-w-xl mx-auto">
      {step > 0 && (
        <>
          <div className="text-sm text-muted">Step {step}/{steps.length - 1}</div>
          <h1 className="text-2xl font-bold">{steps[step]}</h1>
          <div className="flex gap-1">
            {steps.slice(1).map((x, i) => <div key={x} className={`h-1 flex-1 rounded ${i + 1 <= step ? 'bg-accent' : 'bg-line'}`} />)}
          </div>
        </>
      )}
      {step === 0 && (
        <div className="space-y-6 pt-8">
          <div>
            <h1 className="text-3xl font-bold">Climb Coach</h1>
            <p className="mt-3 text-lg text-muted">Build a training plan around your climbing level, goals and availability.</p>
          </div>
          <Card className="space-y-3 text-sm">
            <p>✓ Your training adapts as you log sessions.</p>
            <p>✓ Your data stays on this device by default.</p>
            <p>✓ Optional integrations can be added later.</p>
          </Card>
          <Button className="w-full" onClick={nextStep}>Get started</Button>
        </div>
      )}
      {step === 1 && (
        <Card className="space-y-4">
          <Field label="Body mass (kg)" hint="Used to scale finger and pulling work. Metric units.">
            <Stepper value={bodyMassKg} onChange={setBodyMassKg} min={30} max={180} step={1} />
          </Field>
          <p className="text-sm font-semibold">What do you climb?</p>
          <Field label="Indoor / board bouldering">
            <select value={boardLevel} onChange={(e) => setBoardLevel(e.target.value)}>
              <option value="unknown">I don't know</option>
              <option value="none">I don't climb this style</option>
              {FONT_GRADES.map((g) => <option key={g}>{g}</option>)}
            </select>
          </Field>
          <Field label="Outdoor bouldering">
            <select value={outdoorLevel} onChange={(e) => setOutdoorLevel(e.target.value)}>
              <option value="unknown">I don't know</option>
              <option value="none">I don't climb this style</option>
              {FONT_GRADES.map((g) => <option key={g}>{g}</option>)}
            </select>
          </Field>
          <Field label="Sport climbing">
            <select value={sportLevel} onChange={(e) => setSportLevel(e.target.value)}>
              <option value="unknown">I don't know</option>
              <option value="none">I don't climb this style</option>
              {SPORT_GRADES.map((g) => <option key={g}>{g}</option>)}
            </select>
          </Field>
          <Button className="w-full" onClick={nextStep}>Continue</Button>
        </Card>
      )}
      {step === 2 && (
        <Card className="space-y-4">
          <Field label="What do you want to improve?">
            <Segmented value={goalDiscipline} onChange={(v) => setGoalDiscipline(v as Discipline)} options={[{ value: 'boulder', label: 'Bouldering' }, { value: 'sport', label: 'Sport climbing' }]} />
          </Field>
          <Field label="Goal grade">
            <select value={goalGrade} onChange={(e) => setGoalGrade(e.target.value)}>
              <option value="">I don't know yet</option>
              {(goalDiscipline === 'sport' ? SPORT_GRADES : FONT_GRADES).map((g) => <option key={g}>{g}</option>)}
            </select>
          </Field>
          <Field label="Target date (optional)">
            <input type="date" value={targetDate} onChange={(e) => setTargetDate(e.target.value)} />
          </Field>
          <Button className="w-full" onClick={nextStep}>Continue</Button>
        </Card>
      )}
      {step === 3 && (
        <Card className="space-y-4">
          <Field label="Sessions per week">
            <Stepper value={sessions} onChange={setSessions} min={1} max={4} />
          </Field>
          <Field label="Preferred training days">
            <div className="flex gap-1">
              {DAYS.map((day, i) => (
                <button key={day} type="button" onClick={() => setPreferredDays(preferredDays.includes(i) ? preferredDays.filter((d) => d !== i) : [...preferredDays, i].sort())} className={`flex-1 h-10 rounded-lg text-sm ${preferredDays.includes(i) ? 'bg-accent text-black font-semibold' : 'bg-line/50 text-muted'}`}>
                  {day}
                </button>
              ))}
            </div>
          </Field>
          <Button className="w-full" onClick={nextStep}>Continue</Button>
        </Card>
      )}
      {step === 4 && (
        <div className="space-y-3">
          <Card className="space-y-3">
            <div className="font-semibold">Quick Start <span className="text-accent text-xs">Recommended</span></div>
            <p className="text-sm text-muted">Start from your climbing level. Climb Coach will personalize your training further as you log sessions.</p>
            <Button className="w-full" onClick={saveAndGenerate}>Start with a quick plan</Button>
          </Card>
          <Card className="space-y-3">
            <div className="font-semibold">Assess me</div>
            <p className="text-sm text-muted">Add strength tests and a short questionnaire for more individualized starting prescriptions.</p>
            <Button tone="ghost" className="w-full" onClick={() => { setAssessment(true); setStep(5); }}>Add assessment</Button>
          </Card>
        </div>
      )}
      {assessment && step === 5 && (
        <Card className="space-y-3">
          <QuestionnaireForm onSaved={() => undefined} />
          <p className="text-xs text-muted">Assessment is optional. You can continue to your plan at any time.</p>
          <Button className="w-full" onClick={saveAndGenerate}>Generate my plan</Button>
        </Card>
      )}
      {step > 0 && step < 4 && (
        <button type="button" className="text-sm text-muted" onClick={() => setStep(step - 1)}>‹ Back</button>
      )}
    </div>
  );
}

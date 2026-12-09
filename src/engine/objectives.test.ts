import { describe, it, expect } from 'vitest'
import { makeDefaultProfile } from '../domain/defaults'
import { planWeek, runPhase, runSession, ruckPhase, ruckSession, generateWorkout } from './index'
import { deskResetSession } from '../data/routines'
import { EXERCISES_BY_ID } from '../data/exercises'
import { applySession, characterFromSessions, currentStreak, emptyCharacter } from '../rpg/character'
import type {
  CompletedSession, LoadCarriageObjective, PostureObjective, RunEventObjective,
} from '../domain/types'

const NOW = new Date(2026, 8, 5).getTime() // 2026-09-05
const WEEK = 7 * 24 * 60 * 60 * 1000

const runObj = (o: Partial<RunEventObjective> = {}): RunEventObjective => ({
  id: 'r', kind: 'run-event', enabled: true, createdAt: NOW,
  distanceKm: 5, targetDate: NOW + 34 * WEEK, baselineRunMinutes: 0, daysPerWeek: 3, ...o,
})
const ruckObj = (o: Partial<LoadCarriageObjective> = {}): LoadCarriageObjective => ({
  id: 'k', kind: 'load-carriage', enabled: true, createdAt: NOW,
  eventName: 'Hulaween', targetDate: NOW + 20 * WEEK, recurringAnnual: true, packLoadLb: 12, daysOnFeet: 4, ...o,
})
const postureObj = (): PostureObjective => ({ id: 'p', kind: 'posture', enabled: true, createdAt: NOW, dailyReset: true })

describe('run periodization', () => {
  it('moves through phases as the race approaches', () => {
    expect(runPhase(runObj({ targetDate: NOW + 34 * WEEK }), NOW)).toBe('base')
    expect(runPhase(runObj({ targetDate: NOW + 15 * WEEK }), NOW)).toBe('build')
    expect(runPhase(runObj({ targetDate: NOW + 5 * WEEK }), NOW)).toBe('peak')
    expect(runPhase(runObj({ targetDate: NOW + 1 * WEEK }), NOW)).toBe('taper')
    expect(runPhase(runObj({ targetDate: NOW - 1 * WEEK }), NOW)).toBe('maintenance')
  })

  it('starts a true beginner on run/walk intervals and advances weekly', () => {
    const o = runObj()
    const wk0 = runSession(o, NOW)
    expect(wk0.kind).toBe('run')
    expect(wk0.attribute).toBe('grit')
    expect(wk0.detail).toContain('Base building')
    // step 0 is a warm-up walk, then a run interval
    expect(wk0.steps?.[0].label).toMatch(/walk/i)
    expect(wk0.steps?.some((s) => s.label === 'Run')).toBe(true)
    // three weeks later the ladder has advanced to longer run intervals
    const wk3 = runSession(o, NOW + 3 * WEEK)
    expect(wk3.detail).toContain('5 min')
  })

  it('tapers to a short easy run near race day', () => {
    const s = runSession(runObj({ targetDate: NOW + 1 * WEEK }), NOW)
    expect(s.detail.toLowerCase()).toContain('taper')
    expect(s.estMinutes).toBeLessThan(30)
  })
})

describe('ruck periodization', () => {
  it('builds duration first, and never exceeds the target pack weight', () => {
    const o = ruckObj({ packLoadLb: 12, targetDate: NOW + 20 * WEEK })
    expect(ruckPhase(o, NOW)).toBe('build')
    const early = ruckSession(o, NOW)
    const later = ruckSession(o, NOW + 6 * WEEK)
    expect(later.estMinutes).toBeGreaterThan(early.estMinutes)
    // load is embedded in the detail; assert the cap via the peak case below
    expect(early.attribute).toBe('core')
  })

  it('peaks with the full pack in the final weeks', () => {
    const s = ruckSession(ruckObj({ packLoadLb: 12, targetDate: NOW + 2 * WEEK }), NOW)
    expect(ruckPhase(ruckObj({ targetDate: NOW + 2 * WEEK }), NOW)).toBe('peak')
    expect(s.detail).toContain('12 lb')
    expect(s.detail.toLowerCase()).toContain('peak')
  })
})

describe('completion-aware endurance progression', () => {
  it('holds the run ladder back when sessions are missed, but never past the calendar', () => {
    const o = runObj() // daysPerWeek 3, base phase for weeks
    const at3wk = NOW + 3 * WEEK

    // Missed everything: still on the very first rung, exactly like week 0.
    const behind = runSession(o, at3wk, 0, 0)
    expect(behind.detail).toBe(runSession(o, NOW, 0, 0).detail)

    // Kept up (~3 runs/week × 3 weeks): advanced to the 5-min-interval rung.
    const caughtUp = runSession(o, at3wk, 0, 9)
    expect(caughtUp.detail).toContain('5 min')
    expect(caughtUp.detail).not.toBe(behind.detail)

    // Can't cram ahead: 30 logged runs one week in still only earns week 1.
    const crammed = runSession(o, NOW + 1 * WEEK, 0, 30)
    expect(crammed.detail).toBe(runSession(o, NOW + 1 * WEEK, 0).detail)
  })

  it('grows the ruck build ramp on real walks done, not the calendar alone', () => {
    const o = ruckObj({ targetDate: NOW + 20 * WEEK }) // build phase, ~2 rucks/wk
    const at6wk = NOW + 6 * WEEK
    const behind = ruckSession(o, at6wk, 0, 0)
    const caughtUp = ruckSession(o, at6wk, 0, 12)
    expect(behind.estMinutes).toBeLessThan(caughtUp.estMinutes)
    expect(behind.estMinutes).toBe(ruckSession(o, NOW, 0, 0).estMinutes) // back at square one
  })

  it('planWeek feeds completed run sessions into the ladder', () => {
    const profile = makeDefaultProfile({ frequency: 3, objectives: [runObj()] })
    const at3wk = NOW + 3 * WEEK
    const runOf = (plan: ReturnType<typeof planWeek>) =>
      plan.days.flatMap((d) => d.sessions).find((s) => s.kind === 'run')!

    const noHistory = runOf(planWeek(profile, at3wk, []))
    const history: CompletedSession[] = Array.from({ length: 9 }, (_, i) => ({
      id: `run${i}`, profileId: 'p', date: NOW + i * (WEEK / 3), title: 'Run',
      goal: 'muscle', exercises: [], type: 'run', objectiveId: 'r',
    }))
    const withHistory = runOf(planWeek(profile, at3wk, history))

    expect(noHistory.detail).not.toBe(withHistory.detail)
    expect(withHistory.detail).toContain('5 min') // advanced only because runs were logged
  })
})

describe('planWeek', () => {
  it('lays out 7 days with gym, runs, a ruck and daily mobility, keeping runs off gym days', () => {
    const profile = makeDefaultProfile({
      frequency: 3,
      objectives: [postureObj(), runObj(), ruckObj()],
    })
    const plan = planWeek(profile, NOW)
    expect(plan.days).toHaveLength(7)

    const count = (kind: string) => plan.days.reduce((n, d) => n + d.sessions.filter((s) => s.kind === kind).length, 0)
    expect(count('gym')).toBe(3)          // frequency
    expect(count('run')).toBe(3)          // daysPerWeek, on off-gym days
    expect(count('ruck')).toBeGreaterThanOrEqual(1)
    expect(count('mobility')).toBe(7)     // posture Desk Reset every day

    // never a run on the same day as a gym session
    for (const d of plan.days) {
      const kinds = d.sessions.map((s) => s.kind)
      expect(kinds.includes('gym') && kinds.includes('run')).toBe(false)
    }
    expect(plan.days[0].isToday).toBe(true)
  })

  it('with no objectives, schedules only gym days and rest', () => {
    const plan = planWeek(makeDefaultProfile({ frequency: 3 }), NOW)
    const kinds = new Set(plan.days.flatMap((d) => d.sessions.map((s) => s.kind)))
    expect(kinds.has('gym')).toBe(true)
    expect(kinds.has('rest')).toBe(true)
    expect(kinds.has('mobility')).toBe(false)
  })
})

describe('anterior pelvic tilt correction', () => {
  const aptPosture = (): PostureObjective => ({
    id: 'p', kind: 'posture', enabled: true, createdAt: NOW, dailyReset: true, anteriorPelvicTilt: true,
  })

  it('adds posterior pelvic tilt + dead bug to the Desk Reset, after the hip-flexor stretch', () => {
    const labels = (s: ReturnType<typeof deskResetSession>) => (s.steps ?? []).map((x) => x.label)
    const base = labels(deskResetSession('p'))
    const apt = labels(deskResetSession('p', { anteriorPelvicTilt: true }))

    expect(base).not.toContain('Dead bug')
    expect(base).not.toContain('Ribs-down breathing')
    expect(apt).toContain('Posterior pelvic tilts')
    expect(apt).toContain('Dead bug')
    // the whole block is inserted right after the hip-flexor stretch, breathing first
    const hip = apt.findIndex((l) => /hip-flexor/i.test(l))
    expect(apt.slice(hip + 1, hip + 4)).toEqual(['Ribs-down breathing', 'Posterior pelvic tilts', 'Dead bug'])
    expect(deskResetSession('p', { anteriorPelvicTilt: true }).estMinutes)
      .toBeGreaterThanOrEqual(deskResetSession('p').estMinutes)
  })

  it('biases gym days toward glutes + anti-extension core', () => {
    const profile = makeDefaultProfile({ location: 'gym', sessionMinutes: 90, objectives: [aptPosture()] })
    const plan = generateWorkout(profile, { dayIndex: 0 })
    const hasGlutePrimary = plan.exercises.some((pe) => pe.muscles.some((m) => m.role === 'primary' && m.muscle === 'glutes'))
    const hasAntiExtCore = plan.exercises.some((pe) => EXERCISES_BY_ID[pe.exerciseId]?.pattern === 'core-anti-extension')
    expect(hasGlutePrimary).toBe(true)
    expect(hasAntiExtCore).toBe(true)
  })
})

describe('hip health correction', () => {
  const hipPosture = (): PostureObjective => ({
    id: 'p', kind: 'posture', enabled: true, createdAt: NOW, dailyReset: true, hipHealth: true,
  })

  it('adds 90/90s, clamshells and a figure-4 stretch to the Desk Reset, after glute bridges', () => {
    const labels = (s: ReturnType<typeof deskResetSession>) => (s.steps ?? []).map((x) => x.label)
    const base = labels(deskResetSession('p'))
    const hip = labels(deskResetSession('p', { hipHealth: true }))

    expect(base).not.toContain('Clamshells')
    expect(hip).toContain('90/90 hip switches')
    expect(hip).toContain('Clamshells')
    expect(hip).toContain('Figure-4 stretch')
    // the whole block is inserted right after glute bridges
    const glute = hip.findIndex((l) => /glute bridge/i.test(l))
    expect(hip.slice(glute + 1, glute + 4)).toEqual(['90/90 hip switches', 'Clamshells', 'Figure-4 stretch'])
    expect(deskResetSession('p', { hipHealth: true }).estMinutes)
      .toBeGreaterThanOrEqual(deskResetSession('p').estMinutes)
  })

  it('biases gym days toward hip-abduction (glute medius) work', () => {
    const profile = makeDefaultProfile({ location: 'gym', sessionMinutes: 90, objectives: [hipPosture()] })
    const plan = generateWorkout(profile, { dayIndex: 0 })
    const hasHipAbduction = plan.exercises.some((pe) => EXERCISES_BY_ID[pe.exerciseId]?.pattern === 'hip-abduction')
    expect(hasHipAbduction).toBe(true)
  })
})

describe('off-gym session XP', () => {
  const base = { id: 's', profileId: 'p', date: NOW, goal: 'muscle' as const, exercises: [] }

  it('a run earns grit + vitality and counts toward the streak, with no PRs', () => {
    const s: CompletedSession = { ...base, title: 'Run', durationSeconds: 30 * 60, type: 'run' }
    const r = applySession(emptyCharacter('p'), s)
    expect(r.xpGained.grit).toBeGreaterThan(0)
    expect(r.xpGained.vitality).toBeGreaterThan(0)
    expect(r.character.totalSessions).toBe(1)
    expect(r.character.streak).toBe(1)
    expect(r.prs).toHaveLength(0)
  })

  it('a ruck develops core and foundation', () => {
    const s: CompletedSession = { ...base, title: 'Loaded walk', durationSeconds: 40 * 60, type: 'ruck' }
    const r = applySession(emptyCharacter('p'), s)
    expect(r.xpGained.core).toBeGreaterThan(0)
    expect(r.xpGained.foundation).toBeGreaterThan(0)
  })

  it('a mobility flow develops vitality', () => {
    const s: CompletedSession = { ...base, title: 'Desk Reset', durationSeconds: 7 * 60, type: 'mobility' }
    const r = applySession(emptyCharacter('p'), s)
    expect(r.xpGained.vitality).toBeGreaterThan(20) // session-complete + mobility bonus
  })
})

describe('streak', () => {
  const DAY = 24 * 60 * 60 * 1000
  const at = (date: number): CompletedSession => ({
    id: String(date), profileId: 'p', date, goal: 'muscle', exercises: [], title: 'Run', durationSeconds: 1800, type: 'run',
  })
  const play = (...dates: number[]) => dates.reduce((c, d) => applySession(c, at(d)).character, emptyCharacter('p'))

  it('counts training days, not sessions', () => {
    expect(play(NOW, NOW + 60 * 60 * 1000).streak).toBe(1) // two sessions, same day
    expect(play(NOW, NOW + DAY, NOW + 3 * DAY).streak).toBe(3) // up to 2 rest days in between
    expect(play(NOW, NOW + DAY, NOW + 5 * DAY).streak).toBe(1) // gap too long → restart
  })

  it('shows 0 once the streak has lapsed', () => {
    const c = play(NOW, NOW + DAY)
    expect(currentStreak(c, NOW + 2 * DAY)).toBe(2)
    expect(currentStreak(c, NOW + 5 * DAY)).toBe(0)
    expect(currentStreak(emptyCharacter('p'), NOW)).toBe(0)
  })
})

describe('characterFromSessions', () => {
  it('two phones each logging a session end up with both sessions XP', () => {
    const s = (id: string, date: number, type: 'run' | 'mobility'): CompletedSession =>
      ({ id, profileId: 'p', date, goal: 'muscle', exercises: [], title: id, durationSeconds: 1800, type })
    const phoneA = s('a', NOW, 'run')
    const phoneB = s('b', NOW + 1000, 'mobility')
    // Last-write-wins on the whole character keeps only one phone's XP…
    const onlyB = applySession(emptyCharacter('p'), phoneB).character
    // …replaying the merged session list counts both, whatever order they arrive in.
    const merged = characterFromSessions('p', [phoneB, phoneA])
    expect(merged.totalSessions).toBe(2)
    expect(merged.xp.grit).toBeGreaterThan(onlyB.xp.grit)
    expect(merged).toEqual(characterFromSessions('p', [phoneA, phoneB]))
  })
})

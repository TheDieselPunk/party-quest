import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import type { LocationId, PlannedSession, Profile } from '../domain/types'
import { ALL_ATTRIBUTES, ATTRIBUTE_LABEL } from '../domain/types'
import { useCharacter, useSessions, useActive } from '../store/hooks'
import { useSession } from '../store/session'
import { dayForIndex, weeklyVolumeTargets, volumeFromSessions, recentSessions, planWeek, behindHeadlines } from '../engine'
import { characterLevel, currentStreak, levelFromXp } from '../rpg/character'
import type { SessionRewards } from '../rpg/character'
import { startWorkout } from '../db/repo'
import { LogCardio } from './LogCardio'
import { RewardsModal } from './Rewards'
import { Bar, Screen } from './common'
import { cloudEnabled } from '../cloud/api'

const KIND_ICON: Record<string, string> = { run: '🏃', ruck: '🎒', mobility: '🧘' }

export function Dashboard({ profile }: { profile: Profile }) {
  const navigate = useNavigate()
  const character = useCharacter(profile.id)
  const sessions = useSessions(profile.id) ?? []
  const active = useActive(profile.id)
  const setPending = useSession((s) => s.setPendingGuided)
  const cloudCode = useSession((s) => s.cloudCode)
  const cloudNudgeDismissed = useSession((s) => s.cloudNudgeDismissed)
  const dismissCloudNudge = useSession((s) => s.dismissCloudNudge)
  const [busy, setBusy] = useState(true)
  const [location, setLocation] = useState<LocationId>(profile.location)
  const [starting, setStarting] = useState(false)
  const [loggingCardio, setLoggingCardio] = useState(false)
  const [cardioRewards, setCardioRewards] = useState<SessionRewards | null>(null)

  const nextDay = dayForIndex(profile, profile.dayIndex)
  const targets = weeklyVolumeTargets(profile)
  const last7 = recentSessions(sessions, 7)
  const actual = volumeFromSessions(last7)
  const gymLast7 = last7.filter((s) => !s.type || s.type === 'gym')

  // Off-gym sessions planned for today (runs, loaded walks, mobility).
  const todayExtras: PlannedSession[] = planWeek(profile, Date.now(), sessions).days[0].sessions.filter(
    (s) => s.kind === 'run' || s.kind === 'ruck' || s.kind === 'mobility',
  )
  function openExtra(s: PlannedSession) { setPending(s); navigate('/session') }

  const behind = behindHeadlines(profile, sessions)

  const totalTarget = Object.values(targets).reduce((a, b) => a + b, 0)
  const totalActual = Object.values(actual).reduce((a, b) => a + b, 0)

  async function begin() {
    setStarting(true)
    await startWorkout(profile, { busy, location })
    navigate('/workout')
  }

  return (
    <Screen eyebrow={`Party Quest`} title={`Welcome, ${profile.characterName}`}>
      {/* Hero card */}
      <div className="card-parchment">
        <div className="row" style={{ justifyContent: 'space-between' }}>
          <div>
            <div style={{ fontFamily: 'var(--font-display)', fontWeight: 900, fontSize: 22 }}>{profile.characterName}</div>
            <div className="muted" style={{ fontSize: 13 }}>{profile.experience} · {profile.location === 'gym' ? 'Apartment Gym' : 'Home Studio'}</div>
          </div>
          <div style={{ textAlign: 'right' }}>
            <div style={{ fontFamily: 'var(--font-display)', fontWeight: 900, fontSize: 30, color: '#7a5a1e' }}>
              Lv {character ? characterLevel(character) : 0}
            </div>
            <div className="muted" style={{ fontSize: 12 }}>🔥 {currentStreak(character)} streak</div>
          </div>
        </div>
        <div className="grid-2" style={{ marginTop: 12, gap: 8 }}>
          {ALL_ATTRIBUTES.map((a) => (
            <div key={a} style={{ fontSize: 12 }}>
              <div className="row" style={{ justifyContent: 'space-between' }}>
                <span style={{ color: '#4b3c1e', fontWeight: 700 }}>{ATTRIBUTE_LABEL[a]}</span>
                <span className="muted">Lv {character ? levelFromXp(character.xp[a]) : 0}</span>
              </div>
            </div>
          ))}
        </div>
      </div>

      {/* One-time nudge: back up with a secret code (replaces the old email login). */}
      {cloudEnabled && !cloudCode && !cloudNudgeDismissed && (
        <div className="card" style={{ marginTop: 14, borderColor: 'var(--sky)' }}>
          <div className="eyebrow" style={{ color: 'var(--sky)' }}>☁️ Back up your progress</div>
          <div style={{ fontSize: 13, margin: '4px 0 10px' }}>
            No more logins — set up your secret code (takes 10 seconds) to back up and see your partner in the Party.
          </div>
          <div className="row" style={{ gap: 8 }}>
            <button className="btn btn-primary btn-sm" style={{ flex: 1 }} onClick={() => navigate('/settings')}>Set up my code</button>
            <button className="btn btn-ghost btn-sm" onClick={dismissCloudNudge}>Not now</button>
          </div>
        </div>
      )}

      {/* Behind-pace / adaptation nudges (only when there's something to catch up on) */}
      {behind.length > 0 && (
        <div className="card" style={{ marginTop: 14, borderColor: 'var(--gold)' }}>
          <div className="eyebrow">Catch up</div>
          <div className="center-col" style={{ gap: 6, marginTop: 6 }}>
            {behind.map((b, k) => (
              <div key={k} className="row" style={{ gap: 8, alignItems: 'center', fontSize: 13 }}>
                <span style={{ fontSize: 16 }}>{b.icon}</span>
                <span>{b.label}</span>
              </div>
            ))}
          </div>
          <button className="btn btn-ghost btn-sm" style={{ marginTop: 10 }} onClick={() => navigate('/coach')}>
            Why did the plan change? →
          </button>
        </div>
      )}

      {/* Today's quest */}
      <div className="card" style={{ marginTop: 14 }}>
        <div className="eyebrow">Today’s Quest</div>
        <h2 style={{ margin: '2px 0 8px', fontSize: 20 }}>{nextDay.label}</h2>
        <div className="muted" style={{ fontSize: 13, marginBottom: 12 }}>
          A {profile.sessionMinutes}-minute session tailored to your {location === 'gym' ? 'apartment gym' : 'home studio'},
          with weights based on your history.
        </div>

        {active ? (
          <>
            <button className="btn btn-ember btn-block" onClick={() => navigate('/workout')}>
              ▶ Resume workout in progress
            </button>
          </>
        ) : (
          <>
            <div className="center-col" style={{ gap: 6, marginBottom: 12, alignItems: 'stretch' }}>
              <span style={{ fontSize: 14, fontWeight: 600 }}>Training at the gym or at home today?</span>
              <div className="chips">
                <button className="chip" aria-pressed={location === 'gym'} onClick={() => setLocation('gym')}>🏋️ Gym</button>
                <button className="chip" aria-pressed={location === 'studio'} onClick={() => setLocation('studio')}>🏠 Home</button>
              </div>
            </div>
            {location === 'gym' && (
              <div className="center-col" style={{ gap: 6, marginBottom: 12, alignItems: 'stretch' }}>
                <span style={{ fontSize: 14, fontWeight: 600 }}>Gym is busy right now?</span>
                <div className="chips">
                  <button className="chip" aria-pressed={busy} onClick={() => setBusy(true)}>Busy</button>
                  <button className="chip" aria-pressed={!busy} onClick={() => setBusy(false)}>Quiet</button>
                </div>
                <span className="muted" style={{ fontSize: 12 }}>
                  {busy
                    ? 'Supersets stay on one machine, so you finish and free it up faster.'
                    : 'Supersets can pair across two machines for efficiency.'}
                </span>
              </div>
            )}
            <button className="btn btn-primary btn-block" disabled={starting} onClick={begin}>
              {starting ? 'Rolling…' : '⚔️ Start quest'}
            </button>
          </>
        )}
        <button className="btn btn-ghost btn-sm btn-block" style={{ marginTop: 10 }} onClick={() => setLoggingCardio(true)}>
          🔥 Log cardio you already did
        </button>
      </div>

      {loggingCardio && (
        <LogCardio profile={profile} onClose={() => setLoggingCardio(false)}
          onDone={(r) => { setLoggingCardio(false); setCardioRewards(r) }} />
      )}
      {cardioRewards && <RewardsModal rewards={cardioRewards} onClose={() => setCardioRewards(null)} />}

      {/* Off-gym plan for today */}
      {todayExtras.length > 0 && (
        <div className="card" style={{ marginTop: 14 }}>
          <div className="row" style={{ justifyContent: 'space-between' }}>
            <div className="eyebrow">Also on today’s plan</div>
            <button className="btn btn-sm btn-ghost" onClick={() => navigate('/plan')}>Full week ›</button>
          </div>
          <div className="center-col" style={{ gap: 8, marginTop: 8 }}>
            {todayExtras.map((s, k) => (
              <button key={k} className="row" onClick={() => openExtra(s)}
                style={{
                  justifyContent: 'space-between', alignItems: 'center', width: '100%',
                  background: '#0000002e', border: 'none', borderRadius: 10, padding: '10px 12px',
                  cursor: 'pointer', textAlign: 'left', color: 'inherit',
                }}>
                <span className="row" style={{ gap: 10, alignItems: 'center' }}>
                  <span style={{ fontSize: 20 }}>{KIND_ICON[s.kind]}</span>
                  <span>
                    <span style={{ display: 'block', fontWeight: 600, fontSize: 14 }}>{s.title}</span>
                    <span className="muted" style={{ fontSize: 12 }}>{s.detail}</span>
                  </span>
                </span>
                <span className="muted" style={{ fontSize: 12, whiteSpace: 'nowrap' }}>{s.estMinutes} min ›</span>
              </button>
            ))}
          </div>
        </div>
      )}

      {/* Weekly progress */}
      <div className="card" style={{ marginTop: 14 }}>
        <div className="row" style={{ justifyContent: 'space-between' }}>
          <div className="eyebrow">This Week</div>
          <span className="muted" style={{ fontSize: 12 }}>{gymLast7.length}/{profile.frequency} sessions</span>
        </div>
        <div className="row" style={{ justifyContent: 'space-between', margin: '8px 0 4px' }}>
          <span style={{ fontSize: 14 }}>Total working sets</span>
          <span className="muted" style={{ fontSize: 13 }}>{Math.round(totalActual)} / {totalTarget}</span>
        </div>
        <Bar value={totalActual} max={totalTarget} variant="vol" />
        <button className="btn btn-ghost btn-sm" style={{ marginTop: 12 }} onClick={() => navigate('/coach')}>
          🧙 Ask the Coach (AI review)
        </button>
      </div>
    </Screen>
  )
}

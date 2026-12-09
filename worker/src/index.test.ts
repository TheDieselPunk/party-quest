// @vitest-environment node
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import worker from './index'

// D1 is SQLite, so a thin stand-in over node:sqlite runs the Worker's real SQL.
function fakeD1() {
  const db = new DatabaseSync(':memory:')
  db.exec(readFileSync(new URL('../schema.sql', import.meta.url), 'utf8'))
  const stmt = (sql: string, args: unknown[] = []) => ({
    bind: (...a: unknown[]) => stmt(sql, a),
    run: async () => ({ meta: { changes: Number(db.prepare(sql).run(...(args as never[])).changes) } }),
    all: async () => ({ results: db.prepare(sql).all(...(args as never[])) }),
    first: async () => db.prepare(sql).get(...(args as never[])) ?? null,
  })
  return {
    prepare: (sql: string) => stmt(sql),
    batch: async (stmts: ReturnType<typeof stmt>[]) => {
      db.exec('BEGIN')
      try { for (const s of stmts) await s.run(); db.exec('COMMIT') } catch (e) { db.exec('ROLLBACK'); throw e }
    },
  }
}

const A = 'ember-griffin-lantern-1111'
const B = 'frost-raven-harbor-2222'

function api(env: object) {
  const call = async (method: string, path: string, code?: string, body?: unknown) => {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' }
    if (code) headers['X-Party-Code'] = code
    const res = await worker.fetch(
      new Request(`https://api.test${path}`, { method, headers, body: body ? JSON.stringify(body) : undefined }),
      env as never,
    )
    return { status: res.status, body: await res.json() as any } // eslint-disable-line @typescript-eslint/no-explicit-any
  }
  const push = (code: string, body: object) => call('POST', '/push', code, body)
  const session = async (code: string) => (await call('GET', '/pull', code)).body.sessions.find((s: { id: string }) => s.id === 's1')
  return { call, push, session }
}

describe('worker: records belong to the code that created them', () => {
  it('another code cannot overwrite or delete them', async () => {
    const env = { DB: fakeD1(), INVITE_CODE: 'INVITE' }
    const { call, push, session } = api(env)
    expect((await call('POST', '/register', undefined, { code: A, invite: 'INVITE', name: 'A' })).status).toBe(200)
    expect((await call('POST', '/register', undefined, { code: B, invite: 'INVITE', name: 'B' })).status).toBe(200)

    await push(A, { upserts: [{ kind: 'sessions', id: 's1', data: { v: 'a' }, updatedAt: 1 }] })
    await push(B, { upserts: [{ kind: 'sessions', id: 's1', data: { v: 'b' }, updatedAt: 999 }] })
    await push(B, { deletes: [{ kind: 'sessions', id: 's1' }] })

    expect((await session(A))?.data).toEqual({ v: 'a' })
    expect(await session(B)).toBeUndefined()

    // The owner can still update it (newer wins).
    await push(A, { upserts: [{ kind: 'sessions', id: 's1', data: { v: 'a2' }, updatedAt: 2 }] })
    expect((await session(A))?.data).toEqual({ v: 'a2' })
  })

  it('the Party view exposes nothing derived from a code', async () => {
    const env = { DB: fakeD1(), INVITE_CODE: 'INVITE' }
    const { call } = api(env)
    await call('POST', '/register', undefined, { code: A, invite: 'INVITE', name: 'A' })
    await call('POST', '/register', undefined, { code: B, invite: 'INVITE', name: 'B' })
    const guild = (await call('GET', '/guild', A)).body as { memberId: string }[]
    expect(guild.map((m) => m.memberId)).toEqual(['0', '1'])
  })

  it('a delete leaves a marker other phones receive, and hides the character from the Party', async () => {
    const env = { DB: fakeD1(), INVITE_CODE: 'INVITE' }
    const { call, push, session } = api(env)
    await call('POST', '/register', undefined, { code: A, invite: 'INVITE', name: 'A' })
    await push(A, { upserts: [
      { kind: 'sessions', id: 's1', data: { v: 'a' }, updatedAt: 1 },
      { kind: 'characters', id: 'p1', data: { profileId: 'p1', xp: { grit: 50 } }, updatedAt: 1 },
    ] })
    await push(A, { deletes: [{ kind: 'sessions', id: 's1' }, { kind: 'characters', id: 'p1' }] })

    const pulled = (await call('GET', '/pull', A)).body
    expect(await session(A)).toBeUndefined()
    expect(pulled.deleted.map((d: { id: string }) => d.id).sort()).toEqual(['p1', 's1'])
    expect((await call('GET', '/guild', A)).body[0].character).toBeNull()

    // A newer upsert (e.g. edited on a phone that hadn't seen the delete) brings it back.
    await push(A, { upserts: [{ kind: 'sessions', id: 's1', data: { v: 'back' }, updatedAt: Date.now() + 1000 }] })
    expect((await session(A))?.data).toEqual({ v: 'back' })
  })

  it('rejects unknown codes and a wrong invite', async () => {
    const { call } = api({ DB: fakeD1(), INVITE_CODE: 'INVITE' })
    expect((await call('GET', '/pull', A)).status).toBe(401)
    expect((await call('POST', '/register', undefined, { code: A, invite: 'nope', name: 'A' })).status).toBe(403)
  })
})

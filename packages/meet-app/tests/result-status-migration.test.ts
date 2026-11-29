import { describe, it, expect } from 'vitest'
import Database from 'better-sqlite3'
import { runSchemaInit } from '../src/main/schema'

// Minimal SqliteBackend-shaped wrapper
function backendOf(db: Database.Database): any {
  return { type: 'sqlite', exec: (q: string) => db.exec(q), prepare: (q: string) => db.prepare(q) }
}

describe('result status migration', () => {
  it('converts old private codes once, then leaves new codes alone', () => {
    const db = new Database(':memory:')
    const be = backendOf(db)
    runSchemaInit(be)                       // fresh: stamps user_version=1
    db.pragma('user_version = 0')           // simulate a database created before the remap
    db.exec(`INSERT INTO swimresult (swimresultid, resultstatus) VALUES (1,1),(2,2),(3,3),(4,4),(5,NULL)`)
    runSchemaInit(be)
    const st = (db.prepare(`SELECT resultstatus FROM swimresult ORDER BY swimresultid`).all() as any[]).map(r => r.resultstatus)
    expect(st).toEqual([3, 5, 2, 4, null])  // DNS→3, DNF→5, DSQ→2, EXH kept
    runSchemaInit(be)                       // second run: no double conversion
    expect((db.prepare(`SELECT resultstatus FROM swimresult ORDER BY swimresultid`).all() as any[]).map(r => r.resultstatus)).toEqual([3, 5, 2, 4, null])
  })
})

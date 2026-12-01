import { beforeEach, describe, expect, it } from 'vitest'
import {
  buildPatternFile,
  deletePattern,
  deleteShortRowSession,
  importPatternFile,
  listPatterns,
  listSessions,
  listShortRowSessions,
  parsePatternFile,
  savePattern,
  saveSession,
  saveShortRowSession,
} from '../domain/persistence'
import { buildNestedLace, buildSixStitchCheck, buildShortRowPattern } from '../domain/examples'
import { confirmOperation, startSession } from '../domain/session'
import { startShortRowSession, performShortRowAction } from '../domain/shortrowSession'
import { buildPlan } from '../domain/shortrow'
import { fingerprintPattern } from '../domain/pattern'

beforeEach(async () => {
  for (const p of await listPatterns()) await deletePattern(p.id)
  for (const s of await listShortRowSessions()) await deleteShortRowSession(s.id)
})

describe('IndexedDB persistence', () => {
  it('保存后可重新读出花样', async () => {
    const pattern = buildSixStitchCheck()
    await savePattern(pattern)
    const all = await listPatterns()
    const found = all.find((p) => p.id === pattern.id)
    expect(found).toBeTruthy()
    expect(found?.rows).toHaveLength(2)
    expect(found?.castOn).toBe(6)
  })

  it('保存后恢复当前行、旧针已耗数、新针已生数和重复位置', async () => {
    const pattern = buildNestedLace()
    await savePattern(pattern)
    let session = startSession(pattern)
    session = confirmOperation(session)
    session = confirmOperation(session)
    session = confirmOperation(session)
    await saveSession(session)
    const sessions = await listSessions()
    const restored = sessions.find((s) => s.id === session.id)
    expect(restored).toBeTruthy()
    expect(restored?.rowIndex).toBe(0)
    expect(restored?.opsConfirmed).toBe(3)
    expect(restored?.progress.oldConsumed).toBe(session.progress.oldConsumed)
    expect(restored?.progress.newProduced).toBe(session.progress.newProduced)
    expect(restored?.progress.repeatCursor).toEqual(session.progress.repeatCursor)
    expect(restored?.frozenHash).toBe(fingerprintPattern(pattern))
  })
})

describe('pattern file roundtrip', () => {
  it('导出再导入保留内容并分配新 id', () => {
    const pattern = buildSixStitchCheck()
    const file = buildPatternFile([pattern], [])
    const text = JSON.stringify(file)
    const parsed = parsePatternFile(text)
    expect(parsed.errors).toHaveLength(0)
    expect(parsed.value).not.toBeNull()
    const imported = importPatternFile(parsed.value!)
    expect(imported.patterns).toHaveLength(1)
    expect(imported.patterns[0].name).toBe(pattern.name)
    expect(imported.patterns[0].id).not.toBe(pattern.id)
    expect(imported.remapped[0].patternId).toBe(pattern.id)
  })

  it('可离线重新打开：导出包含冻结跟织记录', () => {
    const pattern = buildNestedLace()
    const session = confirmOperation(startSession(pattern))
    const file = buildPatternFile([pattern], [session])
    const parsed = parsePatternFile(JSON.stringify(file))
    expect(parsed.errors).toHaveLength(0)
    const imported = importPatternFile(parsed.value!)
    expect(imported.sessions).toHaveLength(1)
    const s = imported.sessions[0]
    expect(s.frozenPattern.rows).toHaveLength(2)
    expect(s.opsConfirmed).toBe(1)
    // session's pattern id remaps to the new pattern id
    expect(s.patternId).toBe(imported.patterns[0].id)
  })

  it('拒绝非法文件并给出可定位错误', () => {
    expect(parsePatternFile('not json').errors[0]).toMatch(/JSON/)
    const badNode = JSON.stringify({
      format: 'lace-pattern-file',
      version: 1,
      patterns: [
        {
          name: 'bad',
          castOn: 4,
          rows: [{ nodes: [{ type: 'stitch', kind: 'X' }] }],
        },
      ],
    })
    const parsed = parsePatternFile(badNode)
    if (parsed.value) {
      // A bad node is dropped and replaced, but an invalid kind should surface in errors.
      expect(parsed.errors.some((e) => e.includes('未知针法'))).toBe(true)
    } else {
      expect(parsed.errors.length).toBeGreaterThan(0)
    }
  })

  it('拒绝无限/超大重复的文件', () => {
    const huge = JSON.stringify({
      format: 'lace-pattern-file',
      version: 1,
      patterns: [
        {
          name: 'huge',
          castOn: 4,
          rows: [
            {
              nodes: [
                {
                  type: 'repeat',
                  count: 1e9,
                  children: [{ type: 'stitch', kind: 'K' }],
                },
              ],
            },
          ],
        },
      ],
    })
    const parsed = parsePatternFile(huge)
    expect(parsed.errors.length).toBeGreaterThan(0)
  })
})

describe('局部行跟织持久化', () => {
  it('保存后可重新读出折返停点，针床由步骤序号重放恢复', async () => {
    const pattern = buildShortRowPattern()
    await savePattern(pattern)
    const segment = pattern.shortRows[0]
    let session = startShortRowSession(segment, pattern.id, pattern.revision)
    const plan = buildPlan(segment)
    // 走到第一次转向之后（7 步）
    for (let i = 0; i < 7; i += 1) {
      const step = plan.steps[i]
      session = performShortRowAction(session, {
        type: step.kind === 'turn' || step.kind === 'edge' ? 'turn' : (step.kind as 'K' | 'P' | 'lift'),
      })
    }
    await saveShortRowSession(session)
    const all = await listShortRowSessions()
    const restored = all.find((s) => s.id === session.id)
    expect(restored).toBeTruthy()
    expect(restored?.stepIndex).toBe(7)
    expect(restored?.frozenSegment.pivots).toHaveLength(2)
  })

  it('局部行段与跟织记录随文件导出导入往返', () => {
    const pattern = buildShortRowPattern()
    const session = startShortRowSession(pattern.shortRows[0], pattern.id, pattern.revision)
    const file = buildPatternFile([pattern], [], [session])
    const parsed = parsePatternFile(JSON.stringify(file))
    expect(parsed.errors).toHaveLength(0)
    const imported = importPatternFile(parsed.value!)
    expect(imported.patterns[0].shortRows).toHaveLength(1)
    expect(imported.shortRowSessions).toHaveLength(1)
    const s = imported.shortRowSessions[0]
    expect(s.patternId).toBe(imported.patterns[0].id)
    expect(s.frozenSegment.pivots[0]).toMatchObject({ wrapNeedle: 7 })
  })

  it('导入时拒绝越界的局部行转向', () => {
    const bad = JSON.stringify({
      format: 'lace-pattern-file',
      version: 1,
      patterns: [
        {
          name: 'bad-sr',
          castOn: 4,
          rows: [{ nodes: [{ type: 'stitch', kind: 'K' }] }],
          shortRows: [
            {
              id: 'seg_bad',
              name: 'bad',
              needleCount: 4,
              startDirection: 1,
              endBoundary: 4,
              startStitch: 'K',
              pivots: [{ id: 'p1', type: 'wrap', wrapNeedle: 9, nextStitch: 'P' }],
            },
          ],
        },
      ],
    })
    const parsed = parsePatternFile(bad)
    expect(parsed.errors.length).toBeGreaterThan(0)
    expect(parsed.errors.some((e) => e.includes('包针位置'))).toBe(true)
  })
})

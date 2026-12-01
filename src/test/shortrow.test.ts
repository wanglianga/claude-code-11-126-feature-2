import { describe, expect, it } from 'vitest'
import {
  applyAction,
  buildBalancedSpecSegment,
  buildPlan,
  buildSpecSegment,
  directionLabel,
  initialRuntime,
  runtimeAt,
  ShortRowError,
  simulateSegment,
  undoStep,
  type ShortRowAction,
  type ShortRowSegment,
} from '../domain/shortrow'
import {
  archiveShortRowSession,
  finishShortRowSession,
  isShortRowSessionStale,
  performShortRowAction,
  reopenShortRowSession,
  shortRowSessionView,
  startShortRowSession,
  undoShortRowStep,
  ShortRowSessionError,
} from '../domain/shortrowSession'
import {
  addEdgePivot,
  addWrapPivot,
  createSegment,
  movePivot,
  removePivot,
  setPivotWrapNeedle,
  setSegmentNeedleCount,
  updateShortRowSegment,
} from '../domain/shortrowEdit'
import type { Pattern, ShortRowKnitSession } from '../domain/types'

function actionFor(kind: string): ShortRowAction {
  if (kind === 'turn' || kind === 'edge') return { type: 'turn' }
  return { type: kind as 'K' | 'P' | 'lift' }
}

/** Drive a segment to the end with manual actions; returns the final runtime. */
function runManually(segment: ShortRowSegment) {
  const plan = buildPlan(segment)
  let rt = initialRuntime(segment)
  for (const step of plan.steps) {
    rt = applyAction(segment, rt, actionFor(step.kind))
  }
  return rt
}

describe('局部行计划重建（转向段表示 → 可跟织步骤）', () => {
  it('N=8 规范场景：步骤序列、两段折返高度与结束状态完全符合题述', () => {
    const segment = buildSpecSegment()
    const plan = buildPlan(segment)
    expect(plan.followable).toBe(true)
    // 唯一的错误是结束时 #2 仍包着，而不是按整行针数报错
    expect(plan.issues.map((i) => i.code)).toEqual(['wrap-remaining'])
    expect(plan.valid).toBe(false)

    expect(plan.steps.map((s) => `${s.kind}#${s.needle}`)).toEqual([
      'K#1', 'K#2', 'K#3', 'K#4', 'K#5', 'K#6',
      'turn#7',
      'P#6', 'P#5', 'P#4', 'P#3',
      'turn#2',
      'K#3', 'K#4', 'K#5', 'K#6',
      'lift#7',
      'K#8',
    ])

    // 两段折返高度：1→6、6→3、3→8，未织的两端在过程中可见
    expect(plan.passes.map((p) => [p.from, p.to, p.stitch])).toEqual([
      [1, 6, 'K'],
      [6, 3, 'P'],
      [3, 8, 'K'],
    ])

    const sim = simulateSegment(segment)
    expect(sim.final.wrapped).toEqual([2])
    expect(sim.final.lastWorked).toBe(8)
    expect(sim.canFinish).toBe(false)
    expect(sim.blockers.join(' ')).toMatch(/#2/)
  })

  it('活针总数固定：任意停点消耗=产出，针床针数不变', () => {
    const segment = buildSpecSegment()
    const plan = buildPlan(segment)
    for (let i = 0; i <= plan.steps.length; i += 1) {
      const rt = runtimeAt(segment, i)
      expect(rt.needles).toHaveLength(segment.needleCount)
      expect(rt.consumed).toBe(rt.produced)
    }
    const final = runtimeAt(segment, plan.steps.length)
    expect(final.consumed).toBe(16)
    expect(final.produced).toBe(16)
  })

  it('活动针床重放与逐针手动跟织在每个停点一致（两种表示等价）', () => {
    const segment = buildSpecSegment()
    const plan = buildPlan(segment)
    let rt = initialRuntime(segment)
    for (const step of plan.steps) {
      rt = applyAction(segment, rt, actionFor(step.kind))
      const replayed = runtimeAt(segment, step.index + 1)
      expect(replayed.cursor).toEqual(rt.cursor)
      expect(replayed.direction).toEqual(rt.direction)
      expect(replayed.wrapped).toEqual(rt.wrapped)
      expect(replayed.untouched).toEqual(rt.untouched)
      expect(replayed.lastWorked).toEqual(rt.lastWorked)
      expect(replayed.needles.map((n) => [n.worked, n.wrapped])).toEqual(
        rt.needles.map((n) => [n.worked, n.wrapped]),
      )
    }
  })

  it('转向后游标指向刚织过的针并反转方向', () => {
    const segment = buildSpecSegment()
    const afterFirstTurn = runtimeAt(segment, 7)
    expect(afterFirstTurn.cursor).toBe(6)
    expect(afterFirstTurn.direction).toBe(-1)
    expect(afterFirstTurn.wrapped).toEqual([7])
    const afterSecondTurn = runtimeAt(segment, 12)
    expect(afterSecondTurn.cursor).toBe(3)
    expect(afterSecondTurn.direction).toBe(1)
    expect(afterSecondTurn.wrapped).toEqual([2, 7])
  })

  it('未织区域在折返过程中可见，最终全部被访问或包过', () => {
    const segment = buildSpecSegment()
    expect(runtimeAt(segment, 0).untouched).toEqual([1, 2, 3, 4, 5, 6, 7, 8])
    // 第一次转向后：#7 已包、#1–#6 已织，只有 #8 未触
    expect(runtimeAt(segment, 7).untouched).toEqual([8])
    expect(runtimeAt(segment, 12).untouched).toEqual([8])
    expect(runtimeAt(segment, buildPlan(segment).steps.length).untouched).toEqual([])
  })
})

describe('局部行针床不变量与拒绝规则', () => {
  it('普通 K/P 遇包针拒绝，必须拾包针；拾包后清除标记且各耗产 1', () => {
    const segment = buildSpecSegment()
    const plan = buildPlan(segment)
    const liftIndex = plan.steps.findIndex((s) => s.kind === 'lift')
    const atWrap = runtimeAt(segment, liftIndex)
    expect(atWrap.cursor).toBe(7)
    expect(atWrap.needles[6].wrapped).toBe(true)
    expect(() => applyAction(segment, atWrap, { type: 'K' })).toThrow(ShortRowError)
    expect(() => applyAction(segment, atWrap, { type: 'P' })).toThrow(/遇包针拒绝/)
    const before = { consumed: atWrap.consumed, produced: atWrap.produced }
    const after = applyAction(segment, atWrap, { type: 'lift' })
    expect(after.needles[6].wrapped).toBe(false)
    expect(after.wrapped).not.toContain(7)
    expect(after.consumed - before.consumed).toBe(1)
    expect(after.produced - before.produced).toBe(1)
  })

  it('不能凭空转向：普通针位点 turn 被拒绝', () => {
    const segment = buildSpecSegment()
    const rt = initialRuntime(segment)
    expect(() => applyAction(segment, rt, { type: 'turn' })).toThrow(/不能凭空转向/)
  })

  it('针法不符被拒绝（该织 K 时织 P）', () => {
    const segment = buildSpecSegment()
    expect(() => applyAction(segment, initialRuntime(segment), { type: 'P' })).toThrow(/计划是 K/)
  })

  it('无包可拾被拒绝', () => {
    const segment = buildSpecSegment()
    expect(() => applyAction(segment, initialRuntime(segment), { type: 'lift' })).toThrow(/没有包针/)
  })

  it('重复包同一针被拒绝', () => {
    const dup: ShortRowSegment = {
      ...buildSpecSegment('dup'),
      pivots: [
        { id: 'a', type: 'wrap', wrapNeedle: 4, nextStitch: 'P' },
        { id: 'b', type: 'wrap', wrapNeedle: 4, nextStitch: 'K' },
      ],
    }
    const plan = buildPlan(dup)
    expect(plan.followable).toBe(false)
    expect(plan.issues.some((i) => i.code === 'wrap-exists' || i.code === 'turn-unreachable')).toBe(true)
  })

  it('包不存在的针被拒绝（越界与身后转向）', () => {
    const outOfRange: ShortRowSegment = {
      ...buildSpecSegment('oor'),
      needleCount: 6,
      endBoundary: 6,
      pivots: [{ id: 'a', type: 'wrap', wrapNeedle: 7, nextStitch: 'P' }],
    }
    expect(buildPlan(outOfRange).issues.map((i) => i.code)).toContain('turn-out-of-range')

    const behind: ShortRowSegment = {
      ...buildSpecSegment('behind'),
      pivots: [
        { id: 'a', type: 'wrap', wrapNeedle: 6, nextStitch: 'P' },
        { id: 'b', type: 'wrap', wrapNeedle: 5, nextStitch: 'K' },
      ],
    }
    expect(buildPlan(behind).issues.map((i) => i.code)).toContain('turn-unreachable')
  })

  it('连续转向（相邻折返点）可正常重建，每个包针独立记录', () => {
    const segment: ShortRowSegment = {
      id: 'cont',
      name: '连续转向',
      needleCount: 8,
      startDirection: 1,
      endBoundary: 8,
      startStitch: 'K',
      pivots: [
        { id: 'a', type: 'wrap', wrapNeedle: 6, nextStitch: 'P' },
        { id: 'b', type: 'wrap', wrapNeedle: 4, nextStitch: 'K' },
      ],
    }
    const plan = buildPlan(segment)
    expect(plan.followable).toBe(true)
    const turns = plan.steps.filter((s) => s.kind === 'turn')
    expect(turns.map((t) => t.needle)).toEqual([6, 4])
    const afterBoth = runtimeAt(segment, plan.steps.findIndex((s) => s.kind === 'turn' && s.needle === 4) + 1)
    expect(afterBoth.wrapped).toEqual([4, 6])
    expect(afterBoth.direction).toBe(1)
  })

  it('撤回逐针恢复针床，包括撤销包针与拾包标记', () => {
    const segment = buildSpecSegment()
    const plan = buildPlan(segment)
    const atTurn = runtimeAt(segment, 7)
    const undone = undoStep(segment, atTurn)
    expect(undone.stepIndex).toBe(6)
    expect(undone.wrapped).toEqual([])
    expect(undone.direction).toBe(1)
    const liftIndex = plan.steps.findIndex((s) => s.kind === 'lift')
    const afterLift = runtimeAt(segment, liftIndex + 1)
    expect(undoStep(segment, afterLift).wrapped).toContain(7)
    expect(() => undoStep(segment, initialRuntime(segment))).toThrow(/本段起点/)
  })
})

describe('行端反向与可结束段', () => {
  it('针床两端正常反向不包针，回程拾完所有包针并回到指定边界后可结束', () => {
    const segment = buildBalancedSpecSegment()
    const plan = buildPlan(segment)
    expect(plan.valid).toBe(true)
    expect(plan.issues).toHaveLength(0)
    const edge = plan.steps.find((s) => s.kind === 'edge')
    expect(edge?.needle).toBe(8)
    const sim = simulateSegment(segment)
    expect(sim.canFinish).toBe(true)
    expect(sim.final.wrapped).toEqual([])
    expect(sim.final.lastWorked).toBe(1)
    // 行端反向不产生消耗/产出，转向也不产生
    const edgeIndex = plan.steps.findIndex((s) => s.kind === 'edge')
    const before = runtimeAt(segment, edgeIndex)
    const after = runtimeAt(segment, edgeIndex + 1)
    expect(after.consumed).toBe(before.consumed)
    expect(after.produced).toBe(before.produced)
    expect(after.direction).toBe(-1)
    expect(after.cursor).toBe(8)
  })

  it('漏拾包针时结束闸门拒绝结束，并给出未拾针号', () => {
    const segment = buildSpecSegment()
    const rt = runManually(segment)
    const sim = simulateSegment(segment)
    expect(sim.blockers.some((b) => b.includes('#2'))).toBe(true)
    expect(rt.wrapped).toEqual([2])
  })

  it('方向标签可读', () => {
    expect(directionLabel(1)).toContain('正向')
    expect(directionLabel(-1)).toContain('反向')
  })
})

describe('局部行跟织会话', () => {
  function patternWith(segment: ShortRowSegment): Pattern {
    return {
      id: 'pat_sr',
      name: 'sr',
      revision: 3,
      castOn: 8,
      rows: [],
      shortRows: [segment],
      createdAt: '',
      updatedAt: '',
    }
  }

  it('开始跟织冻结段快照，逐针动作与撤回写入事件日志', () => {
    const segment = buildBalancedSpecSegment()
    let session = startShortRowSession(segment, 'pat_sr', 3)
    expect(session.frozenSegment).toEqual(segment)
    expect(session.stepIndex).toBe(0)
    expect(session.events[0].type).toBe('start')
    session = performShortRowAction(session, { type: 'K' })
    expect(session.stepIndex).toBe(1)
    expect(session.events.at(-1)?.type).toBe('K')
    session = performShortRowAction(session, { type: 'K' })
    const undone = undoShortRowStep(session)
    expect(undone.stepIndex).toBe(1)
    expect(undone.events.at(-1)?.type).toBe('undo')
  })

  it('规范段可全程跟织，但因 #2 未拾只能算未完成；补齐后方可结束', () => {
    const segment = buildSpecSegment()
    let session = startShortRowSession(segment, 'pat_sr', 1)
    const plan = buildPlan(segment)
    for (const step of plan.steps) {
      session = performShortRowAction(session, actionFor(step.kind))
    }
    const view = shortRowSessionView(session)
    expect(view.stepIndex).toBe(plan.steps.length)
    expect(view.runtime.wrapped).toEqual([2])
    expect(view.canFinish).toBe(false)
    expect(() => finishShortRowSession(session)).toThrow(ShortRowSessionError)

    const balanced = buildBalancedSpecSegment(segment.id)
    let ok = startShortRowSession(balanced, 'pat_sr', 2)
    for (const step of buildPlan(balanced).steps) {
      ok = performShortRowAction(ok, actionFor(step.kind))
    }
    ok = finishShortRowSession(ok)
    expect(ok.status).toBe('finished')
    expect(ok.events.at(-1)?.type).toBe('finish')
    ok = reopenShortRowSession(ok)
    expect(ok.status).toBe('active')
    const archived = archiveShortRowSession(ok)
    expect(archived.status).toBe('archived')
    expect(() => performShortRowAction(archived, { type: 'K' })).toThrow(ShortRowSessionError)
  })

  it('在折返点保存后可从同一停点恢复，针床、方向、包针完全一致', () => {
    const segment = buildSpecSegment()
    let session = startShortRowSession(segment, 'pat_sr', 1)
    const plan = buildPlan(segment)
    for (let i = 0; i < 12; i += 1) {
      session = performShortRowAction(session, actionFor(plan.steps[i].kind))
    }
    // 模拟 IndexedDB 往返：JSON 序列化后活动针床由 stepIndex 重放
    const restored: ShortRowKnitSession = JSON.parse(JSON.stringify(session))
    const view1 = shortRowSessionView(session)
    const view2 = shortRowSessionView(restored)
    expect(view2.runtime.cursor).toEqual(view1.runtime.cursor)
    expect(view2.runtime.direction).toEqual(view1.runtime.direction)
    expect(view2.runtime.wrapped).toEqual([2, 7])
    expect(view2.stepIndex).toBe(12)
    // 恢复后继续跟织不受影响
    const continued = performShortRowAction(restored, { type: 'K' })
    expect(continued.stepIndex).toBe(13)
  })

  it('修改转向位置后重推后续路径，已开始的跟织保留旧段版本', () => {
    const segment = buildSpecSegment()
    const session = startShortRowSession(segment, 'pat_sr', 1)
    const oldNeedles = buildPlan(session.frozenSegment).steps.map((s) => s.needle)

    const pattern = patternWith(segment)
    const changed = updateShortRowSegment(pattern, segment.id, (s) => ({
      ...s,
      pivots: s.pivots.map((p, i) =>
        i === 0 && p.type === 'wrap' ? { ...p, wrapNeedle: 5 } : p,
      ),
    }))
    const draft = changed.shortRows[0]
    expect(isShortRowSessionStale(session, draft)).toBe(true)
    // 旧会话仍按旧路径跟织
    expect(buildPlan(session.frozenSegment).steps.map((s) => s.needle)).toEqual(oldNeedles)
    // 新计划的第一折返点变成 #5，后续路径整体重推
    const newPlan = buildPlan(draft)
    expect(newPlan.steps.find((s) => s.kind === 'turn')?.needle).toBe(5)
    // 重新开始的会话锁定新版本
    const restarted = startShortRowSession(draft, pattern.id, changed.revision)
    expect(restarted.frozenSegment.pivots[0]).toMatchObject({ wrapNeedle: 5 })
  })

  it('只改一处转向：下游区间与拾包点随之变化，未改的折返保持不变', () => {
    const segment = buildSpecSegment()
    const pattern = patternWith(segment)
    const changed = setPivotWrapNeedle(pattern, segment.id, segment.pivots[1].id, 3).shortRows[0]
    const plan = buildPlan(changed)
    const turns = plan.steps.filter((s) => s.kind === 'turn').map((t) => t.needle)
    expect(turns).toEqual([7, 3])
    // 第一折返 #7 与拾 #7 仍在
    expect(plan.steps.some((s) => s.kind === 'lift' && s.needle === 7)).toBe(true)
    // 第二段折返高度由 6→3 变为 6→4（包 #3 前织到 #4）
    const secondPass = plan.passes[1]
    expect([secondPass.from, secondPass.to]).toEqual([6, 4])
  })
})

describe('局部行段编辑辅助', () => {
  function basePattern(): Pattern {
    const segment = createSegment(8)
    return {
      id: 'p',
      name: 'p',
      revision: 1,
      castOn: 8,
      rows: [],
      shortRows: [segment],
      createdAt: '',
      updatedAt: '',
    }
  }

  it('增删转向、调整包针位置、排序与行端反向', () => {
    let pattern = basePattern()
    const segmentId = pattern.shortRows[0].id
    pattern = addWrapPivot(pattern, segmentId, 6)
    pattern = addWrapPivot(pattern, segmentId, 4)
    expect(pattern.shortRows[0].pivots.map((p) => (p.type === 'wrap' ? p.wrapNeedle : null))).toEqual([6, 4])
    const firstId = pattern.shortRows[0].pivots[0].id
    pattern = movePivot(pattern, segmentId, firstId, 1)
    expect(pattern.shortRows[0].pivots.map((p) => (p.type === 'wrap' ? p.wrapNeedle : null))).toEqual([4, 6])
    pattern = removePivot(pattern, segmentId, firstId)
    expect(pattern.shortRows[0].pivots).toHaveLength(1)
    pattern = addEdgePivot(pattern, segmentId)
    expect(pattern.shortRows[0].pivots[1].type).toBe('edge')
  })

  it('针数缩小时剔除越界转向并收敛结束边界', () => {
    let pattern = basePattern()
    const segmentId = pattern.shortRows[0].id
    pattern = addWrapPivot(pattern, segmentId, 7)
    pattern = {
      ...pattern,
      shortRows: pattern.shortRows.map((s) =>
        s.id === segmentId ? { ...s, endBoundary: 8 } : s,
      ),
    }
    const trimmed = setSegmentNeedleCount(pattern, segmentId, 5).shortRows[0]
    expect(trimmed.needleCount).toBe(5)
    expect(trimmed.endBoundary).toBe(5)
    expect(trimmed.pivots).toHaveLength(0)
  })
})

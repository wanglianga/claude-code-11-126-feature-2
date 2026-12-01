/**
 * Short-row following sessions: a frozen segment snapshot plus a step-index
 * stop point. The live needle bed is never stored wholesale — it is rebuilt by
 * replaying the frozen plan prefix, so resuming from any stop point is exact
 * and a saved session cannot drift away from the actual bed.
 */
import type { ShortRowKnitSession, ShortRowEvent, ShortRowEventType } from './types'
import {
  applyAction,
  buildPlan,
  finishBlockers,
  initialRuntime,
  runtimeAt,
  ShortRowError,
  stepInstruction,
  undoStep,
  type ShortRowAction,
  type ShortRowSegment,
} from './shortrow'
import { genId, nowIso } from './util'

export class ShortRowSessionError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ShortRowSessionError'
  }
}

export function cloneSegment(segment: ShortRowSegment): ShortRowSegment {
  return JSON.parse(JSON.stringify(segment)) as ShortRowSegment
}

function makeEvent(
  type: ShortRowEventType,
  stepIndex: number,
  needle: number | null,
  message: string,
): ShortRowEvent {
  return { id: genId('srevt'), at: nowIso(), type, stepIndex, needle, message }
}

export function startShortRowSession(
  segment: ShortRowSegment,
  patternId: string,
  frozenRevision: number,
): ShortRowKnitSession {
  const plan = buildPlan(segment)
  if (!plan.followable) {
    throw new ShortRowSessionError(
      '局部行段还有结构性错误，修正后才能开始跟织：' +
        (plan.issues.find((i) => i.severity === 'error')?.message ?? '无法跟织'),
    )
  }
  const frozen = cloneSegment(segment)
  const now = nowIso()
  const session: ShortRowKnitSession = {
    id: genId('sres'),
    segmentId: frozen.id,
    patternId,
    frozenSegment: frozen,
    frozenRevision,
    stepIndex: 0,
    status: 'active',
    events: [],
    startedAt: now,
    updatedAt: now,
  }
  session.events.push(
    makeEvent(
      'start',
      0,
      1,
      `开始局部行跟织「${frozen.name}」（${frozen.needleCount} 针，锁定版本 v${frozenRevision}），从针 #1 正向起织`,
    ),
  )
  return session
}

export interface ShortRowSessionView {
  runtime: ReturnType<typeof runtimeAt>
  plan: ReturnType<typeof buildPlan>
  nextStep: ReturnType<typeof buildPlan>['steps'][number] | null
  stepIndex: number
  totalSteps: number
  progressPct: number
  canFinish: boolean
  blockers: string[]
  finished: boolean
  active: boolean
}

export function shortRowSessionView(session: ShortRowKnitSession): ShortRowSessionView {
  const segment = session.frozenSegment
  const plan = buildPlan(segment)
  const runtime = runtimeAt(segment, session.stepIndex)
  const nextStep = plan.steps[session.stepIndex] ?? null
  const blockers = finishBlockers(segment, runtime, plan)
  const totalSteps = plan.steps.length
  return {
    runtime,
    plan,
    nextStep,
    stepIndex: session.stepIndex,
    totalSteps,
    progressPct: totalSteps === 0 ? 0 : Math.round((session.stepIndex / totalSteps) * 100),
    canFinish: session.status === 'active' && plan.valid && blockers.length === 0,
    blockers,
    finished: session.status === 'finished',
    active: session.status === 'active',
  }
}

function withEvent(session: ShortRowKnitSession, event: ShortRowEvent): ShortRowKnitSession {
  return {
    ...session,
    events: [...session.events, event],
    updatedAt: event.at,
  }
}

/** Apply one knitter action; rejects illegal moves with a followable reason. */
export function performShortRowAction(
  session: ShortRowKnitSession,
  action: ShortRowAction,
): ShortRowKnitSession {
  if (session.status !== 'active') {
    throw new ShortRowSessionError(
      session.status === 'finished' ? '本段已完成，如需纠正请先「重新打开」' : '归档的跟织只能查看',
    )
  }
  const segment = session.frozenSegment
  const runtime = runtimeAt(segment, session.stepIndex)
  const plan = buildPlan(segment)
  const currentStep = plan.steps[session.stepIndex]
  let next: ShortRowKnitSession
  try {
    const nextRuntime = applyAction(segment, runtime, action)
    next = { ...JSON.parse(JSON.stringify(session)) as ShortRowKnitSession, stepIndex: nextRuntime.stepIndex }
  } catch (e) {
    if (e instanceof ShortRowError) throw new ShortRowSessionError(e.message)
    throw e
  }
  const step = currentStep!
  const eventType: ShortRowEventType =
    step.kind === 'edge' ? 'edge' : (step.kind as ShortRowEventType)
  const message =
    step.kind === 'turn'
      ? `针 #${step.needle} 包针不织，反转方向；下一针是刚织过的针`
      : step.kind === 'edge'
        ? `到达针床端点 #${step.needle}，正常反向开新行（不包针）`
        : `${stepInstruction(step)}（动作 ${next.stepIndex}/${plan.steps.length}）`
  return withEvent(next, makeEvent(eventType, next.stepIndex, step.needle, message))
}

export function undoShortRowStep(session: ShortRowKnitSession): ShortRowKnitSession {
  if (session.status !== 'active') throw new ShortRowSessionError('当前跟织不可撤回')
  const segment = session.frozenSegment
  const runtime = runtimeAt(segment, session.stepIndex)
  const plan = buildPlan(segment)
  const undoneStep = plan.steps[session.stepIndex - 1]
  const nextRuntime = undoStep(segment, runtime)
  const next: ShortRowKnitSession = {
    ...(JSON.parse(JSON.stringify(session)) as ShortRowKnitSession),
    stepIndex: nextRuntime.stepIndex,
  }
  return withEvent(
    next,
    makeEvent(
      'undo',
      next.stepIndex,
      undoneStep ? undoneStep.needle : null,
      undoneStep
        ? `撤回「${stepInstruction(undoneStep)}」，针床已恢复到该动作之前`
        : '退回到本段起点',
    ),
  )
}

export function finishShortRowSession(session: ShortRowKnitSession): ShortRowKnitSession {
  if (session.status !== 'active') throw new ShortRowSessionError('当前跟织不能标记完成')
  const view = shortRowSessionView(session)
  if (!view.canFinish) {
    throw new ShortRowSessionError('本段还不能结束：' + (view.blockers[0] ?? '条件不满足'))
  }
  const next: ShortRowKnitSession = {
    ...(JSON.parse(JSON.stringify(session)) as ShortRowKnitSession),
    status: 'finished',
  }
  return withEvent(
    next,
    makeEvent(
      'finish',
      session.stepIndex,
      session.frozenSegment.endBoundary,
      `局部行段「${session.frozenSegment.name}」完成：所有包针已拾完，最后一针落在边界 #${session.frozenSegment.endBoundary}`,
    ),
  )
}

export function reopenShortRowSession(session: ShortRowKnitSession): ShortRowKnitSession {
  if (session.status !== 'finished') throw new ShortRowSessionError('只有已完成的跟织可以重新打开')
  const next: ShortRowKnitSession = {
    ...(JSON.parse(JSON.stringify(session)) as ShortRowKnitSession),
    status: 'active',
  }
  return withEvent(next, makeEvent('reopen', session.stepIndex, null, '重新打开已完成的局部行跟织，可继续纠正'))
}

export function archiveShortRowSession(session: ShortRowKnitSession): ShortRowKnitSession {
  if (session.status === 'archived') return session
  const next: ShortRowKnitSession = {
    ...(JSON.parse(JSON.stringify(session)) as ShortRowKnitSession),
    status: 'archived',
  }
  return withEvent(next, makeEvent('archive', session.stepIndex, null, '归档本次局部行跟织（只读）'))
}

/** True when the author's draft segment no longer matches the frozen snapshot. */
export function isShortRowSessionStale(
  session: ShortRowKnitSession,
  draftSegment: ShortRowSegment | null,
): boolean {
  if (!draftSegment || draftSegment.id !== session.segmentId) return false
  return JSON.stringify(draftSegment) !== JSON.stringify(session.frozenSegment)
}

export { initialRuntime }

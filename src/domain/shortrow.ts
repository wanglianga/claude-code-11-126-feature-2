/**
 * 局部往返行（short-row / German short rows）领域引擎。
 *
 * 本段只允许四种织作者动作：K（下针）、P（上针）、转向（包针不织并反转方向）、
 * 拾包针（把包线与该针同织，消耗/产出各 1 并清除包针标记）。
 * 不允许 YO、D 或其他扩展针法；每个织针动作（含拾包针）都 1 进 1 出，
 * 转向不增不减，因此针床上的活针总数始终固定为 needleCount。
 *
 * 针床编号 1..N，起始从 1 向 N 织，游标 cursor 指向下一待织针。
 * 包针转向时游标指向的针必须存在且尚未包针：把它标为包针但不织，反转方向，
 * 下一针为刚织过的那针。普通 K/P 遇到包针一律拒绝，必须改用拾包针。
 * 到达针床两端后可正常反向开新行（行端枢轴，不包不存在的针）。
 * 只有到达指定结束边界 endBoundary 且所有包针都已拾完，才能结束本段。
 *
 * 两种表示等价：
 *  - 计划表示（枢轴序列 + 访问区间重建）：保存少，任何状态都可按访问次序重放得到；
 *  - 活动针床表示：runtimeAt() 把计划前缀重放到任意停点，恢复成本与从头跟织相同。
 */
import type { RowFace } from './types'

export type ShortRowStitch = 'K' | 'P'
export type ShortRowDir = 1 | -1
export type ShortRowStepKind = 'K' | 'P' | 'turn' | 'lift' | 'edge'

/** A wrap turn marks one needle without working it; an edge pivot reverses at the bed end. */
export type ShortRowPivot =
  | {
      id: string
      type: 'wrap'
      /** 1-based needle that gets the wrap when the turn happens. */
      wrapNeedle: number
      /** Stitch used on the next pass after direction reverses. */
      nextStitch: ShortRowStitch
    }
  | {
      id: string
      type: 'edge'
      /** Stitch used on the new row opened at the bed end. */
      nextStitch: ShortRowStitch
    }

export interface ShortRowSegment {
  id: string
  name: string
  /** Fixed number of live needles on the bed. */
  needleCount: number
  /** The segment always starts at needle 1, working toward N. */
  startDirection: ShortRowDir
  /** The needle the last worked stitch must land on before the segment may end. */
  endBoundary: number
  /** Stitch used on the first pass before any pivot. */
  startStitch: ShortRowStitch
  pivots: ShortRowPivot[]
  note?: string
}

export interface ShortRowStep {
  /** 0-based index in working order. */
  index: number
  kind: ShortRowStepKind
  /** Needle being worked / wrapped; null only once the segment is exhausted. */
  needle: number
  /** Working direction while this step happens. */
  direction: ShortRowDir
  /** 0-based pass (partial row) index. */
  pass: number
  /** Pivot that owns the step, for pivot steps and the pass opened by it. */
  pivotId?: string
}

export interface ShortRowPass {
  index: number
  direction: ShortRowDir
  /** First and last worked needles on this partial row. */
  from: number
  to: number
  stitch: ShortRowStitch
  /** Pivot that ended this pass, if it did not run to the end boundary. */
  endedByPivotId?: string
  stepRange: [number, number]
}

export type ShortRowIssueCode =
  | 'needle-count-invalid'
  | 'end-boundary-invalid'
  | 'turn-out-of-range'
  | 'turn-unreachable'
  | 'wrap-exists'
  | 'lift-missing'
  | 'wrap-remaining'
  | 'boundary-unreachable'
  | 'no-pivots'

export interface ShortRowIssue {
  code: ShortRowIssueCode
  severity: 'error' | 'warning'
  pivotIndex?: number
  message: string
}

export interface ShortRowPlan {
  steps: ShortRowStep[]
  passes: ShortRowPass[]
  issues: ShortRowIssue[]
  /** No structural error truncated the plan: every generated step can be followed. */
  followable: boolean
  /** Followable AND the finish gate (all wraps lifted, end on the boundary) passes. */
  valid: boolean
}

export interface NeedleState {
  /** 1-based needle number. */
  index: number
  /** Has received at least one stitch / lift. */
  worked: boolean
  /** Currently carries a wrap that has not been lifted. */
  wrapped: boolean
}

export interface ShortRowRuntime {
  /** Next needle to work; null when the planned segment is exhausted. */
  cursor: number | null
  direction: ShortRowDir
  /** Last needle that received a stitch or lift. */
  lastWorked: number | null
  needles: NeedleState[]
  /** 1-based needles still carrying a wrap. */
  wrapped: number[]
  /** Needles never worked nor wrapped, in ascending order. */
  untouched: number[]
  /** Next plan step index; equal to steps.length when the plan has been fully played. */
  stepIndex: number
  pass: number
  consumed: number
  produced: number
  turnCount: number
  liftCount: number
}

export class ShortRowError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ShortRowError'
  }
}

/** The four knitter-facing actions. 'turn' confirms both wrap turns and bed-end reversals. */
export type ShortRowAction =
  | { type: 'K' }
  | { type: 'P' }
  | { type: 'turn' }
  | { type: 'lift' }

// ---------------------------------------------------------------------------
// Plan construction: rebuild the full followable step list from pivot segments.
// ---------------------------------------------------------------------------

export function buildPlan(segment: ShortRowSegment): ShortRowPlan {
  const issues: ShortRowIssue[] = []
  const steps: ShortRowStep[] = []
  const passes: ShortRowPass[] = []
  const n = segment.needleCount

  if (!Number.isInteger(n) || n < 1) {
    issues.push({
      code: 'needle-count-invalid',
      severity: 'error',
      message: `针床针数 ${n} 无效，必须是不小于 1 的整数`,
    })
    return { steps, passes, issues, followable: false, valid: false }
  }
  if (
    !Number.isInteger(segment.endBoundary) ||
    segment.endBoundary < 1 ||
    segment.endBoundary > n
  ) {
    issues.push({
      code: 'end-boundary-invalid',
      severity: 'error',
      message: `结束边界 ${segment.endBoundary} 超出针床 1–${n}，本段没有可到达的终点`,
    })
    return { steps, passes, issues, followable: false, valid: false }
  }
  if (segment.pivots.length === 0) {
    issues.push({
      code: 'no-pivots',
      severity: 'warning',
      message: '本段还没有任何转向，只是一行从 1 织到结束边界的整行',
    })
  }

  const wrappedSet = new Set<number>()
  let dir: ShortRowDir = segment.startDirection
  let cursor = 1
  let lastWorked: number | null = null
  let stitch: ShortRowStitch = segment.startStitch
  let passIndex = 0
  let aborted = false

  const pushPass = (
    from: number,
    to: number,
    passDir: ShortRowDir,
    passStitch: ShortRowStitch,
  ): ShortRowPass => {
    const pass: ShortRowPass = {
      index: passIndex,
      direction: passDir,
      from,
      to,
      stitch: passStitch,
      stepRange: [steps.length, -1],
    }
    passes.push(pass)
    return pass
  }

  const closePass = (pass: ShortRowPass) => {
    pass.stepRange[1] = steps.length - 1
    passIndex += 1
  }

  /** Sweep working needles from `from` toward `to`; emit lift on wrapped needles. */
  const sweep = (from: number, to: number, passDir: ShortRowDir): boolean => {
    const pass = pushPass(from, to, passDir, stitch)
    let needle = from
    // eslint-disable-next-line no-constant-condition
    while (true) {
      if (needle < 1 || needle > n) {
        issues.push({
          code: 'turn-unreachable',
          severity: 'error',
          message: `第 ${passIndex + 1} 段折返越过了针床边界（针 #${needle} 不存在），不能包不存在的针`,
        })
        aborted = true
        return false
      }
      if (wrappedSet.has(needle)) {
        // Walking back onto a wrap: a plain K/P is forbidden, the wrap must be lifted.
        steps.push({ index: steps.length, kind: 'lift', needle, direction: passDir, pass: passIndex })
        wrappedSet.delete(needle)
      } else {
        steps.push({ index: steps.length, kind: stitch, needle, direction: passDir, pass: passIndex })
      }
      lastWorked = needle
      if (needle === to) break
      needle += passDir
    }
    cursor = to
    closePass(pass)
    return true
  }

  segment.pivots.forEach((pivot, pivotIndex) => {
    if (aborted) return

    if (pivot.type === 'edge') {
      // Continue the current pass to the bed end in the current direction,
      // then reverse without wrapping anything.
      const edgeNeedle = dir === 1 ? n : 1
      if (cursor !== edgeNeedle && !sweep(cursor, edgeNeedle, dir)) return
      const pass = passes[passes.length - 1]
      pass.endedByPivotId = pivot.id
      steps.push({
        index: steps.length,
        kind: 'edge',
        needle: edgeNeedle,
        direction: dir,
        pass: passIndex - 1,
        pivotId: pivot.id,
      })
      // Next pass starts again on the same edge needle.
      dir = (dir * -1) as ShortRowDir
      cursor = edgeNeedle
      stitch = pivot.nextStitch
      return
    }

    const wrapNeedle = pivot.wrapNeedle
    if (!Number.isInteger(wrapNeedle) || wrapNeedle < 1 || wrapNeedle > n) {
      issues.push({
        code: 'turn-out-of-range',
        severity: 'error',
        pivotIndex,
        message: `第 ${pivotIndex + 1} 次转向要包的针 #${wrapNeedle} 不在针床 1–${n} 上`,
      })
      aborted = true
      return
    }

    // Work every needle from the cursor up to (but not including) the wrap needle.
    const target = wrapNeedle - dir
    const movingForward = dir === 1 ? target >= cursor : target <= cursor
    if (!movingForward) {
      issues.push({
        code: 'turn-unreachable',
        severity: 'error',
        pivotIndex,
        message:
          `第 ${pivotIndex + 1} 次转向的包针 #${wrapNeedle} 在当前方向的身后：` +
          `游标停在 #${cursor}，方向 ${dir === 1 ? '1→N' : 'N→1'}，无法到达`,
      })
      aborted = true
      return
    }
    if (!sweep(cursor, target, dir)) return

    // A wrapped needle that is reached again must have been lifted first.
    if (wrappedSet.has(wrapNeedle)) {
      issues.push({
        code: 'wrap-exists',
        severity: 'error',
        pivotIndex,
        message:
          `第 ${pivotIndex + 1} 次转向要求包针 #${wrapNeedle}，但该针已经带着未拾的包线；` +
          '重复包同一针被拒绝，需先在回程用拾包针清除',
      })
      aborted = true
      return
    }
    // Defensive: a wrap still sitting inside the interval we just crossed means
    // the plan itself tried to knit over it (sweep should have lifted it).
    for (let needle = Math.min(cursor, target); needle <= Math.max(cursor, target); needle += 1) {
      if (wrappedSet.has(needle)) {
        issues.push({
          code: 'lift-missing',
          severity: 'error',
          pivotIndex,
          message: `折返区间经过未拾的包针 #${needle}，必须先拾包再继续`,
        })
        aborted = true
        return
      }
    }

    const pass = passes[passes.length - 1]
    pass.endedByPivotId = pivot.id
    steps.push({
      index: steps.length,
      kind: 'turn',
      needle: wrapNeedle,
      direction: dir,
      pass: passIndex - 1,
      pivotId: pivot.id,
    })
    wrappedSet.add(wrapNeedle)
    // Reverse without working the wrap needle; the next stitch is the one just worked.
    dir = (dir * -1) as ShortRowDir
    cursor = lastWorked ?? cursor
    stitch = pivot.nextStitch
  })

  if (!aborted) {
    // Final pass: run from the cursor to the declared end boundary.
    const target = segment.endBoundary
    const reachable = dir === 1 ? target >= cursor : target <= cursor
    if (!reachable) {
      issues.push({
        code: 'boundary-unreachable',
        severity: 'error',
        message:
          `结束边界 #${target} 在最后一段方向（${dir === 1 ? '1→N' : 'N→1'}）的身后，` +
          `当前游标在 #${cursor}，无法凭空转向到达`,
      })
    } else if (sweep(cursor, target, dir)) {
      if (wrappedSet.size > 0) {
        issues.push({
          code: 'wrap-remaining',
          severity: 'error',
          message: `本段走完仍有 ${wrappedSet.size} 个包针未拾：#${[...wrappedSet].sort((a, b) => a - b).join('、#')}`,
        })
      }
      if (lastWorked !== segment.endBoundary) {
        issues.push({
          code: 'boundary-unreachable',
          severity: 'error',
          message: `最后一针织在 #${lastWorked}，不是指定结束边界 #${segment.endBoundary}`,
        })
      }
    }
  }

  const hasStructuralError =
    aborted || issues.some((issue) => issue.severity === 'error' && issue.code !== 'wrap-remaining')
  const hasEndGateError = issues.some((issue) => issue.severity === 'error')
  return {
    steps,
    passes,
    issues,
    followable: !hasStructuralError && steps.length > 0,
    valid: !hasEndGateError,
  }
}

// ---------------------------------------------------------------------------
// Active-needle-bed runtime: replay any plan prefix to an arbitrary stop point.
// ---------------------------------------------------------------------------

export function initialRuntime(segment: ShortRowSegment): ShortRowRuntime {
  return {
    cursor: 1,
    direction: segment.startDirection,
    lastWorked: null,
    needles: Array.from({ length: segment.needleCount }, (_, i) => ({
      index: i + 1,
      worked: false,
      wrapped: false,
    })),
    wrapped: [],
    untouched: Array.from({ length: segment.needleCount }, (_, i) => i + 1),
    stepIndex: 0,
    pass: 0,
    consumed: 0,
    produced: 0,
    turnCount: 0,
    liftCount: 0,
  }
}

/** Replay the first `stepIndex` planned steps to reconstruct the live needle bed. */
export function runtimeAt(segment: ShortRowSegment, stepIndex: number): ShortRowRuntime {
  const plan = buildPlan(segment)
  const rt = initialRuntime(segment)
  const limit = Math.max(0, Math.min(stepIndex, plan.steps.length))
  for (let i = 0; i < limit; i += 1) {
    const step = plan.steps[i]
    rt.pass = step.pass
    rt.direction = step.direction
    if (step.kind === 'turn') {
      const needle = rt.needles[step.needle - 1]
      needle.wrapped = true
      rt.turnCount += 1
      // Direction flips for everything after the turn step.
      rt.direction = (step.direction * -1) as ShortRowDir
      rt.cursor = rt.lastWorked ?? step.needle - step.direction
    } else if (step.kind === 'edge') {
      // Bed-end reversal: no wrap, the next pass starts again on this edge needle.
      rt.direction = (step.direction * -1) as ShortRowDir
      rt.cursor = step.needle
    } else {
      const needle = rt.needles[step.needle - 1]
      if (step.kind === 'lift') {
        if (!needle.wrapped) {
          throw new ShortRowError(`内部错误：针 #${step.needle} 没有包针却被要求拾包`)
        }
        needle.wrapped = false
        rt.liftCount += 1
      }
      needle.worked = true
      rt.consumed += 1
      rt.produced += 1
      rt.lastWorked = step.needle
      const nextStep = plan.steps[i + 1]
      if (nextStep && nextStep.kind === 'turn') {
        // The wrap needle is the cursor the knitter looks at next.
        rt.cursor = nextStep.needle
        rt.direction = step.direction
      } else if (nextStep && nextStep.kind === 'edge') {
        // Staying on the bed-end needle until the reversal step is taken.
        rt.cursor = step.needle
        rt.direction = step.direction
      } else {
        const next = step.needle + step.direction
        rt.cursor = next >= 1 && next <= segment.needleCount ? next : null
      }
    }
  }
  rt.wrapped = rt.needles.filter((needle) => needle.wrapped).map((needle) => needle.index)
  rt.untouched = rt.needles
    .filter((needle) => !needle.worked && !needle.wrapped)
    .map((needle) => needle.index)
  rt.stepIndex = limit
  return rt
}

export interface ShortRowSimulation {
  plan: ShortRowPlan
  /** Runtime snapshot after every planned step (index 0 = initial state). */
  snapshots: ShortRowRuntime[]
  final: ShortRowRuntime
  blockers: string[]
  canFinish: boolean
}

/** Author-side full preview: play the whole segment and report the finish gate. */
export function simulateSegment(segment: ShortRowSegment): ShortRowSimulation {
  const plan = buildPlan(segment)
  const snapshots: ShortRowRuntime[] = [initialRuntime(segment)]
  for (let i = 1; i <= plan.steps.length; i += 1) {
    snapshots.push(runtimeAt(segment, i))
  }
  const final = snapshots[snapshots.length - 1]
  const blockers = finishBlockers(segment, final, plan)
  return {
    plan,
    snapshots,
    final,
    blockers,
    canFinish: plan.valid && blockers.length === 0,
  }
}

/** Why the segment cannot be closed from this runtime state. */
export function finishBlockers(
  segment: ShortRowSegment,
  rt: ShortRowRuntime,
  plan: ShortRowPlan = buildPlan(segment),
): string[] {
  const blockers: string[] = []
  if (rt.stepIndex < plan.steps.length) {
    blockers.push(`还差 ${plan.steps.length - rt.stepIndex} 个动作未完成，不能结束本段`)
  }
  if (rt.wrapped.length > 0) {
    blockers.push(`仍有包针 #${rt.wrapped.join('、#')} 未拾，结束前必须全部拾完`)
  }
  if (rt.lastWorked !== segment.endBoundary) {
    blockers.push(
      `当前最后一针织在 #${rt.lastWorked ?? '—'}，指定结束边界是 #${segment.endBoundary}`,
    )
  }
  for (const issue of plan.issues) {
    if (issue.severity === 'error') blockers.push(issue.message)
  }
  return blockers
}

// ---------------------------------------------------------------------------
// Manual, step-by-step following with explicit rejection messages.
// ---------------------------------------------------------------------------

export function nextPlannedStep(segment: ShortRowSegment, rt: ShortRowRuntime): ShortRowStep | null {
  const plan = buildPlan(segment)
  return plan.steps[rt.stepIndex] ?? null
}

/**
 * Apply one knitter action. The action must match the plan at the current stop;
 * bed-level invariants are checked independently so a corrupt stop point can
 * never sneak an illegal move through.
 */
export function applyAction(
  segment: ShortRowSegment,
  rt: ShortRowRuntime,
  action: ShortRowAction,
): ShortRowRuntime {
  const plan = buildPlan(segment)
  const step = plan.steps[rt.stepIndex]
  // A segment whose *final* state is invalid (e.g. a wrap never lifted) is still
  // followable stitch by stitch — the knitter reaches the end and the finish gate
  // reports it as incomplete. Only a plan that produced no further step blocks.
  if (!step) {
    const terminal = plan.issues.find((issue) => issue.severity === 'error')
    throw new ShortRowError(
      terminal
        ? `本段已无后续动作，且定义存在问题：${terminal.message}`
        : '本段动作已全部完成，请检查结束条件后结束本段',
    )
  }

  if (action.type === 'turn') {
    if (step.kind !== 'turn' && step.kind !== 'edge') {
      throw new ShortRowError(
        `当前计划动作是${stepLabel(step.kind)}，不能凭空转向；转向只能发生在预设折返点`,
      )
    }
    if (step.kind === 'turn') {
      if (rt.cursor === null || rt.cursor < 1 || rt.cursor > segment.needleCount) {
        throw new ShortRowError('游标已在针床之外，不能包不存在的针')
      }
      if (rt.needles[rt.cursor - 1].wrapped) {
        throw new ShortRowError(`针 #${rt.cursor} 已经包过针，重复包同一针被拒绝`)
      }
      if (rt.cursor !== step.needle) {
        throw new ShortRowError(`内部错误：转向点不一致（游标 #${rt.cursor}，计划 #${step.needle}）`)
      }
    } else if (rt.cursor !== step.needle || (step.needle !== 1 && step.needle !== segment.needleCount)) {
      throw new ShortRowError(`内部错误：行端反向位置不一致（游标 #${rt.cursor}，计划 #${step.needle}）`)
    }
  } else if (action.type === 'lift') {
    if (step.kind !== 'lift') {
      throw new ShortRowError(`针 #${step.needle} 没有包针，不能执行拾包针；下一步应${stepLabel(step.kind)}`)
    }
    if (rt.cursor !== step.needle) {
      throw new ShortRowError(`内部错误：拾包位置不一致（游标 #${rt.cursor}，计划 #${step.needle}）`)
    }
    if (!rt.needles[step.needle - 1].wrapped) {
      throw new ShortRowError(`针 #${step.needle} 上没有包线，拾包针无包可拾`)
    }
  } else {
    if (step.kind !== 'K' && step.kind !== 'P') {
      throw new ShortRowError(
        step.kind === 'lift'
          ? `针 #${step.needle} 带着包线，普通 ${action.type} 遇包针拒绝；请改用「拾包针」把包线同织`
          : step.kind === 'turn'
            ? '此处应执行转向（包针不织），不能织普通针'
            : '此处已到针床端点，应先确认行端反向再开新行',
      )
    }
    if (action.type !== step.kind) {
      throw new ShortRowError(`这一针计划是 ${step.kind}，不能织成 ${action.type}`)
    }
    if (rt.cursor !== step.needle) {
      throw new ShortRowError(`内部错误：织针位置不一致（游标 #${rt.cursor}，计划 #${step.needle}）`)
    }
    if (rt.needles[step.needle - 1].wrapped) {
      throw new ShortRowError(`普通 ${action.type} 遇包针拒绝：针 #${step.needle} 必须先用拾包针清除包线`)
    }
  }
  return runtimeAt(segment, rt.stepIndex + 1)
}

export function undoStep(segment: ShortRowSegment, rt: ShortRowRuntime): ShortRowRuntime {
  if (rt.stepIndex === 0) throw new ShortRowError('已经在本段起点，没有可退回的动作')
  return runtimeAt(segment, rt.stepIndex - 1)
}

export function stepLabel(kind: ShortRowStepKind): string {
  switch (kind) {
    case 'K':
      return '织 K 下针'
    case 'P':
      return '织 P 上针'
    case 'turn':
      return '转向（包针不织，反转方向）'
    case 'edge':
      return '行端反向（不包针，开新行）'
    case 'lift':
      return '拾包针（包线与该针同织）'
  }
}

export function directionLabel(dir: ShortRowDir): string {
  return dir === 1 ? '1 → N（正向）' : 'N → 1（反向）'
}

/** Human-readable instruction line for a planned step, used in preview tables. */
export function stepInstruction(step: ShortRowStep): string {
  switch (step.kind) {
    case 'K':
    case 'P':
      return `第 ${step.pass + 1} 段 · ${directionLabel(step.direction)} · 针 #${step.needle} 织 ${step.kind}`
    case 'turn':
      return `第 ${step.pass + 1} 段末 · 针 #${step.needle} 包针不织，转向${step.direction === 1 ? '反向 N→1' : '正向 1→N'}`
    case 'edge':
      return `针床端点 #${step.needle} 正常反向开新行（不包针）`
    case 'lift':
      return `第 ${step.pass + 1} 段 · 回到针 #${step.needle}，拾包针同织并清除标记`
  }
}

/** Face label helper reused by UI: segment passes alternate faces like ordinary rows. */
export function passFace(pass: number, baseFace: RowFace = 'RS'): RowFace {
  if (baseFace === 'RS') return pass % 2 === 0 ? 'RS' : 'WS'
  return pass % 2 === 0 ? 'WS' : 'RS'
}

/**
 * Canonical N=8 scenario from the spec:
 *   forward knit 1..6, wrap 7 and turn;
 *   reverse purl 6..3, wrap 2 and turn;
 *   forward knit 3..6, lift 7, then knit 8.
 * Only needle 2 keeps a wrap at the end, so the segment cannot finish: this is
 * the deliberate "wrap not lifted" demonstration.
 */
export function buildSpecSegment(id = 'seg_spec_8'): ShortRowSegment {
  return {
    id,
    name: 'N=8 后领局部往返（规范示例）',
    needleCount: 8,
    startDirection: 1,
    endBoundary: 8,
    startStitch: 'K',
    note: '正向织 1–6 包 7 转向；反向织 6–3 包 2 转向；正向织 3–6、拾 7 再织 8。结束时仅 #2 仍包着，用于演示未拾包不能结束。',
    pivots: [
      { id: 'pivot_spec_7', type: 'wrap', wrapNeedle: 7, nextStitch: 'P' },
      { id: 'pivot_spec_2', type: 'wrap', wrapNeedle: 2, nextStitch: 'K' },
    ],
  }
}

/**
 * Balanced N=8 scenario: same two wrap turns, then after reaching needle 8 the
 * work reverses at the bed end (no wrap), sweeps back, lifts wrap 2 and lands
 * on boundary 1 with every wrap cleared, so the segment can finish.
 */
export function buildBalancedSpecSegment(id = 'seg_spec_8_ok'): ShortRowSegment {
  return {
    id,
    name: 'N=8 局部往返（全包针拾完，可结束）',
    needleCount: 8,
    startDirection: 1,
    endBoundary: 1,
    startStitch: 'K',
    note: '规范示例后继续：到 #8 行端反向（不包针），回程织 8–3、拾 #2、织 #1，所有包针清除并回到边界 #1。',
    pivots: [
      { id: 'pivot_ok_7', type: 'wrap', wrapNeedle: 7, nextStitch: 'P' },
      { id: 'pivot_ok_2', type: 'wrap', wrapNeedle: 2, nextStitch: 'K' },
      { id: 'pivot_ok_edge8', type: 'edge', nextStitch: 'P' },
    ],
  }
}

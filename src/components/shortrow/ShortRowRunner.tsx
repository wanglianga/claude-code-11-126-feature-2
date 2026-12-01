import { useMemo } from 'react'
import type { ShortRowKnitSession, ShortRowSegment } from '../../domain/types'
import {
  directionLabel,
  stepInstruction,
  stepLabel,
} from '../../domain/shortrow'
import {
  archiveShortRowSession,
  finishShortRowSession,
  isShortRowSessionStale,
  performShortRowAction,
  reopenShortRowSession,
  shortRowSessionView,
  undoShortRowStep,
  ShortRowSessionError,
} from '../../domain/shortrowSession'
import { formatTime } from '../../domain/util'
import { ShortRowChart } from './ShortRowChart'

interface ShortRowRunnerProps {
  session: ShortRowKnitSession
  draftSegment: ShortRowSegment | null
  onChange: (session: ShortRowKnitSession) => void
  onError: (message: string) => void
  onNotice: (message: string) => void
  onExit: () => void
}

const EVENT_LABEL: Record<string, string> = {
  start: '开始',
  K: 'K 下针',
  P: 'P 上针',
  turn: '转向包针',
  lift: '拾包针',
  edge: '行端反向',
  undo: '撤回',
  finish: '完成',
  reopen: '重新打开',
  archive: '归档',
}

export function ShortRowRunner({
  session,
  draftSegment,
  onChange,
  onError,
  onNotice,
  onExit,
}: ShortRowRunnerProps) {
  const view = useMemo(() => shortRowSessionView(session), [session])
  const stale = isShortRowSessionStale(session, draftSegment)
  const { runtime, plan, nextStep } = view
  const segment = session.frozenSegment

  const act = (fn: (s: ShortRowKnitSession) => ShortRowKnitSession, success?: string) => {
    try {
      const next = fn(session)
      onChange(next)
      if (success) onNotice(success)
    } catch (e) {
      onError(e instanceof ShortRowSessionError ? e.message : e instanceof Error ? e.message : String(e))
    }
  }

  const expectedAction = nextStep
    ? nextStep.kind === 'edge'
      ? 'turn'
      : nextStep.kind
    : null

  const actionButton = (
    action: 'K' | 'P' | 'turn' | 'lift',
    label: string,
    testId: string,
  ) => {
    const isExpected = expectedAction === action
    return (
      <button
        className={`btn ${isExpected ? 'btn-primary' : ''} big-confirm`}
        data-testid={testId}
        disabled={session.status !== 'active' || !nextStep}
        title={isExpected ? '与当前计划动作一致' : '与当前计划不符，点击会被拒绝并说明原因'}
        onClick={() =>
          act(
            (s) => performShortRowAction(s, { type: action }),
            action === 'turn' ? '已确认转向' : action === 'lift' ? '已拾包针' : `已织 ${action}`,
          )
        }
      >
        {label}
      </button>
    )
  }

  return (
    <div className="stack">
      {stale ? (
        <div className="issue issue-info" data-testid="sr-stale-banner">
          <span className="issue-icon">↺</span>
          <span>
            作者已修改该段草稿，但你正在织的是<b>锁定版本 v{session.frozenRevision}</b>。
            跟织路径不会悄悄改变；如需改用新版，请回到局部行编辑页重新「开始跟织本段」。
          </span>
        </div>
      ) : null}

      {session.status !== 'active' ? (
        <div className={`issue ${session.status === 'finished' ? 'issue-ok' : 'issue-info'}`}>
          <span className="issue-icon">{session.status === 'finished' ? '✓' : 'ℹ'}</span>
          <span>
            {session.status === 'finished' ? '本段跟织已完成。' : '本段跟织已归档，只读。'}
            {session.status === 'finished' ? '可「重新打开」继续纠正。' : ''}
          </span>
          {session.status === 'finished' ? (
            <button className="btn btn-sm" style={{ marginLeft: 'auto' }} onClick={() => act(reopenShortRowSession, '已重新打开')}>
              重新打开
            </button>
          ) : null}
        </div>
      ) : null}

      <div className="wb-grid">
        <div className="stack">
          <div className="panel">
            <div className="panel-head">
              <h2>逐针跟织 · 局部往返</h2>
              <span className="badge badge-muted">锁定 v{session.frozenRevision}</span>
              <span className="badge badge-rs">{segment.name}</span>
              <div className="spacer" />
              <span className="muted">进度 {view.progressPct}%</span>
              <button className="btn btn-sm btn-ghost" data-testid="sr-exit" onClick={onExit}>
                返回段编辑
              </button>
            </div>
            <div className="panel-body stack">
              <div className="progress-track" aria-hidden>
                <div className="progress-fill" style={{ width: `${view.progressPct}%` }} />
              </div>

              <div className="knit-hero">
                <div className="knit-current" data-testid="sr-current">
                  <div className="eyebrow">
                    当前动作 · 第 {Math.min(view.stepIndex + 1, view.totalSteps)}/{view.totalSteps} 步
                  </div>
                  {nextStep ? (
                    <>
                      <div className="op-name">
                        {nextStep.kind === 'turn' ? '转向（包针不织）' : nextStep.kind === 'edge' ? '行端反向' : nextStep.kind === 'lift' ? '拾包针' : `织 ${nextStep.kind}`}
                        <span className="op-kind">#{nextStep.needle}</span>
                      </div>
                      <div className="helper-text" style={{ marginTop: 6 }}>
                        {stepInstruction(nextStep)}
                      </div>
                      <div className="helper-text">
                        当前方向：<b>{directionLabel(runtime.direction)}</b> · 下一待织针：
                        <b>{runtime.cursor === null ? '段尾' : `#${runtime.cursor}`}</b>
                      </div>
                    </>
                  ) : (
                    <div className="empty-state" data-testid="sr-exhausted">
                      本段计划动作已全部走完。
                    </div>
                  )}
                </div>

                <div style={{ flex: 1, minWidth: 220 }} className="knit-stat-grid">
                  <Stat label="针床针数" value={segment.needleCount} sub="固定" />
                  <Stat label="已耗/已产" value={runtime.consumed} sub={`/ ${runtime.produced}`} />
                  <Stat
                    label="已包未拾"
                    value={runtime.wrapped.length}
                    sub={runtime.wrapped.length ? `#${runtime.wrapped.join('、#')}` : '无'}
                    tone={runtime.wrapped.length ? 'warn' : undefined}
                  />
                  <Stat
                    label="未织区域"
                    value={runtime.untouched.length}
                    sub={runtime.untouched.length ? `#${runtime.untouched.join('、#')}` : '无'}
                  />
                  <Stat label="转向次数" value={runtime.turnCount} />
                  <Stat label="拾包次数" value={runtime.liftCount} />
                </div>
              </div>

              <div className="action-bar">
                {actionButton('K', 'K 下针', 'sr-act-k')}
                {actionButton('P', 'P 上针', 'sr-act-p')}
                {actionButton('turn', nextStep?.kind === 'edge' ? '确认行端反向' : '转向（包针）', 'sr-act-turn')}
                {actionButton('lift', '拾包针', 'sr-act-lift')}
              </div>
              <div className="action-bar">
                <button
                  className="btn"
                  data-testid="sr-undo"
                  disabled={session.status !== 'active' || view.stepIndex === 0}
                  onClick={() => act(undoShortRowStep, '已退回上一步')}
                >
                  ← 退回上一步
                </button>
                <button
                  className="btn btn-primary"
                  data-testid="sr-finish"
                  disabled={!view.canFinish}
                  title={view.canFinish ? '包针已清且到达结束边界' : '结束条件未满足'}
                  onClick={() => act(finishShortRowSession, '局部行段完成！')}
                >
                  结束本段
                </button>
                <button
                  className="btn"
                  disabled={session.status === 'archived'}
                  onClick={() => act(archiveShortRowSession, '已归档')}
                >
                  归档
                </button>
              </div>

              {!view.canFinish && nextStep === null ? (
                <div className="issue issue-warning" data-testid="sr-finish-blocked">
                  <span className="issue-icon">!</span>
                  <span>本段只算未完成：{view.blockers.join('；')}</span>
                </div>
              ) : null}
              {nextStep === null && view.canFinish ? (
                <div className="issue issue-ok">
                  <span className="issue-icon">✓</span>
                  <span>所有包针已拾完，最后一针落在边界 #{segment.endBoundary}，可以结束本段。</span>
                </div>
              ) : null}
              <div className="helper-text">
                规则：普通 K/P 遇包针会被拒绝，必须用「拾包针」把包线同织；转向只能发生在预设折返点，不能凭空转向；
                针床两端用「行端反向」开新行，不包不存在的针。下一步应为：
                <b>{nextStep ? stepLabel(nextStep.kind) : '无'}</b>。
              </div>
            </div>
          </div>

          <div className="panel">
            <div className="panel-head">
              <h2>折返图解与当前针床</h2>
              <span className={`badge ${plan.valid ? 'badge-ok' : 'badge-error'}`}>
                {plan.valid ? '段定义可结束' : '段定义结束闸门未过'}
              </span>
            </div>
            <div className="panel-body">
              <div className="chart-wrap">
                <ShortRowChart
                  segment={segment}
                  plan={plan}
                  runtime={runtime}
                  confirmedThrough={view.stepIndex}
                />
              </div>
              <div className="helper-text" style={{ marginTop: 10 }}>
                每段折返只画它实际访问的针，两段折返高度与未织两端直接可见；底部针床红框＝仍带着包线的针，
                灰格＝从未触及的针，虚线列＝游标下一待织针。
              </div>
            </div>
          </div>
        </div>

        <div className="stack">
          <div className="panel">
            <div className="panel-head">
              <h2>步骤序列</h2>
              <span className="muted">{view.totalSteps} 步</span>
            </div>
            <div className="panel-body">
              <div className="sr-step-list" data-testid="sr-step-list">
                {plan.steps.map((step) => {
                  const done = step.index < view.stepIndex
                  const current = step.index === view.stepIndex
                  return (
                    <div
                      key={step.index}
                      className={`sr-step-row ${done ? 'is-done' : ''} ${current ? 'is-current' : ''}`}
                      data-testid={`sr-step-${step.index}`}
                    >
                      <span className="flat-idx">{step.index + 1}</span>
                      <span className="flat-kind">
                        {step.kind === 'lift' ? '拾包' : step.kind === 'turn' ? '转向' : step.kind === 'edge' ? '端反' : step.kind}
                        #{step.needle}
                      </span>
                      <span className="muted" style={{ fontSize: 12 }}>
                        {directionLabel(step.direction)}
                      </span>
                      {done ? <span style={{ color: 'var(--ok)' }}>✓</span> : null}
                    </div>
                  )
                })}
              </div>
            </div>
          </div>

          <div className="panel">
            <div className="panel-head">
              <h2>跟织记录</h2>
              <span className="muted">{session.events.length} 条</span>
            </div>
            <div className="panel-body">
              <div className="event-log" data-testid="sr-event-log">
                {session.events
                  .slice()
                  .reverse()
                  .map((ev) => (
                    <div className="event-row" key={ev.id}>
                      <div>
                        <div className="ev-time">{formatTime(ev.at)}</div>
                        <div className="ev-type ev-tone-confirm">{EVENT_LABEL[ev.type] ?? ev.type}</div>
                      </div>
                      <div>{ev.message}</div>
                    </div>
                  ))}
              </div>
            </div>
          </div>

          <div className="panel">
            <div className="panel-head">
              <h2>锁定段版本</h2>
            </div>
            <div className="panel-body" style={{ fontSize: 13 }}>
              <div className="helper-text">
                段：<b>{segment.name}</b>（v{session.frozenRevision}）
              </div>
              <div className="helper-text">
                {segment.needleCount} 针 · {segment.pivots.length} 个转向 · 结束边界 #{segment.endBoundary}
              </div>
              <div className="helper-text" style={{ marginTop: 8 }}>
                跟织期间固定这份快照，作者修订草稿不会改变这里；任意停点都由步骤序号重放活动针床恢复。
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}

function Stat({
  label,
  value,
  sub,
  tone,
}: {
  label: string
  value: number
  sub?: string
  tone?: 'warn'
}) {
  return (
    <div className={`stat ${tone === 'warn' ? 'is-warn' : ''}`}>
      <div className="stat-label">{label}</div>
      <div className="stat-value">
        {value}
        {sub ? <small> {sub}</small> : null}
      </div>
    </div>
  )
}

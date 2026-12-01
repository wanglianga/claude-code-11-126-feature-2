import { useMemo, useState } from 'react'
import type { Pattern, ShortRowKnitSession } from '../../domain/types'
import {
  buildPlan,
  simulateSegment,
  stepInstruction,
  type ShortRowSegment,
} from '../../domain/shortrow'
import {
  addEdgePivot,
  addWrapPivot,
  createSegment,
  movePivot,
  removePivot,
  setPivotNextStitch,
  setPivotWrapNeedle,
  setSegmentEndBoundary,
  setSegmentNeedleCount,
  setSegmentStartStitch,
  updateShortRowSegment,
} from '../../domain/shortrowEdit'
import { ShortRowChart } from './ShortRowChart'

interface ShortRowEditorProps {
  pattern: Pattern
  onChange: (pattern: Pattern) => void
  sessions: ShortRowKnitSession[]
  onStartFollowing: (segment: ShortRowSegment) => void
  onResume: (session: ShortRowKnitSession) => void
  onError: (message: string) => void
}

export function ShortRowEditor({
  pattern,
  onChange,
  sessions,
  onStartFollowing,
  onResume,
  onError,
}: ShortRowEditorProps) {
  const [selectedId, setSelectedId] = useState<string | null>(pattern.shortRows[0]?.id ?? null)
  const segment = pattern.shortRows.find((s) => s.id === selectedId) ?? pattern.shortRows[0] ?? null
  const simulation = useMemo(() => (segment ? simulateSegment(segment) : null), [segment])

  const update = (updater: (s: ShortRowSegment) => ShortRowSegment) => {
    if (!segment) return
    onChange(updateShortRowSegment(pattern, segment.id, updater))
  }

  const addSegment = () => {
    const created = createSegment(pattern.castOn || 8)
    onChange({
      ...pattern,
      revision: pattern.revision + 1,
      shortRows: [...pattern.shortRows, created],
    })
    setSelectedId(created.id)
  }

  const removeSegment = (id: string) => {
    const related = sessions.filter((s) => s.segmentId === id && s.status !== 'archived')
    if (related.length > 0) {
      onError('该段已有进行中的跟织记录（保留旧版本），请先在跟织视图归档后再删除')
      return
    }
    onChange({
      ...pattern,
      revision: pattern.revision + 1,
      shortRows: pattern.shortRows.filter((s) => s.id !== id),
    })
    setSelectedId(pattern.shortRows.find((s) => s.id !== id)?.id ?? null)
  }

  return (
    <div className="stack">
      <div className="panel">
        <div className="panel-head">
          <h2>局部往返行段</h2>
          <span className="badge badge-muted">{pattern.shortRows.length} 个段</span>
          <div className="spacer" />
          <button className="btn btn-sm btn-primary" data-testid="sr-add-segment" onClick={addSegment}>
            ＋ 新建局部行段
          </button>
        </div>
        <div className="panel-body stack">
          <div className="helper-text">
            本段只允许 <b>K / P / 转向（包针）/ 拾包针</b> 四种动作，不使用 YO、D 等扩展针法；
            每个织针动作 1 进 1 出，活针总数固定。转向点修改后后续路径自动重推；已开始的跟织保留旧段快照。
          </div>
          {pattern.shortRows.length === 0 ? (
            <div className="empty-state">还没有局部行段。点击「新建局部行段」，或从本地库新建「后领局部往返（N=8）」示例。</div>
          ) : (
            <div className="sr-segment-tabs" role="tablist">
              {pattern.shortRows.map((s) => (
                <button
                  key={s.id}
                  role="tab"
                  aria-selected={segment?.id === s.id}
                  className={`btn btn-sm ${segment?.id === s.id ? 'btn-primary' : ''}`}
                  onClick={() => setSelectedId(s.id)}
                  data-testid={`sr-segment-tab-${s.id}`}
                >
                  {s.name}
                </button>
              ))}
            </div>
          )}
        </div>
      </div>

      {segment && simulation ? (
        <>
          <div className="panel">
            <div className="panel-head">
              <h2>段定义与转向点</h2>
              <span className={`badge ${simulation.plan.valid ? 'badge-ok' : 'badge-error'}`}>
                {simulation.plan.valid ? '可正常结束' : simulation.plan.followable ? '可跟织·结束闸门未过' : '结构错误'}
              </span>
              <div className="spacer" />
              <button className="btn btn-sm" onClick={() => removeSegment(segment.id)}>
                删除本段
              </button>
              <button
                className="btn btn-sm btn-primary"
                data-testid="sr-start-following"
                disabled={!simulation.plan.followable}
                title={simulation.plan.followable ? '锁定当前段并开始逐针跟织' : '结构性错误，无法跟织'}
                onClick={() => onStartFollowing(segment)}
              >
                开始跟织本段
              </button>
            </div>
            <div className="panel-body stack">
              <div className="row">
                <div className="field" style={{ flex: 1, minWidth: 180 }}>
                  <label htmlFor="sr-name">段名称</label>
                  <input
                    id="sr-name"
                    className="input"
                    value={segment.name}
                    onChange={(e) => update((s) => ({ ...s, name: e.target.value }))}
                  />
                </div>
                <div className="field">
                  <label htmlFor="sr-n">针床针数 N</label>
                  <input
                    id="sr-n"
                    className="input input-sm"
                    type="number"
                    min={1}
                    max={99}
                    value={segment.needleCount}
                    onChange={(e) => {
                      const v = Number(e.target.value)
                      if (Number.isInteger(v) && v >= 1) onChange(setSegmentNeedleCount(pattern, segment.id, v))
                    }}
                  />
                </div>
                <div className="field">
                  <label htmlFor="sr-boundary">结束边界</label>
                  <input
                    id="sr-boundary"
                    className="input input-sm"
                    type="number"
                    min={1}
                    max={segment.needleCount}
                    value={segment.endBoundary}
                    onChange={(e) => {
                      const v = Number(e.target.value)
                      if (Number.isInteger(v) && v >= 1) onChange(setSegmentEndBoundary(pattern, segment.id, v))
                    }}
                  />
                </div>
                <div className="field">
                  <label>起织针法</label>
                  <div className="toolbar-group" style={{ paddingTop: 6 }}>
                    {(['K', 'P'] as const).map((k) => (
                      <button
                        key={k}
                        className={`btn btn-sm ${segment.startStitch === k ? 'btn-primary' : ''}`}
                        onClick={() => onChange(setSegmentStartStitch(pattern, segment.id, k))}
                      >
                        {k}
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              <div className="helper-text">
                转向按发生次序排列。「包针转向」在指定针上包线不织并反转；「行端反向」先织到当前方向的针床端点再正常反向，不包针。
              </div>

              <table className="op-table" data-testid="sr-pivot-table">
                <thead>
                  <tr>
                    <th style={{ width: 44 }}>次序</th>
                    <th style={{ width: 130 }}>类型</th>
                    <th style={{ width: 140 }}>包针位置</th>
                    <th style={{ width: 150 }}>回程针法</th>
                    <th>操作</th>
                  </tr>
                </thead>
                <tbody>
                  {segment.pivots.length === 0 ? (
                    <tr>
                      <td colSpan={5} className="muted">
                        暂无转向——本段将作为从 #1 到结束边界的整行。
                      </td>
                    </tr>
                  ) : (
                    segment.pivots.map((pivot, i) => (
                      <tr key={pivot.id} data-testid={`sr-pivot-row-${i}`}>
                        <td className="mono">{i + 1}</td>
                        <td>
                          <span className={`badge ${pivot.type === 'edge' ? 'badge-ws' : 'badge-rs'}`}>
                            {pivot.type === 'edge' ? '行端反向' : '包针转向'}
                          </span>
                        </td>
                        <td>
                          {pivot.type === 'wrap' ? (
                            <input
                              className="input input-sm"
                              type="number"
                              min={1}
                              max={segment.needleCount}
                              value={pivot.wrapNeedle}
                              aria-label={`第 ${i + 1} 次转向包针位置`}
                              onChange={(e) => {
                                const v = Number(e.target.value)
                                if (Number.isInteger(v) && v >= 1) {
                                  onChange(setPivotWrapNeedle(pattern, segment.id, pivot.id, v))
                                }
                              }}
                            />
                          ) : (
                            <span className="muted">针床端点（自动）</span>
                          )}
                        </td>
                        <td>
                          <div className="toolbar-group">
                            {(['K', 'P'] as const).map((k) => (
                              <button
                                key={k}
                                className={`btn btn-sm ${pivot.nextStitch === k ? 'btn-primary' : ''}`}
                                onClick={() =>
                                  onChange(setPivotNextStitch(pattern, segment.id, pivot.id, k))
                                }
                              >
                                {k}
                              </button>
                            ))}
                          </div>
                        </td>
                        <td>
                          <div className="toolbar-group">
                            <button
                              className="btn btn-sm"
                              disabled={i === 0}
                              onClick={() => onChange(movePivot(pattern, segment.id, pivot.id, -1))}
                            >
                              ↑
                            </button>
                            <button
                              className="btn btn-sm"
                              disabled={i === segment.pivots.length - 1}
                              onClick={() => onChange(movePivot(pattern, segment.id, pivot.id, 1))}
                            >
                              ↓
                            </button>
                            <button
                              className="btn btn-sm btn-danger"
                              onClick={() => onChange(removePivot(pattern, segment.id, pivot.id))}
                            >
                              删
                            </button>
                          </div>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>

              <div className="row">
                <button
                  className="btn btn-sm"
                  data-testid="sr-add-wrap"
                  onClick={() => onChange(addWrapPivot(pattern, segment.id, Math.min(segment.needleCount, 2)))}
                >
                  ＋ 包针转向
                </button>
                <button className="btn btn-sm" data-testid="sr-add-edge" onClick={() => onChange(addEdgePivot(pattern, segment.id))}>
                  ＋ 行端反向
                </button>
              </div>

              {simulation.plan.issues.length > 0 ? (
                <div className="issue-list">
                  {simulation.plan.issues.map((issue, i) => (
                    <div key={i} className={`issue issue-${issue.severity}`} data-testid="sr-issue">
                      <span className="issue-icon">{issue.severity === 'error' ? '✕' : '!'}</span>
                      <span>{issue.message}</span>
                    </div>
                  ))}
                </div>
              ) : null}

              {sessions.filter((s) => s.segmentId === segment.id).length > 0 ? (
                <div className="issue issue-info">
                  <span className="issue-icon">↺</span>
                  <span>
                    本段已有 {sessions.filter((s) => s.segmentId === segment.id).length} 条跟织记录，它们锁定各自开始时的段版本；
                    你现在的修改不会改变进行中的跟织，重新「开始跟织本段」才会锁定新版本。
                  </span>
                </div>
              ) : null}
            </div>
          </div>

          <div className="panel">
            <div className="panel-head">
              <h2>整段预演与折返图解</h2>
              <span className="chip">步骤 {simulation.plan.steps.length}</span>
              <span className="chip">折返段 {simulation.plan.passes.length}</span>
              <span className="chip">包针 {simulation.plan.steps.filter((s) => s.kind === 'turn').length}</span>
              <span className="chip">拾包 {simulation.plan.steps.filter((s) => s.kind === 'lift').length}</span>
            </div>
            <div className="panel-body stack">
              <div className="chart-wrap">
                <ShortRowChart segment={segment} plan={simulation.plan} runtime={simulation.final} />
              </div>
              <div className="row" style={{ alignItems: 'center' }}>
                <span className="chip">最终游标 {simulation.final.cursor === null ? '段尾' : `#${simulation.final.cursor}`}</span>
                <span className="chip">已包未拾 {simulation.final.wrapped.length ? `#${simulation.final.wrapped.join('、#')}` : '无'}</span>
                <span className="chip">未织区域 {simulation.final.untouched.length ? `#${simulation.final.untouched.join('、#')}` : '无'}</span>
                <span className="chip">消耗/产出 {simulation.final.consumed}/{simulation.final.produced}</span>
              </div>
              {simulation.blockers.length > 0 ? (
                <div className="issue issue-warning" data-testid="sr-blockers">
                  <span className="issue-icon">!</span>
                  <span>结束闸门未过：{simulation.blockers.join('；')}</span>
                </div>
              ) : (
                <div className="issue issue-ok">
                  <span className="issue-icon">✓</span>
                  <span>所有包针已拾完且最后一针落在边界 #{segment.endBoundary}，本段可正常结束。</span>
                </div>
              )}
              <details>
                <summary className="helper-text" style={{ cursor: 'pointer' }}>
                  展开逐步骤说明（{simulation.plan.steps.length} 步，按实际访问次序）
                </summary>
                <table className="op-table" style={{ marginTop: 8 }} data-testid="sr-step-table">
                  <thead>
                    <tr>
                      <th style={{ width: 48 }}>#</th>
                      <th style={{ width: 90 }}>动作</th>
                      <th>说明</th>
                    </tr>
                  </thead>
                  <tbody>
                    {simulation.plan.steps.map((step) => (
                      <tr key={step.index}>
                        <td className="mono">{step.index + 1}</td>
                        <td className="mono">
                          <b>{step.kind === 'lift' ? '拾包' : step.kind === 'turn' ? '转向' : step.kind === 'edge' ? '端反' : step.kind}</b>
                          #{step.needle}
                        </td>
                        <td>{stepInstruction(step)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </details>
            </div>
          </div>

          <div className="panel">
            <div className="panel-head">
              <h2>本段跟织记录</h2>
            </div>
            <div className="panel-body">
              {sessions.filter((s) => s.segmentId === segment.id).length === 0 ? (
                <div className="empty-state">暂无跟织记录。</div>
              ) : (
                <div className="session-list">
                  {sessions
                    .filter((s) => s.segmentId === segment.id)
                    .map((s) => (
                      <div key={s.id} className="session-card">
                        <div style={{ flex: 1 }}>
                          <strong>锁定 v{s.frozenRevision}</strong>
                          <span className="chip" style={{ marginLeft: 8 }}>
                            {s.status === 'finished' ? '完成' : s.status === 'archived' ? '归档' : '进行中'}
                          </span>
                          <div className="muted" style={{ fontSize: 12 }}>
                            停在第 {s.stepIndex}/{buildPlan(s.frozenSegment).steps.length} 步
                          </div>
                        </div>
                        <button className="btn btn-sm btn-primary" onClick={() => onResume(s)}>
                          恢复跟织
                        </button>
                      </div>
                    ))}
                </div>
              )}
            </div>
          </div>
        </>
      ) : null}
    </div>
  )
}

import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import App from '../App'
import {
  deletePattern,
  deleteSession,
  deleteShortRowSession,
  listPatterns,
  listShortRowSessions,
  listSessions,
  writeMeta,
} from '../domain/persistence'
import { buildPlan, buildSpecSegment } from '../domain/shortrow'

async function clearDb() {
  for (const p of await listPatterns()) await deletePattern(p.id)
  for (const s of await listSessions()) await deleteSession(s.id)
  for (const s of await listShortRowSessions()) await deleteShortRowSession(s.id)
  await writeMeta('last-pattern-id', null)
  await writeMeta('active-session-id', null)
  await writeMeta('active-sr-session-id', null)
}

async function bootApp() {
  render(<App />)
  await waitFor(() => expect(screen.queryByText(/正在载入本地工程/)).not.toBeInTheDocument(), {
    timeout: 4000,
  })
}

/** Click the action button matching the planned step (turn covers edge pivots). */
async function doStep(user: ReturnType<typeof userEvent.setup>, kind: string) {
  if (kind === 'turn' || kind === 'edge') {
    await user.click(screen.getByTestId('sr-act-turn'))
  } else {
    await user.click(screen.getByTestId(`sr-act-${kind.toLowerCase()}`))
  }
}

beforeEach(async () => {
  await clearDb()
})

afterEach(() => {
  cleanup()
})

describe('局部行 UI 集成', () => {
  it('从示例新建 N=8 局部行：编辑器展示两段折返、图解与结束闸门', async () => {
    const user = userEvent.setup()
    await bootApp()
    await user.click(screen.getByTestId('tab-library'))
    await user.click(screen.getByRole('button', { name: '后领局部往返（N=8）' }))
    await user.click(screen.getByTestId('tab-shortrow'))

    // 段定义：两个包针转向
    const pivotTable = await screen.findByTestId('sr-pivot-table')
    expect(within(pivotTable).getAllByText('包针转向')).toHaveLength(2)

    // 图解：3 段折返（1→6、6→3、3→8）
    const chart = screen.getByTestId('shortrow-chart')
    expect(chart.querySelectorAll('[data-testid^="sr-pass-"]')).toHaveLength(3)
    expect(chart.querySelectorAll('[data-testid^="sr-pivot-"]')).toHaveLength(2)

    // 结束闸门：#2 未拾，不能正常结束（而不是按整行针数报错）
    expect(screen.getByTestId('sr-blockers')).toHaveTextContent('#2')
    // 步骤表 18 步
    expect(screen.getByTestId('sr-step-table')).toHaveTextContent('18')
  })

  it('逐针跟织：方向/下一针/包针/未织区域可见，错误动作被拒绝，拾包后清除', async () => {
    const user = userEvent.setup()
    await bootApp()
    await user.click(screen.getByTestId('tab-library'))
    await user.click(screen.getByRole('button', { name: '后领局部往返（N=8）' }))
    await user.click(screen.getByTestId('tab-shortrow'))
    await user.click(await screen.findByTestId('sr-start-following'))

    const plan = buildPlan(buildSpecSegment('seg_demo_8'))
    // 前 6 步 K，第 7 步转向
    for (let i = 0; i < 6; i += 1) await doStep(user, plan.steps[i].kind)
    expect(screen.getByTestId('sr-current')).toHaveTextContent('转向')
    expect(screen.getByTestId('sr-current')).toHaveTextContent('#7')
    await doStep(user, 'turn')

    // 转向后方向变为反向，下一针 #6
    expect(screen.getByTestId('sr-current')).toHaveTextContent('N → 1')
    expect(screen.getByTestId('sr-current')).toHaveTextContent('#6')

    // 走到拾包点（步骤 16）：先织 4 个 P、转向、4 个 K
    for (let i = 7; i < 16; i += 1) await doStep(user, plan.steps[i].kind)
    expect(screen.getByTestId('sr-current')).toHaveTextContent('拾包针')
    expect(screen.getByTestId('sr-current')).toHaveTextContent('#7')

    // 普通 K/P 遇包针被拒绝
    await user.click(screen.getByTestId('sr-act-k'))
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent(/遇包针拒绝/))
    await user.click(screen.getByTestId('sr-act-p'))
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent(/遇包针拒绝/))
    // 拾包成功
    await doStep(user, 'lift')
    expect(screen.getByTestId('sr-event-log')).toHaveTextContent('拾包针')

    // 最后一针织 #8 后到段尾：结束按钮禁用并列出 #2 阻塞
    await doStep(user, 'K')
    expect(screen.getByTestId('sr-exhausted')).toBeInTheDocument()
    expect(screen.getByTestId('sr-finish')).toBeDisabled()
    expect(screen.getByTestId('sr-finish-blocked')).toHaveTextContent('#2')
  })

  it('不能凭空转向：在普通针位点转向被拒绝并提示', async () => {
    const user = userEvent.setup()
    await bootApp()
    await user.click(screen.getByTestId('tab-library'))
    await user.click(screen.getByRole('button', { name: '后领局部往返（N=8）' }))
    await user.click(screen.getByTestId('tab-shortrow'))
    await user.click(await screen.findByTestId('sr-start-following'))
    await user.click(screen.getByTestId('sr-act-turn'))
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent(/不能凭空转向/))
  })

  it('折返点保存后刷新，从同一停点恢复针床、方向与包针', async () => {
    const user = userEvent.setup()
    await bootApp()
    await user.click(screen.getByTestId('tab-library'))
    await user.click(screen.getByRole('button', { name: '后领局部往返（N=8）' }))
    await user.click(screen.getByTestId('tab-shortrow'))
    await user.click(await screen.findByTestId('sr-start-following'))
    const plan = buildPlan(buildSpecSegment('seg_demo_8'))
    // 停在第二次转向之后（12 步）
    for (let i = 0; i < 12; i += 1) await doStep(user, plan.steps[i].kind)
    await waitFor(async () => {
      const saved = await listShortRowSessions()
      expect(saved.length).toBeGreaterThan(0)
      expect(saved[0].stepIndex).toBe(12)
    })

    // 重新挂载应用：自动恢复到局部行跟织停点
    cleanup()
    await bootApp()
    const current = await screen.findByTestId('sr-current')
    expect(current).toHaveTextContent('1 → N')
    expect(current).toHaveTextContent('#3')
    // 已包未拾统计显示 #2、#7
    expect(screen.getByText('#2、#7')).toBeInTheDocument()
    expect(screen.getByTestId('sr-step-list')).toHaveTextContent('13')
  })

  it('修改转向位置重推后续路径：进行中的跟织保留旧版本并提示过期', async () => {
    const user = userEvent.setup()
    await bootApp()
    await user.click(screen.getByTestId('tab-library'))
    await user.click(screen.getByRole('button', { name: '后领局部往返（N=8）' }))
    await user.click(screen.getByTestId('tab-shortrow'))
    await user.click(await screen.findByTestId('sr-start-following'))
    const plan = buildPlan(buildSpecSegment('seg_demo_8'))
    await doStep(user, plan.steps[0].kind)
    // 退出到段编辑（跟织记录保留）
    await user.click(screen.getByTestId('sr-exit'))

    // 只改第一处转向：包针 #7 → #5
    const inputs = screen.getAllByLabelText(/次转向包针位置/)
    fireEvent.change(inputs[0], { target: { value: '5' } })
    // 图解第一折返点变为 #5
    const chart = screen.getByTestId('shortrow-chart')
    await waitFor(() => expect(chart.querySelector('[data-testid="sr-pivot-5"]')).toBeTruthy())

    // 恢复旧跟织：出现过期提示，且仍是旧路径（下一针按旧计划 #2）
    await user.click(screen.getByRole('button', { name: /恢复跟织/ }))
    expect(screen.getByTestId('sr-stale-banner')).toBeInTheDocument()
    expect(screen.getByTestId('sr-current')).toHaveTextContent('#2')

    // 退出后重新开始，锁定新版本
    await user.click(screen.getByTestId('sr-exit'))
    await user.click(screen.getByTestId('sr-start-following'))
    expect(screen.queryByTestId('sr-stale-banner')).not.toBeInTheDocument()
    // 新版前 4 针 K 后即转向 #5：连织 4 针 K
    for (let i = 0; i < 4; i += 1) await user.click(screen.getByTestId('sr-act-k'))
    expect(screen.getByTestId('sr-current')).toHaveTextContent('转向')
    expect(screen.getByTestId('sr-current')).toHaveTextContent('#5')
  })

  it('撤回逐针恢复：撤销转向后包针标记消失', async () => {
    const user = userEvent.setup()
    await bootApp()
    await user.click(screen.getByTestId('tab-library'))
    await user.click(screen.getByRole('button', { name: '后领局部往返（N=8）' }))
    await user.click(screen.getByTestId('tab-shortrow'))
    await user.click(await screen.findByTestId('sr-start-following'))
    const plan = buildPlan(buildSpecSegment('seg_demo_8'))
    for (let i = 0; i < 7; i += 1) await doStep(user, plan.steps[i].kind)
    // 第一次转向后统计有 1 个包针
    expect(screen.getByText(/已包未拾/).parentElement).toHaveTextContent('1')
    await user.click(screen.getByTestId('sr-undo'))
    expect(screen.getByText(/已包未拾/).parentElement).toHaveTextContent('0')
    expect(screen.getByTestId('sr-event-log')).toHaveTextContent('撤回')
  })
})

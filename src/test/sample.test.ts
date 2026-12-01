import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { parsePatternFile } from '../domain/persistence'
import { analyzePattern } from '../domain/pattern'
import { buildPlan, runtimeAt } from '../domain/shortrow'
import { shortRowSessionView } from '../domain/shortrowSession'

describe('bundled sample file', () => {
  it('examples/sample-patterns.lace.json 可解析且全部花样有效', () => {
    const text = readFileSync(resolve(process.cwd(), 'examples/sample-patterns.lace.json'), 'utf8')
    const parsed = parsePatternFile(text)
    expect(parsed.errors).toHaveLength(0)
    expect(parsed.value).not.toBeNull()
    const patterns = parsed.value!.patterns
    expect(patterns.length).toBeGreaterThanOrEqual(2)
    for (const p of patterns) {
      const analysis = analyzePattern(p)
      expect(analysis.valid, `${p.name} 应平衡：${analysis.issues.map((i) => i.message).join('; ')}`).toBe(true)
    }
    const six = patterns.find((p) => p.name.includes('6 针'))
    expect(six?.castOn).toBe(6)
    const nested = patterns.find((p) => p.name.includes('嵌套'))
    expect(nested?.castOn).toBe(18)

    // 局部行样例：N=8 规范段，步骤序列与包针状态可被文件往返保留
    const srPattern = patterns.find((p) => p.name.includes('局部往返'))
    expect(srPattern?.shortRows).toHaveLength(1)
    const segment = srPattern!.shortRows[0]
    const plan = buildPlan(segment)
    expect(plan.followable).toBe(true)
    expect(plan.steps).toHaveLength(18)
    expect(plan.issues.map((i) => i.code)).toEqual(['wrap-remaining'])
    // 样例跟织停在第 12 步：#2、#7 包着，游标 #3，方向正向
    const restored = parsed.value!.shortRowSessions[0]
    expect(restored.stepIndex).toBe(12)
    const view = shortRowSessionView(restored)
    expect(view.runtime.wrapped).toEqual([2, 7])
    expect(view.runtime.cursor).toBe(3)
    expect(view.runtime.direction).toBe(1)
    // 重放一致性：同一停点的活动针床与直接重放完全相同
    expect(view.runtime.needles.map((n) => [n.worked, n.wrapped])).toEqual(
      runtimeAt(segment, 12).needles.map((n) => [n.worked, n.wrapped]),
    )
  })
})

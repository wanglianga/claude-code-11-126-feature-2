/**
 * Immutable editors for short-row segments. Every change bumps the pattern
 * revision so a frozen following session can tell the author's draft moved on;
 * an in-progress session keeps its own frozen snapshot until it is restarted.
 */
import type { Pattern, ShortRowSegment } from './types'
import { genId, nowIso } from './util'
import type { ShortRowPivot, ShortRowStitch } from './shortrow'

export function createSegment(needleCount: number): ShortRowSegment {
  return {
    id: genId('seg'),
    name: `局部行段 ${new Date().getFullYear()}`,
    needleCount,
    startDirection: 1,
    endBoundary: needleCount,
    startStitch: 'K',
    pivots: [],
    note: '',
  }
}

function touch(pattern: Pattern, rows: Pattern['rows'] | undefined, shortRows: ShortRowSegment[]): Pattern {
  return {
    ...pattern,
    revision: pattern.revision + 1,
    updatedAt: nowIso(),
    shortRows,
    rows: rows ?? pattern.rows,
  }
}

export function addShortRowSegment(pattern: Pattern, segment: ShortRowSegment): Pattern {
  return touch(pattern, undefined, [...pattern.shortRows, segment])
}

export function removeShortRowSegment(pattern: Pattern, segmentId: string): Pattern {
  return touch(
    pattern,
    undefined,
    pattern.shortRows.filter((segment) => segment.id !== segmentId),
  )
}

export function updateShortRowSegment(
  pattern: Pattern,
  segmentId: string,
  updater: (segment: ShortRowSegment) => ShortRowSegment,
): Pattern {
  return touch(
    pattern,
    undefined,
    pattern.shortRows.map((segment) => (segment.id === segmentId ? updater(segment) : segment)),
  )
}

export function renameShortRowSegment(pattern: Pattern, segmentId: string, name: string): Pattern {
  return updateShortRowSegment(pattern, segmentId, (segment) => ({ ...segment, name }))
}

export function setSegmentNeedleCount(pattern: Pattern, segmentId: string, needleCount: number): Pattern {
  return updateShortRowSegment(pattern, segmentId, (segment) => {
    const n = Math.max(1, Math.floor(needleCount))
    return {
      ...segment,
      needleCount: n,
      endBoundary: Math.min(segment.endBoundary, n),
      pivots: segment.pivots.flatMap((pivot) =>
        pivot.type === 'wrap' && pivot.wrapNeedle > n ? [] : [pivot],
      ),
    }
  })
}

export function setSegmentEndBoundary(pattern: Pattern, segmentId: string, endBoundary: number): Pattern {
  return updateShortRowSegment(pattern, segmentId, (segment) => ({
    ...segment,
    endBoundary: Math.max(1, Math.min(segment.needleCount, Math.floor(endBoundary))),
  }))
}

export function setSegmentStartStitch(
  pattern: Pattern,
  segmentId: string,
  startStitch: ShortRowStitch,
): Pattern {
  return updateShortRowSegment(pattern, segmentId, (segment) => ({ ...segment, startStitch }))
}

export function addWrapPivot(pattern: Pattern, segmentId: string, wrapNeedle: number): Pattern {
  return updateShortRowSegment(pattern, segmentId, (segment) => ({
    ...segment,
    pivots: [
      ...segment.pivots,
      { id: genId('pivot'), type: 'wrap', wrapNeedle, nextStitch: 'P' },
    ],
  }))
}

export function addEdgePivot(pattern: Pattern, segmentId: string): Pattern {
  return updateShortRowSegment(pattern, segmentId, (segment) => ({
    ...segment,
    pivots: [...segment.pivots, { id: genId('pivot'), type: 'edge', nextStitch: 'P' }],
  }))
}

export function updatePivot(
  pattern: Pattern,
  segmentId: string,
  pivotId: string,
  updater: (pivot: ShortRowPivot) => ShortRowPivot,
): Pattern {
  return updateShortRowSegment(pattern, segmentId, (segment) => ({
    ...segment,
    pivots: segment.pivots.map((pivot) => (pivot.id === pivotId ? updater(pivot) : pivot)),
  }))
}

export function setPivotWrapNeedle(
  pattern: Pattern,
  segmentId: string,
  pivotId: string,
  wrapNeedle: number,
): Pattern {
  return updatePivot(pattern, segmentId, pivotId, (pivot) =>
    pivot.type === 'wrap'
      ? {
          ...pivot,
          wrapNeedle: Math.min(
            segmentNeedleCount(pattern, segmentId),
            Math.max(1, Math.floor(wrapNeedle)),
          ),
        }
      : pivot,
  )
}

function segmentNeedleCount(pattern: Pattern, segmentId: string): number {
  return pattern.shortRows.find((s) => s.id === segmentId)?.needleCount ?? 1
}

export function setPivotNextStitch(
  pattern: Pattern,
  segmentId: string,
  pivotId: string,
  nextStitch: ShortRowStitch,
): Pattern {
  return updatePivot(pattern, segmentId, pivotId, (pivot) => ({ ...pivot, nextStitch }))
}

export function removePivot(pattern: Pattern, segmentId: string, pivotId: string): Pattern {
  return updateShortRowSegment(pattern, segmentId, (segment) => ({
    ...segment,
    pivots: segment.pivots.filter((pivot) => pivot.id !== pivotId),
  }))
}

export function movePivot(
  pattern: Pattern,
  segmentId: string,
  pivotId: string,
  dir: -1 | 1,
): Pattern {
  return updateShortRowSegment(pattern, segmentId, (segment) => {
    const idx = segment.pivots.findIndex((pivot) => pivot.id === pivotId)
    const target = idx + dir
    if (idx < 0 || target < 0 || target >= segment.pivots.length) return segment
    const pivots = [...segment.pivots]
    ;[pivots[idx], pivots[target]] = [pivots[target], pivots[idx]]
    return { ...segment, pivots }
  })
}

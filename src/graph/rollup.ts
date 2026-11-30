import type { Edge, Graph } from '../schema/index.js'
import { QueryError } from '../schema/index.js'
import { getEdgeTypeDef, getNamespaces, getVisibleEdgeTypes, isLiveEdge } from './index.js'

export interface GraphRollupOptions {
  groupBy?: 'namespace' | 'kind' | 'template'
  edgeTypes?: string[]
  namespaces?: string[]
  kinds?: string[]
  fromGroup?: string
  toGroup?: string
  sampleLimit?: number
}

export interface RollupGroup {
  id: string
  kind?: string
  nodeCount: number
  countsByTemplate: Record<string, number>
  internalEdgeCount: number
  inboundEdgeCount: number
  outboundEdgeCount: number
  instability: number
}

export interface RollupPair {
  from: string
  to: string
  totalCount: number
  countsByEdgeType: Record<string, number>
  isBidirectional: boolean
  edges?: Edge[]
}

export interface GraphRollup {
  groups: RollupGroup[]
  pairs: RollupPair[]
  sccs: string[][]
  /** Exact directed boundary edges, including an empty list for unknown groups. */
  edges?: Edge[]
}

const compare = (a: string, b: string): number => a < b ? -1 : a > b ? 1 : 0
const counts = (): Record<string, number> => Object.create(null) as Record<string, number>
const sortedCounts = (value: Record<string, number>): Record<string, number> =>
  Object.fromEntries(Object.entries(value).sort(([a], [b]) => compare(a, b)))

/** Linear aggregation and iterative Tarjan traversal; presentation sorting is separate. */
export function getGraphRollup(graph: Graph, options: GraphRollupOptions = {}): GraphRollup {
  const groupBy = options.groupBy ?? 'namespace'
  if (!['namespace', 'kind', 'template'].includes(groupBy)) throw new QueryError('Unknown group_by')
  const limit = options.sampleLimit ?? 0
  if (!Number.isSafeInteger(limit) || limit < 0) throw new QueryError('sample_limit must be a non-negative safe integer')
  const drill = options.fromGroup !== undefined || options.toGroup !== undefined
  if (drill && (typeof options.fromGroup !== 'string' || typeof options.toGroup !== 'string')) {
    throw new QueryError('from_group and to_group must be supplied together')
  }
  for (const key of ['edgeTypes', 'namespaces', 'kinds'] as const) {
    const value = options[key]
    if (value !== undefined && (!Array.isArray(value) || value.some(item => typeof item !== 'string'))) {
      throw new QueryError(`${key} must be an array of strings`)
    }
  }
  for (const type of options.edgeTypes ?? []) {
    if (!getEdgeTypeDef(graph, type)) throw new QueryError(`Unknown edge type: ${type}`)
  }
  const visible = getVisibleEdgeTypes(graph)
  const selected = options.edgeTypes === undefined ? undefined : new Set(options.edgeTypes)
  const types = new Set(visible.filter(type => !selected || selected.has(type)))
  const namespaces = getNamespaces(graph)
  const namespaceFilter = options.namespaces === undefined ? undefined : new Set(options.namespaces)
  const kindFilter = options.kinds === undefined ? undefined : new Set(options.kinds)
  const groups = new Map<string, RollupGroup>()
  const membership = new Map<string, string>()
  for (const node of graph.nodesById.values()) {
    const kind = namespaces.get(node.namespace)?.kind ?? 'component'
    if (namespaceFilter && !namespaceFilter.has(node.namespace)) continue
    if (kindFilter && !kindFilter.has(kind)) continue
    const id = groupBy === 'namespace' ? node.namespace : groupBy === 'kind' ? kind : node.template
    let group = groups.get(id)
    if (!group) {
      group = { id, ...(groupBy === 'namespace' ? { kind } : {}), nodeCount: 0,
        countsByTemplate: counts(), internalEdgeCount: 0, inboundEdgeCount: 0, outboundEdgeCount: 0, instability: 0 }
      groups.set(id, group)
    }
    membership.set(node.id, id)
    group.nodeCount++
    group.countsByTemplate[node.template] = (group.countsByTemplate[node.template] ?? 0) + 1
  }
  const pairs = new Map<string, Map<string, RollupPair>>()
  const exact: Edge[] = []
  for (const edges of graph.edgesByFrom.values()) for (const edge of edges) {
    if (!isLiveEdge(edge) || !types.has(edge.type)) continue
    const from = membership.get(edge.from), to = membership.get(edge.to)
    if (from === undefined || to === undefined) continue
    if (from === to) { groups.get(from)!.internalEdgeCount++; continue }
    groups.get(from)!.outboundEdgeCount++
    groups.get(to)!.inboundEdgeCount++
    let outgoing = pairs.get(from)
    if (!outgoing) { outgoing = new Map(); pairs.set(from, outgoing) }
    let pair = outgoing.get(to)
    const isExact = drill && from === options.fromGroup && to === options.toGroup
    if (!pair) {
      pair = { from, to, totalCount: 0, countsByEdgeType: counts(), isBidirectional: false,
        ...(isExact || limit > 0 ? { edges: [] } : {}) }
      outgoing.set(to, pair)
    }
    pair.totalCount++
    pair.countsByEdgeType[edge.type] = (pair.countsByEdgeType[edge.type] ?? 0) + 1
    if (isExact) exact.push(edge)
    if (isExact || (pair.edges && pair.edges.length < limit)) pair.edges!.push(edge)
  }

  // Explicit DFS frames avoid recursion limits for long quotient chains.
  const indices = new Map<string, number>(), low = new Map<string, number>()
  const stack: string[] = [], active = new Set<string>(), sccs: string[][] = []
  let next = 0
  const enter = (id: string) => {
    indices.set(id, next); low.set(id, next++); stack.push(id); active.add(id)
    return { id, children: (pairs.get(id)?.keys() ?? [][Symbol.iterator]()) }
  }
  for (const root of groups.keys()) {
    if (indices.has(root)) continue
    const frames = [enter(root)]
    while (frames.length) {
      const frame = frames[frames.length - 1]
      const child = frame.children.next()
      if (!child.done) {
        if (!indices.has(child.value)) frames.push(enter(child.value))
        else if (active.has(child.value)) low.set(frame.id, Math.min(low.get(frame.id)!, indices.get(child.value)!))
        continue
      }
      frames.pop()
      if (low.get(frame.id) === indices.get(frame.id)) {
        const component: string[] = []
        let id: string
        do { id = stack.pop()!; active.delete(id); component.push(id) } while (id !== frame.id)
        if (component.length > 1) sccs.push(component.sort(compare))
      }
      if (frames.length) {
        const parent = frames[frames.length - 1].id
        low.set(parent, Math.min(low.get(parent)!, low.get(frame.id)!))
      }
    }
  }
  const orderedGroups = [...groups.values()].sort((a, b) => compare(a.id, b.id))
  for (const group of orderedGroups) {
    const total = group.inboundEdgeCount + group.outboundEdgeCount
    group.instability = total ? group.outboundEdgeCount / total : 0
    group.countsByTemplate = sortedCounts(group.countsByTemplate)
  }
  const orderedPairs = [...pairs.values()].flatMap(outgoing => [...outgoing.values()])
    .sort((a, b) => compare(a.from, b.from) || compare(a.to, b.to))
  for (const pair of orderedPairs) {
    pair.isBidirectional = pairs.get(pair.to)?.has(pair.from) ?? false
    pair.countsByEdgeType = sortedCounts(pair.countsByEdgeType)
    pair.edges?.sort((a, b) => compare(a.id, b.id))
  }
  sccs.sort((a, b) => compare(a[0], b[0]))
  return { groups: orderedGroups, pairs: orderedPairs, sccs,
    ...(drill ? { edges: exact.sort((a, b) => compare(a.id, b.id)) } : {}) }
}

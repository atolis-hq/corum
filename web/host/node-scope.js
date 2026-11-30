import { templateRole } from '../sdk/graph-metadata.js'
/* Node page scoping: a node page is about the selected node. For a non-root node the scope is the selected node plus
   its descendants; for a root node it is the whole cluster. The input is the owner's cluster as returned by
   /api/cluster ({ root, descendants, includedNodes, edges }); this module only re-shapes it (no server change). */

const isData = node => ['type-container', 'enum-container'].includes(templateRole(node.template))
const CONTAINER_OF = { field: 'type-container', value: 'enum-container' }

/* Edge classification against a scope (a Set of node ids): inbound when only `to` is in scope, outbound when only
   `from` is. Edges with both or neither end in scope are omitted. `types` limits which edge types are considered. */
export function classifyEdges(edges, scopeIds, types) {
  const inbound = []
  const outbound = []
  for (const edge of edges) {
    if (types && !types.has(edge.type)) continue
    const from = scopeIds.has(edge.from)
    const to = scopeIds.has(edge.to)
    if (from && !to) outbound.push(edge)
    else if (!from && to) inbound.push(edge)
  }
  return { inbound, outbound }
}

/* Returns:
   - view: the cluster re-rooted on the selected node. `descendants` is its subtree, `includedNodes` is what the
     subtree links to (external nodes, plus types such as Schema/EnumDefinition owned by the same owner), `edges` is
     the full edge list (the connections panel scopes it with classifyEdges; field-level links read it as-is).
   - ancestors: owner root first, down to the selected node's parent.
   - lookupNodes: every node known for the cluster (owner, all its descendants, included nodes), for resolving the
     far end of an edge. It is not the list of nodes the page displays.
   - container: for a Field or EnumValue page, the Schema or EnumDefinition that holds it (null otherwise). */
export function scopeClusterToNode(cluster, nodeId) {
  const lookupNodes = [cluster.root, ...cluster.descendants, ...cluster.includedNodes]
  const unscoped = { view: cluster, ancestors: [], lookupNodes, container: null, siblingTypeIds: new Set() }
  if (cluster.root.id === nodeId) return unscoped
  const clusterNodes = new Map([cluster.root, ...cluster.descendants].map(node => [node.id, node]))
  const selected = clusterNodes.get(nodeId)
  if (!selected) return unscoped

  const childrenOf = new Map()
  for (const node of cluster.descendants) {
    if (!childrenOf.has(node.parentId)) childrenOf.set(node.parentId, [])
    childrenOf.get(node.parentId).push(node)
  }
  const subtree = []
  const queue = [...(childrenOf.get(selected.id) ?? [])]
  while (queue.length > 0) {
    const next = queue.shift()
    subtree.push(next)
    queue.push(...(childrenOf.get(next.id) ?? []))
  }
  const scopeIds = new Set([selected.id, ...subtree.map(node => node.id)])

  const ancestors = []
  const seen = new Set()
  let current = clusterNodes.get(selected.parentId)
  while (current && !seen.has(current.id)) {
    seen.add(current.id)
    ancestors.unshift(current)
    current = clusterNodes.get(current.parentId)
  }
  const ancestorIds = new Set(ancestors.map(node => node.id))

  const otherEnds = new Set()
  for (const edge of cluster.edges) {
    const from = scopeIds.has(edge.from)
    const to = scopeIds.has(edge.to)
    if (from && !to) otherEnds.add(edge.to)
    else if (to && !from) otherEnds.add(edge.from)
  }

  const includedById = new Map(cluster.includedNodes.map(node => [node.id, node]))
  const reachesEnd = (node, visited = new Set()) => {
    if (!node || visited.has(node.id)) return false
    visited.add(node.id)
    return otherEnds.has(node.id) || reachesEnd(includedById.get(node.parentId), visited)
  }
  const includedNodes = cluster.includedNodes.filter(node => reachesEnd(node))

  // Types owned by the same owner that the subtree links to are siblings in the cluster, not external nodes.
  const includedIds = new Set(includedNodes.map(node => node.id))
  const siblingTypeIds = new Set()
  for (const id of otherEnds) {
    let node = clusterNodes.get(id)
    const visited = new Set()
    while (node && !visited.has(node.id) && !isData(node)) {
      visited.add(node.id)
      node = clusterNodes.get(node.parentId)
    }
    if (!node || !isData(node)) continue
    if (scopeIds.has(node.id) || ancestorIds.has(node.id) || includedIds.has(node.id)) continue
    includedIds.add(node.id)
    siblingTypeIds.add(node.id)
    includedNodes.push(node)
  }

  const containerTemplate = CONTAINER_OF[templateRole(selected.template)]
  const container = containerTemplate
    ? [...ancestors].reverse().find(node => templateRole(node.template) === containerTemplate) ?? null
    : null

  return {
    view: { ...cluster, root: selected, descendants: subtree, includedNodes },
    ancestors,
    lookupNodes,
    container,
    siblingTypeIds,
  }
}

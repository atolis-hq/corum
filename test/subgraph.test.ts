import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { extractSubgraph, getEdgeTypeDef } from '../src/graph/index.js'
import { createMcpHandlers } from '../src/mcp/index.js'
import { startWebServer } from '../src/web/server.js'
import type { Graph, Node, Edge } from '../src/schema/index.js'

function fixture(): Graph {
  const nodes: Node[] = ['a', 'b', 'c', 'd', 'e', 'f'].map((id, i) => ({
    id: `${i < 2 ? 'orders' : 'peers'}.DomainEvent.${id}`,
    namespace: i < 2 ? 'orders' : 'peers', template: 'DomainEvent',
    state: 'agreed', stability: 'stable', schemaVersion: '1', lastModifiedAt: '', properties: {},
  }))
  const links: Array<[number, number, string]> = [
    [0, 1, 'produces'], [1, 2, 'triggers'], [2, 0, 'calls'], [2, 3, 'produces'],
    [3, 4, 'produces'], [3, 4, 'calls'], [4, 5, 'produces'], [3, 5, 'calls'],
    [5, 3, 'derived-from'], [0, 5, 'renamed-from'], [0, 4, 'has-field'],
  ]
  const edges: Edge[] = links.map(([from, to, type], i) => ({
    id: String(i), from: nodes[from].id, to: nodes[to].id, type, state: 'agreed', stability: 'stable',
  }))
  edges.push({ ...edges[0], id: 'removed', to: nodes[5].id, state: 'removed' })
  return {
    nodesById: new Map(nodes.map(n => [n.id, n])),
    edgesByFrom: new Map(nodes.map(n => [n.id, edges.filter(e => e.from === n.id)])),
    edgesByTo: new Map(nodes.map(n => [n.id, edges.filter(e => e.to === n.id)])),
    templates: new Map(), diagnostics: [],
  }
}

describe('scoped subgraphs', () => {
  it('includes only incident visible live edges and one-hop peers without mutating nodes', () => {
    const graph = fixture()
    const scoped = extractSubgraph(graph, { namespaces: ['orders'] })
    assert.equal(scoped.nodes.length, 2)
    assert.equal(scoped.edges.length, 1)
    const result = extractSubgraph(graph, { namespaces: ['orders'], includeBoundary: true })
    assert.equal(result.nodes.length, 3)
    assert.equal(result.edges.length, 3)
    assert.equal(result.nodes.filter(n => n.external).length, 1)
    assert.ok([...graph.nodesById.values()].every(n => !('external' in n)))
    assert.equal(extractSubgraph(graph, { namespaces: ['orders'], templates: ['Other'], includeBoundary: true }).nodes.length, 0)
    assert.equal(extractSubgraph(graph, { namespaces: ['orders'], edgeTypes: ['produces'], includeBoundary: true }).edges.length, 1)
    assert.equal(extractSubgraph(graph, { namespace: 'orders', namespaces: ['peers'] }).nodes.length, 6)
    assert.equal(extractSubgraph(graph, { kinds: ['unknown'] }).nodes.length, 0)
    assert.equal(extractSubgraph(graph, { state: 'draft' }).nodes.length, 0)
    assert.equal(extractSubgraph(graph, { stability: 'deprecated' }).nodes.length, 0)
  })

  it('preserves category reachability, cycles, and parallel direct types during reduction', () => {
    const graph = fixture()
    const original = extractSubgraph(graph)
    const reduced = extractSubgraph(graph, { excludeRedundantEdges: true })
    assert.ok(!reduced.edges.some(e => e.id === '7'))
    for (const id of ['0', '1', '2', '4', '5']) assert.ok(reduced.edges.some(e => e.id === id))
    const reach = (edges: Edge[], from: string, category: string) => {
      const seen = new Set<string>(), queue = [from]
      for (let i = 0; i < queue.length; i++) for (const e of edges) {
        if (e.from !== queue[i] || getEdgeTypeDef(graph, e.type)?.category !== category || seen.has(e.to)) continue
        seen.add(e.to); queue.push(e.to)
      }
      return [...seen].sort()
    }
    for (const node of original.nodes) for (const category of ['semantic', 'lineage']) {
      assert.deepEqual(reach(reduced.edges, node.id, category), reach(original.edges, node.id, category))
    }
  })

  it('exposes boundary peers through MCP and retains edge omission by default', async () => {
    const handlers = createMcpHandlers(fixture())
    const run = async (args: Record<string, unknown>) => JSON.parse((await handlers.get_graph({ ...args, format: 'json' })).content[0].text)
    const result = await run({ filter: { namespace: 'orders' }, include_edges: true, include_boundary: true })
    assert.equal(result.nodes.length, 3)
    assert.equal(result.edges.length, 3)
    assert.equal(result.nodes.filter((n: { external?: boolean }) => n.external).length, 1)
    assert.ok(result.nodes.every((n: object) => !('lastModifiedAt' in n)))
    assert.equal((await run({ filter: { namespaces: ['orders'] }, include_boundary: true })).nodes.length, 2)
    assert.ok(!('edges' in await run({})))
  })

  it('parses HTTP lists consistently and returns boundary peers', async () => {
    const handle = await startWebServer(fixture(), { port: 0 })
    try {
      const get = async (query: string) => {
        const res = await fetch(`http://localhost:${handle.port}/api/graph?${query}`)
        assert.equal(res.status, 200)
        return await res.json() as { nodes: Array<{ external?: boolean }>; edges: Edge[] }
      }
      for (const query of ['exclude_templates=DomainEvent', 'exclude_templates=Other,DomainEvent', 'exclude_templates=Other&exclude_templates=DomainEvent']) {
        assert.equal((await get(query)).nodes.length, 0)
      }
      for (const query of ['templates=Other,DomainEvent', 'templates=Other&templates=DomainEvent']) {
        assert.equal((await get(query)).nodes.length, 6)
      }
      const result = await get('namespaces=orders&include_boundary=true')
      assert.equal(result.nodes.length, 3)
      assert.equal(result.edges.length, 3)
      assert.equal(result.nodes.filter(n => n.external).length, 1)
      assert.equal((await get('namespaces=orders&include_boundary=false')).nodes.length, 2)
      assert.equal((await get('namespaces=orders&edge_types=produces&include_boundary=true')).edges.length, 1)
      assert.equal((await get('exclude_redundant_edges=true')).edges.length, 8)
    } finally { await handle.close() }
  })
})

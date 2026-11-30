import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { findPaths, parsePathEndpoint } from '../src/graph/index.js'
import type { Graph, Node, Edge } from '../src/schema/index.js'
import { createMcpHandlers, getMcpToolDefinitions } from '../src/mcp/index.js'
import { startWebServer } from '../src/web/server.js'

function fixture(): Graph {
  const nodes: Node[] = ['a', 'b', 'c', 'd'].map(id => ({
    id, template: 'Thing', namespace: id === 'd' ? 'target' : 'source',
    state: 'proposed', stability: 'unstable', schemaVersion: '1', lastModifiedAt: '', properties: { name: id },
  }))
  const edges: Edge[] = [['ab', 'a', 'b'], ['ac', 'a', 'c'], ['bd', 'b', 'd'], ['cd', 'c', 'd'], ['ba', 'b', 'a']].map(([id, from, to]) => ({ id, from, to, type: 'calls', state: 'proposed', stability: 'unstable' }))
  return { nodesById: new Map(nodes.map(n => [n.id, n])), edgesByFrom: new Map(nodes.map(n => [n.id, edges.filter(e => e.from === n.id)])), edgesByTo: new Map(nodes.map(n => [n.id, edges.filter(e => e.to === n.id)])), templates: new Map(), diagnostics: [] }
}

describe('findPaths', () => {
  it('returns deterministic shortest simple paths and exactly their nodes', () => {
    const graph = fixture()
    const result = findPaths(graph, { from: 'a', to: 'd' })
    assert.deepEqual(result.paths.map(p => p.steps.map(s => s.edgeId)), [['ab', 'bd'], ['ac', 'cd']])
    assert.deepEqual(result.nodes.map(n => n.id), ['a', 'b', 'c', 'd'])
    assert.ok(result.nodes.every(n => !('properties' in n)))
    assert.ok('properties' in findPaths(graph, { from: 'a', to: 'd', lean: false }).nodes[0])
    assert.equal(findPaths(graph, { from: 'a', to: 'd', maxPaths: 1 }).paths.length, 1)
    assert.deepEqual(findPaths(graph, { from: 'a', to: 'd', maxDepth: 1 }), { paths: [], nodes: [] })
  })
  it('matches an exhaustive oracle on cyclic graphs with multiple namespace endpoints', () => {
    for (let seed = 1; seed <= 20; seed++) {
      const graph = fixture()
      let random = seed
      const edges: Edge[] = []
      for (const from of ['a', 'b', 'c', 'd']) for (const to of ['a', 'b', 'c', 'd']) {
        random = (random * 1664525 + 1013904223) >>> 0
        if (from !== to && random % 3 === 0) edges.push({ id: from + to, from, to, type: 'calls', state: 'proposed', stability: 'unstable' })
      }
      graph.edgesByFrom = new Map([...graph.nodesById.keys()].map(id => [id, edges.filter(e => e.from === id)]))
      const expected: string[][] = []
      function walk(id: string, visited: string[], path: string[]): void {
        if (id === 'd') expected.push(path)
        for (const e of graph.edgesByFrom.get(id) ?? []) if (!visited.includes(e.to)) walk(e.to, [...visited, e.to], [...path, e.id])
      }
      for (const start of ['a', 'b', 'c']) walk(start, [start], [])
      expected.sort((a, b) => a.length - b.length || (a.join(',') < b.join(',') ? -1 : a.join(',') > b.join(',') ? 1 : 0))
      const actual = findPaths(graph, { from: { namespace: 'source' }, to: 'd', maxPaths: 2, maxDepth: 3 })
      assert.deepEqual(actual.paths.map(p => p.steps.map(s => s.edgeId)), expected.slice(0, 2))
    }
  })

  it('handles namespace sets, overlap, path-wide filters and invalid inputs', () => {
    const graph = fixture()
    assert.equal(findPaths(graph, { from: { namespace: 'source' }, to: { namespace: 'target' }, maxPaths: 1 }).paths[0].length, 1)
    assert.equal(findPaths(graph, { from: 'a', to: 'a', maxDepth: 0 }).paths[0].length, 0)
    assert.deepEqual(findPaths(graph, { from: 'a', to: 'd', maxDepth: 999, maxPaths: 999 }), findPaths(graph, { from: 'a', to: 'd', maxDepth: 15, maxPaths: 20 }))
    assert.deepEqual(findPaths(graph, { from: 'a', to: 'd', namespaces: ['source'] }).paths, [])
    assert.deepEqual(findPaths(graph, { from: 'a', to: 'd', excludeNodeTypes: ['Thing'] }).nodes, [])
    assert.deepEqual(findPaths(graph, { from: { namespace: 'missing' }, to: 'd' }).paths, [])
    for (const maxDepth of [-1, 1.5, NaN]) assert.throws(() => findPaths(graph, { from: 'a', to: 'd', maxDepth }))
    assert.throws(() => findPaths(graph, { from: 'a', to: 'd', maxPaths: 0 }))
    assert.throws(() => findPaths(graph, { from: 'missing', to: 'd' }))
    assert.throws(() => findPaths(graph, { from: 'a', to: 'd', edgeTypes: ['unknown'] }))
    assert.throws(() => parsePathEndpoint('a', 'source'))
  })
  it('honors authored direction, field derivations, removed and dangling edges', () => {
    const graph = fixture()
    graph.templates.set('Thing', { name: 'Thing', info: { version: '1', core: false, role: 'field' } })
    const edge = graph.edgesByFrom.get('a')![0]
    edge.type = 'derived-from'
    assert.equal(findPaths(graph, { from: 'b', to: 'a', edgeTypes: ['derived-from'] }).paths[0].steps[0].reversed, true)
    assert.equal(findPaths(graph, { from: 'a', to: 'b', edgeTypes: ['derived-from'] }).paths.length, 0)
    edge.type = 'reads'
    assert.equal(findPaths(graph, { from: 'b', to: 'a', edgeTypes: ['reads'] }).paths.length, 0)
    assert.equal(findPaths(graph, { from: 'b', to: 'a', edgeTypes: ['reads'], direction: 'undirected' }).paths[0].steps[0].reversed, true)
    edge.state = 'removed'
    assert.equal(findPaths(graph, { from: 'a', to: 'b', edgeTypes: ['reads'] }).paths.length, 0)
    edge.state = 'proposed'; edge.to = 'missing'
    assert.equal(findPaths(graph, { from: 'a', to: 'b', edgeTypes: ['reads'] }).paths.length, 0)
  })
  it('resolves stale endpoints and authored edge endpoints through rename trails', () => {
    const graph = fixture()
    const trail: Edge = { id: 'rename', from: 'a', to: 'old', type: 'renamed-from', state: 'proposed', stability: 'unstable' }
    graph.edgesByFrom.set('a', [...graph.edgesByFrom.get('a')!, trail])
    graph.edgesByFrom.get('b')![0].from = 'old'
    assert.ok(findPaths(graph, { from: 'old', to: 'd' }).paths.length)
  })
  it('exposes equivalent HTTP and MCP contracts, including validation and full nodes', async () => {
    const graph = fixture(), handlers = createMcpHandlers(graph)
    const handle = await startWebServer(graph, { port: 0 })
    try {
      assert.ok(getMcpToolDefinitions().some(t => t.name === 'find_paths'))
      for (const lean of [true, false]) {
        const response = await fetch(`http://localhost:${handle.port}/api/paths?from=a&to=d&lean=${lean}`)
        assert.equal(response.status, 200)
        const mcp = await handlers.find_paths({ from: 'a', to: 'd', lean, format: 'json' })
        assert.deepEqual(await response.json(), JSON.parse(mcp.content[0].text))
      }
      for (const query of ['from=a&to=d&max_depth=1.5', 'from=a&to=d&direction=bad', 'from=a&from_namespace=source&to=d', 'from=a&to=d&edge_types=bad']) {
        assert.equal((await fetch(`http://localhost:${handle.port}/api/paths?${query}`)).status, 400)
      }
      assert.equal((await handlers.find_paths({ from: 'a', to: 'd', max_depth: -1 })).isError, true)
    } finally { await handle.close() }
  })
})

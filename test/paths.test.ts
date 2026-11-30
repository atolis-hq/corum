import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { loadGraph } from '../src/loader/index.js'
import { FileGraphSource } from '../src/source/file-source.js'
import type { GraphSource } from '../src/source/index.js'
import { fileURLToPath } from 'node:url'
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
  it('matches an exhaustive oracle across cycles, namespace overlaps and parallel edges', () => {
    const compare = (a: string, b: string): number => a < b ? -1 : a > b ? 1 : 0
    for (let seed = 1; seed <= 60; seed++) for (const direction of ['directed', 'undirected'] as const) {
      const graph = fixture()
      let random = seed
      const edges: Edge[] = []
      for (const from of ['a', 'b', 'c', 'd']) for (const to of ['a', 'b', 'c', 'd']) {
        random = (random * 1664525 + 1013904223) >>> 0
        if (from !== to && random % 3 === 0) {
          edges.push({ id: from + to, from, to, type: 'calls', state: 'proposed', stability: 'unstable' })
          if (seed % 7 === 0) edges.push({ ...edges[edges.length - 1], id: from + to + '-parallel' })
        }
      }
      graph.edgesByFrom = new Map([...graph.nodesById.keys()].map(id => [id, edges.filter(e => e.from === id)]))
      const targets = seed % 2 ? ['d'] : ['a', 'b', 'c']
      const maxDepth = seed % 4, maxPaths = seed % 8 + 1
      type Oracle = { ids: string[]; steps: Array<{ edgeId: string; from: string; to: string }> }
      const expected: Oracle[] = []
      function walk(id: string, visited: string[], steps: Oracle['steps']): void {
        if (targets.includes(id)) expected.push({ ids: visited, steps })
        if (steps.length >= maxDepth) return
        for (const edge of edges) {
          const next = edge.from === id ? edge.to : direction === 'undirected' && edge.to === id ? edge.from : undefined
          if (next && !visited.includes(next)) walk(next, [...visited, next], [...steps, { edgeId: edge.id, from: id, to: next }])
        }
      }
      for (const start of ['a', 'b', 'c']) walk(start, [start], [])
      expected.sort((a, b) => {
        if (a.steps.length !== b.steps.length) return a.steps.length - b.steps.length
        for (let i = 0; i < a.steps.length; i++) {
          const x = a.steps[i], y = b.steps[i]
          const order = compare(x.edgeId, y.edgeId) || compare(x.from, y.from) || compare(x.to, y.to)
          if (order) return order
        }
        return compare(a.ids[0], b.ids[0])
      })
      const actual = findPaths(graph, { from: { namespace: 'source' }, to: { namespace: seed % 2 ? 'target' : 'source' }, direction, maxPaths, maxDepth })
      assert.deepEqual(actual.paths.map(p => p.steps.map(s => s.edgeId)), expected.slice(0, maxPaths).map(p => p.steps.map(s => s.edgeId)), 'seed ' + seed + ' ' + direction)
      assert.deepEqual(actual.nodes.map(n => n.id), [...new Set(expected.slice(0, maxPaths).flatMap(p => p.ids))].sort())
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
  it('finishes a hub with a dense cyclic dead end at depth 15', () => {
    // Run out of process: a regression must fail on timeout rather than hang
    // the test runner's event loop alongside the server it is protecting.
    const moduleUrl = new URL('../src/graph/index.js', import.meta.url).href
    const script = `
      import { findPaths } from ${JSON.stringify(moduleUrl)}
      const ids = ['a', 'y', 'd', ...Array.from({ length: 12 }, (_, i) => 'c' + i)]
      const nodes = ids.map(id => ({ id, template: 'Thing', namespace: 'n', state: 'proposed', stability: 'unstable', properties: {} }))
      const pairs = [['a', 'y'], ['y', 'd']]
      for (const from of ids.slice(3)) {
        pairs.push(['y', from], [from, 'y'])
        for (const to of ids.slice(3)) if (from !== to) pairs.push([from, to])
      }
      const edges = pairs.map(([from, to], i) => ({ id: 'e' + i, from, to, type: 'calls', state: 'proposed', stability: 'unstable' }))
      const graph = { nodesById: new Map(nodes.map(n => [n.id, n])), edgesByFrom: new Map(ids.map(id => [id, edges.filter(e => e.from === id)])), edgesByTo: new Map(), templates: new Map(), diagnostics: [] }
      for (const direction of ['directed', 'undirected']) {
        const result = findPaths(graph, { from: 'a', to: 'd', direction, maxDepth: 15 })
        if (result.paths.length !== 1 || result.paths[0].length !== 2) throw new Error('wrong paths')
      }
    `
    const result = spawnSync(process.execPath, ['--input-type=module', '-e', script], { timeout: 5000, encoding: 'utf8' })
    assert.equal(result.error, undefined, String(result.error))
    assert.equal(result.status, 0, result.stderr)
  })

  it('returns zero-hop namespace overlaps before positive paths', () => {
    const result = findPaths(fixture(), { from: { namespace: 'source' }, to: { namespace: 'source' }, maxPaths: 5 })
    assert.deepEqual(result.paths.map(p => p.length), [0, 0, 0, 1, 1])
    assert.deepEqual(result.paths.slice(3).map(p => p.steps[0].edgeId), ['ab', 'ac'])
    const zero = findPaths(fixture(), { from: { namespace: 'source' }, to: { namespace: 'source' }, maxDepth: 0 })
    assert.equal(zero.paths.length, 3)
    assert.deepEqual(zero.nodes.map(n => n.id), ['a', 'b', 'c'])
  })

  it('allows explicitly targeted or selected field lineage with loaded structural templates', async () => {
    const graphDir = fileURLToPath(new URL('../../fixtures/sample-graph', import.meta.url))
    const graph = await loadGraph({ graphPath: graphDir })
    const edge = [...graph.edgesByFrom.values()].flat().find(e => e.type === 'maps-to')!
    const from = graph.nodesById.get(edge.from)!, to = graph.nodesById.get(edge.to)!
    // Retain the real template hierarchy, isolating one field relationship.
    graph.nodesById = new Map([[from.id, from], [to.id, to]])
    graph.edgesByFrom = new Map([[from.id, [edge]]])
    const selectors = { from: { namespace: from.namespace }, to: { namespace: to.namespace } }
    assert.equal(findPaths(graph, selectors).paths.length, 0, 'fields are structural and excluded by default')
    assert.ok(findPaths(graph, { ...selectors, edgeTypes: ['maps-to'] }).paths.some(p => p.length === 1))
    assert.equal(findPaths(graph, { from: from.id, to: to.id }).paths[0].length, 1)
    assert.equal(findPaths(graph, { from: from.id, to: to.id, excludeNodeTypes: [to.template] }).paths.length, 0)
  })

  it('matches HTTP namespace allow/deny filtering, including namespace endpoints', async () => {
    const graph = fixture(), handlers = createMcpHandlers(graph)
    const handle = await startWebServer(graph, { port: 0 })
    try {
      for (const filters of [{ namespaces: ['source', 'target'] }, { namespaces: ['source'] }, { exclude_namespaces: ['target'] }]) {
        const params = new URLSearchParams({ from_namespace: 'source', to_namespace: 'target' })
        for (const [key, values] of Object.entries(filters)) params.set(key, values.join(','))
        const response = await fetch(`http://localhost:${handle.port}/api/paths?${params}`)
        assert.equal(response.status, 200)
        const payload = await response.json() as { paths: unknown[] }
        const mcp = await handlers.find_paths({ from_namespace: 'source', to_namespace: 'target', ...filters, format: 'json' })
        assert.deepEqual(payload, JSON.parse(mcp.content[0].text))
        assert.equal(payload.paths.length > 0, 'namespaces' in filters && filters.namespaces!.length === 2)
      }
    } finally { await handle.close() }
  })

  it('selects the same non-default graph with HTTP ref and MCP branch', async () => {
    const base = new FileGraphSource({ graphDir: fileURLToPath(new URL('../../fixtures/sample-graph', import.meta.url)) })
    const from = 'orders.APIEndpoint.complete-order', to = 'orders.DomainModel.order.operations.complete'
    const source: GraphSource = {
      defaultBranch: async () => 'main', listBranches: async () => ['main', 'feature/paths'],
      loadPackContent: ref => base.loadPackContent(ref),
      loadGraphContent: async ref => {
        const content = await base.loadGraphContent(ref)
        for (const key of content.keys()) if (key.startsWith('edges/')) content.delete(key)
        if (ref === 'feature/paths') content.set('edges/paths.yaml', JSON.stringify({ edges: [{ from, to, type: 'calls', state: 'proposed', stability: 'unstable' }] }))
        return content
      },
      commit: async () => { throw new Error('read-only test source') },
      head: async ref => ref, log: async () => [],
    }
    const graph = await loadGraph({ source }), handlers = createMcpHandlers(graph, source)
    const handle = await startWebServer(graph, { port: 0, source })
    try {
      for (const ref of ['main', 'feature/paths']) {
        const params = new URLSearchParams({ from, to, ref, edge_types: 'calls' })
        const response = await fetch(`http://localhost:${handle.port}/api/paths?${params}`)
        assert.equal(response.status, 200)
        const payload = await response.json() as { paths: unknown[] }
        const mcp = await handlers.find_paths({ from, to, branch: ref, edge_types: ['calls'], format: 'json' })
        assert.deepEqual(payload, JSON.parse(mcp.content[0].text))
        assert.equal(payload.paths.length, ref === 'main' ? 0 : 1)
      }
    } finally { await handle.close() }
  })

})

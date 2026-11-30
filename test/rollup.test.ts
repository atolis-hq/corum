import { it } from 'node:test'
import assert from 'node:assert/strict'
import { parse as parseYaml } from 'yaml'
import { decode as decodeToon } from '@toon-format/toon'
import { getGraphRollup, type GraphRollup } from '../src/graph/index.js'
import { createMcpHandlers, getMcpToolDefinitions } from '../src/mcp/index.js'
import { startWebServer } from '../src/web/server.js'
import type { Graph, Node, Edge } from '../src/schema/index.js'

function fixture(): Graph {
  const nodes: Node[] = ['a', 'a', 'b', 'c', 'd'].map((namespace, i) => ({
    id: `${namespace}.Thing.n${i}`, namespace, template: i === 1 ? 'Other' : 'Thing',
    state: 'agreed', stability: 'stable', schemaVersion: '1', lastModifiedAt: '', properties: {},
  }))
  const links: [number, number, string][] = [
    [0, 1, 'calls'], [0, 0, 'calls'], [0, 2, 'calls'], [1, 2, 'reads'],
    [2, 0, 'calls'], [2, 3, 'calls'], [3, 0, 'calls'],
    [0, 4, 'has-field'], [0, 4, 'renamed-from'],
  ]
  const edges: Edge[] = links.map(([from, to, type], i) => ({
    id: String(i), from: nodes[from].id, to: nodes[to].id, type, state: 'agreed', stability: 'stable',
  }))
  edges.push({ ...edges[2], id: 'removed', state: 'removed' }, { ...edges[2], id: 'missing', to: 'missing' })
  return {
    nodesById: new Map(nodes.map(n => [n.id, n])),
    edgesByFrom: new Map(nodes.map(n => [n.id, edges.filter(e => e.from === n.id)])),
    edgesByTo: new Map(nodes.map(n => [n.id, edges.filter(e => e.to === n.id)])),
    templates: new Map(), diagnostics: [], namespaceDeclarations: new Map([['c', { kind: 'journey' }]]),
  }
}

it('counts node-level coupling, internal/self edges, directed pairs and multi-hop SCCs', () => {
  const result = getGraphRollup(fixture())
  assert.deepEqual(result.groups[0], { id: 'a', kind: 'component', nodeCount: 2,
    countsByTemplate: { Other: 1, Thing: 1 }, internalEdgeCount: 2,
    inboundEdgeCount: 2, outboundEdgeCount: 2, instability: 0.5 })
  assert.equal(result.groups[3].instability, 0)
  assert.deepEqual(result.pairs[0], { from: 'a', to: 'b', totalCount: 2,
    countsByEdgeType: { calls: 1, reads: 1 }, isBidirectional: true })
  assert.equal(result.pairs.find(p => p.from === 'b' && p.to === 'c')!.isBidirectional, false)
  assert.deepEqual(result.sccs, [['a', 'b', 'c']])
  assert.deepEqual(getGraphRollup(fixture(), { edgeTypes: ['reads'] }).sccs, [])
  assert.deepEqual(getGraphRollup(fixture(), { namespaces: ['a'] }).sccs, [])
  assert.ok(!('edges' in result))
})

it('filters before grouping and handles kinds, templates, samples and exact drill-down', () => {
  const graph = fixture()
  assert.equal(getGraphRollup(graph, { groupBy: 'kind' }).groups[0].nodeCount, 4)
  assert.equal(getGraphRollup(graph, { groupBy: 'template' }).groups[1].nodeCount, 4)
  assert.equal(getGraphRollup(graph, { kinds: ['journey'] }).groups[0].id, 'c')
  assert.equal(getGraphRollup(graph, { kinds: ['journey'], namespaces: ['a'] }).groups.length, 0)
  assert.equal(getGraphRollup(graph, { edgeTypes: ['has-field', 'renamed-from'] }).pairs.length, 0)
  assert.equal(getGraphRollup(graph, { edgeTypes: [] }).pairs.length, 0)
  assert.equal(getGraphRollup(graph, { sampleLimit: 1 }).pairs[0].edges!.length, 1)
  const exact = getGraphRollup(graph, { fromGroup: 'a', toGroup: 'b', sampleLimit: 1 })
  assert.deepEqual(exact.edges!.map(e => e.id), ['2', '3'])
  assert.deepEqual(exact.pairs[0].edges, exact.edges)
  assert.deepEqual(getGraphRollup(graph, { fromGroup: 'unknown', toGroup: 'b' }).edges, [])
  for (const options of [{ sampleLimit: -1 }, { sampleLimit: 0.5 }, { fromGroup: 'a' }, { edgeTypes: ['unknown'] }]) {
    assert.throws(() => getGraphRollup(graph, options))
  }
})

it('uses iterative SCC traversal for deep quotient graphs', () => {
  const graph = fixture()
  graph.nodesById.clear(); graph.edgesByFrom.clear()
  for (let i = 0; i < 15000; i++) {
    const id = `n${i}`
    graph.nodesById.set(id, { id, namespace: id, template: 'Thing', properties: {},
      state: 'proposed', stability: 'unstable', schemaVersion: '1', lastModifiedAt: '' })
    graph.edgesByFrom.set(id, [{ id, from: id, to: `n${(i + 1) % 15000}`, type: 'calls', state: 'proposed', stability: 'unstable' }])
  }
  assert.equal(getGraphRollup(graph).sccs[0].length, 15000)
})

it('exposes HTTP/MCP parity, sampling, drill-down, formats and validation', async () => {
  const graph = fixture(), handlers = createMcpHandlers(graph)
  assert.ok(getMcpToolDefinitions().some(t => t.name === 'get_coupling_summary'))
  const handle = await startWebServer(graph, { port: 0 })
  try {
    for (const [query, args] of [
      ['', {}], ['group_by=kind', { group_by: 'kind' }],
      ['sample_limit=1', { sample_limit: 1 }],
      ['from_group=a&to_group=b&sample_limit=1', { from_group: 'a', to_group: 'b', sample_limit: 1 }],
      ['edge_types=calls,reads&namespaces=a&namespaces=b', { edge_types: ['calls', 'reads'], namespaces: ['a', 'b'] }],
    ] as const) {
      const response = await fetch(`http://localhost:${handle.port}/api/graph/rollup?${query}`)
      assert.equal(response.status, 200)
      const result = await handlers.get_coupling_summary({ ...args, format: 'json' })
      assert.deepEqual(await response.json(), JSON.parse(result.content[0].text))
    }
    for (const query of ['sample_limit=-1', 'sample_limit=', 'group_by=bad', 'edge_types=bad', 'from_group=a']) {
      assert.equal((await fetch(`http://localhost:${handle.port}/api/graph/rollup?${query}`)).status, 400)
    }
    assert.equal((await handlers.get_coupling_summary({ sample_limit: -1 })).isError, true)
    for (const format of ['yaml', 'toon']) assert.ok((await handlers.get_coupling_summary({ format })).content[0].text.length)
    const compact = await handlers.get_coupling_summary({ compact: true, format: 'json' })
    assert.ok(JSON.parse(compact.content[0].text).groups[0].i)
    const result = JSON.parse((await handlers.get_coupling_summary({ format: 'json' })).content[0].text) as GraphRollup
    assert.equal(result.groups.length, 4)
  } finally { await handle.close() }
})

it('preserves user-defined count keys through compact MCP output in every format', async () => {
  const graph = fixture()
  const nodes = [...graph.nodesById.values()]
  nodes.forEach((node, i) => { node.template = i === 0 ? 'id' : 'i' })
  graph.edgeTypes = new Map([
    ['id', { name: 'id', category: 'semantic' }],
    ['i', { name: 'i', category: 'semantic' }],
  ])
  const links: Edge[] = ['id', 'i', 'i'].map((type, i) => ({
    id: String(i), from: nodes[0].id, to: nodes[2].id, type,
    state: 'agreed', stability: 'stable',
  }))
  graph.edgesByFrom = new Map([[nodes[0].id, links]])
  const handlers = createMcpHandlers(graph)
  for (const compact of [{ compact: true }, { compact_keys: true }]) {
    for (const [format, decode] of [['json', JSON.parse], ['yaml', parseYaml], ['toon', decodeToon]] as const) {
      const result = await handlers.get_coupling_summary({ ...compact, format })
      assert.equal(result.isError, undefined, result.content[0].text)
      const decoded = decode(result.content[0].text) as {
        groups: Array<{ i: string; countsByTemplate: Record<string, number> }>
        pairs: Array<{ fr: string; countsByEdgeType: Record<string, number> }>
      }
      assert.equal(decoded.groups[0].i, 'a')
      assert.deepEqual(decoded.groups[0].countsByTemplate, { id: 1, i: 1 })
      assert.deepEqual(decoded.groups[1].countsByTemplate, { i: 1 })
      assert.equal(decoded.pairs[0].fr, 'a')
      assert.deepEqual(decoded.pairs[0].countsByEdgeType, { id: 1, i: 2 })
    }
  }
})

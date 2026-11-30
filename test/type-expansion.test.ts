import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { loadGraph } from '../src/loader/index.js'
import { expandTypeTree, getLinkedFields, getLineage, findPaths } from '../src/graph/index.js'
import { createMcpHandlers } from '../src/mcp/index.js'
import { startWebServer } from '../src/web/server.js'
import { loadEdgeTypes } from '../src/loader/edge-type-loader.js'
import { CORE_EDGE_TYPES } from '../src/loader/constants.js'
import type { Graph, Node, Edge, Diagnostic } from '../src/schema/index.js'

const endpoint = 'orders.APIEndpoint.GetOrder'
const types = ['OrderItem', 'OrderLine', 'Money'].map(name => `orders.CustomType.${name}`)
const field = (id: string) => `${id}.fields.amount`
async function fixture(): Promise<Graph> {
  const graph = await loadGraph({ graphPath: 'fixtures/sample-graph' })
  graph.nodesById = new Map()
  graph.edgesByFrom = new Map()
  graph.edgesByTo = new Map()
  graph.templates = new Map(graph.templates)
  graph.templates.set('CustomType', { name: 'CustomType', extends: 'Schema', info: { version: '1.0.0' } })
  graph.edgeTypes = new Map(Object.entries(CORE_EDGE_TYPES))
  graph.edgeTypes.set('references', { name: 'references', category: 'semantic' })
  graph.edgeTypes.set('calculates', { name: 'calculates', category: 'lineage', flow: 'reverse', labels: { outgoing: 'calculated from', incoming: 'calculates' } })
  graph.edgeTypes.set('writes', { name: 'writes', category: 'semantic' })
  graph.edgeTypes.set('secret', { name: 'secret', category: 'lineage', hidden: true })
  function node(id: string, template: string, parentId?: string) {
    const n: Node = { id, template, parentId, namespace: 'orders', state: 'agreed', stability: 'stable', schemaVersion: '1.0.0', lastModifiedAt: '2026-01-01', sources: ['private-source'], properties: {} }
    graph.nodesById.set(id, n)
  }
  node(endpoint, 'APIEndpoint')
  node('orders.APIEndpoint.Other', 'APIEndpoint')
  node('orders.DomainEvent.Target', 'DomainEvent')
  for (const id of types) { node(id, 'CustomType'); node(field(id), 'Field', id) }
  node('orders.Schema.Input', 'Schema')
  node(field('orders.Schema.Input'), 'Field', 'orders.Schema.Input')
  const edge = (from: string, type: string, to: string, state: Edge['state'] = 'agreed') => {
    const e: Edge = { id: `${from}__${type}__${to}`, from, type, to, state, stability: 'stable', sources: ['private-source'] }
    graph.edgesByFrom.set(from, [...(graph.edgesByFrom.get(from) ?? []), e])
    graph.edgesByTo.set(to, [...(graph.edgesByTo.get(to) ?? []), e])
  }
  edge(endpoint, 'reads', types[0])
  edge('orders.APIEndpoint.Other', 'reads', types[0])
  edge(endpoint, 'writes', 'orders.DomainEvent.Target')
  types.forEach((id, i) => {
    if (i < 2) { edge(field(id), 'references', types[i + 1]); graph.nodesById.get(field(id))!.properties.$ref = types[i + 1] }
    edge(field('orders.Schema.Input'), 'maps-to', field(id))
  })
  edge(field(types[2]), 'references', types[0]) // mutual cycle
  edge(types[0], 'references', types[0]) // self cycle
  edge(field(types[2]), 'calculates', field('orders.Schema.Input'))
  edge(field(types[2]), 'secret', field('orders.Schema.Input'))
  edge(field(types[2]), 'references', 'orders.Schema.Input', 'removed')
  return graph
}

const payload = (result: { content: { type: string; text?: string }[] }) => JSON.parse(result.content[0].text!)

describe('opt-in type tree', () => {
  it('walks inherited data roles and child references, terminates cycles, and stays outbound', async () => {
    const graph = await fixture()
    const expanded = expandTypeTree(graph, [types[0]])
    assert.deepEqual(new Set(expanded.nodeIds), new Set(types.flatMap(id => [id, field(id)])))
    assert.equal(expanded.edges.length, 4)
    assert.equal(expanded.truncated, false)
    assert.equal(new Set(expanded.nodeIds).size, expanded.nodeIds.length)
    const capped = expandTypeTree(graph, [types[0]], { maxNodes: 2 })
    assert.equal(capped.nodeIds.length, 3) // seed is outside the added-node budget
    assert.equal(capped.truncated, true)
  })

  it('keeps HTTP defaults and projects only added nodes and lineage edges', async () => {
    const graph = await fixture()
    const server = await startWebServer(graph, { port: 0 })
    try {
      const url = `http://localhost:${server.port}/api/cluster?nodeId=${endpoint}&includeCategories=semantic,lineage`
      const original = await (await fetch(url)).json() as any
      assert.equal(original.expansion, undefined)
      const expanded = await (await fetch(url + '&expand=types')).json() as any
      assert.equal(expanded.expansion.truncated, false)
      assert(expanded.includedNodes.some((n: any) => n.id === types[2]))
      assert.equal(expanded.edges.filter((e: any) => e.type === 'maps-to').length, 3)
      assert(expanded.edges.some((e: any) => e.type === 'writes'))
      for (const n of expanded.includedNodes.filter((n: any) => !original.includedNodes.some((old: any) => old.id === n.id))) {
        assert(!('sources' in n)); assert(!('lastModifiedAt' in n)); assert(!('schemaVersion' in n))
      }
      for (const e of expanded.edges.filter((e: any) => !original.edges.some((old: any) => old.id === e.id))) assert.deepEqual(Object.keys(e).sort(), ['from', 'id', 'state', 'to', 'type'])
      assert.deepEqual(await (await fetch(url)).json(), original)
      const registry = await (await fetch(`http://localhost:${server.port}/api/edge-types`)).json() as any[]
      assert.equal(registry.find(d => d.name === 'calculates').flow, 'reverse')
    } finally { await server.close() }
  })

  it('expands MCP clusters in raw and collapsed forms without changing defaults', async () => {
    const graph = await fixture(), handlers = createMcpHandlers(graph)
    const args = { node_id: endpoint, include_descendants: true, include_edges: true, format: 'json', collapse_schemas: false }
    const original = payload(await handlers.get_cluster(args))
    const expanded = payload(await handlers.get_cluster({ ...args, expand_types: true }))
    assert.equal(original.expansion, undefined)
    assert.equal(expanded.expansion.truncated, false)
    assert(expanded.includedNodes.some((n: any) => n.id === types[2]))
    assert.equal(expanded.edges.filter((e: any) => e.type === 'maps-to').length, 3)
    assert.deepEqual(payload(await handlers.get_cluster(args)), original)
    const compact = payload(await handlers.get_cluster({ ...args, expand_types: true, collapse_schemas: true }))
    assert.equal(compact.types[types[2]].amount.edges.secret, undefined)
    assert.deepEqual(compact.types[types[2]].amount.edges.calculates, [field('orders.Schema.Input')])
    assert.equal(compact.types[types[0]].amount.$ref, types[1])
  })

  it('keeps core linked defaults, includes pack lineage, and respects explicit filters and expansion', async () => {
    const graph = await fixture()
    assert.equal(getLinkedFields(graph, endpoint).edges.length, 0)
    assert.equal(getLinkedFields(graph, types[2]).edges.length, 2)
    assert.equal(getLinkedFields(graph, types[2], { edgeTypes: ['maps-to'] }).edges.length, 1)
    const expanded = getLinkedFields(graph, endpoint, { expandTypes: true })
    assert.equal(expanded.edges.length, 4)
    assert(!expanded.nodes.some(n => n.id === field('orders.Schema.Input')))
    assert.equal(expanded.expansion?.truncated, false)
    assert.equal(getLinkedFields(graph, endpoint, { expandTypes: true, field: field(types[2]) }).edges.length, 2)
    const response = payload(await createMcpHandlers(graph).get_linked_fields({ node_id: endpoint, expand_types: true, format: 'json' }))
    assert.equal(response.edges.length, 4)
  })

  it('uses reverse pack flow in lineage and paths', async () => {
    const graph = await fixture()
    const input = field('orders.Schema.Input'), computed = field(types[2])
    const lineage = getLineage(graph, [input], { direction: 'downstream', edgeTypes: ['calculates'] })
    assert(JSON.stringify(lineage).includes(computed))
    const paths = findPaths(graph, { from: input, to: computed, edgeTypes: ['calculates'] })
    assert(JSON.stringify(paths).includes('calculates'))
  })
})

it('validates and preserves pack flow and labels', () => {
  const diagnostics: Diagnostic[] = []
  const defs = loadEdgeTypes(new Map([['custom/edge-types.yaml', 'edge-types:\n  custom:\n    category: lineage\n    flow: reverse\n    labels: {outgoing: built from, incoming: builds}\n  invalid:\n    category: lineage\n    flow: sideways\n  invalid-labels:\n    category: lineage\n    labels: {outgoing: 123}\n']]), diagnostics)
  assert.equal(defs.get('custom')?.flow, 'reverse')
  assert.deepEqual(defs.get('custom')?.labels, { outgoing: 'built from', incoming: 'builds' })
  assert.equal(diagnostics.filter(d => d.severity === 'error').length, 2)
})

it('renders inherited roles and custom lineage metadata in the SDK', async () => {
  const { setGraphMetadata } = await import(pathToFileURL(path.resolve('web/sdk/graph-metadata.js')).href)
  const { buildSchemaModel, lineageLinks } = await import(pathToFileURL(path.resolve('web/sdk/schema-model.js')).href)
  const graph = await fixture()
  setGraphMetadata([...graph.templates.values()].map(t => ({ name: t.name, extends: t.extends, role: t.info?.role })), [...graph.edgeTypes!.values()])
  const model = buildSchemaModel([graph.nodesById.get(types[0])], [...graph.nodesById.values()])
  assert(model.schemasById.has(types[2]))
  const links = lineageLinks([...graph.edgesByFrom.get(field(types[2]))!], field(types[2]))
  assert.equal(links.upstream[0].relation, 'calculated from')
})

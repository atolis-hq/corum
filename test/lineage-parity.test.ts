import { after, before, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { getLineage, type GetLineageOptions } from '../src/graph/index.js'
import { createMcpHandlers, getMcpToolDefinitions } from '../src/mcp/index.js'
import { CORE_EDGE_TYPES } from '../src/loader/constants.js'
import type { Edge, Graph, Node } from '../src/schema/index.js'
import { startWebServer, type WebServerHandle } from '../src/web/server.js'

// The excluded middle node bridges two allowed nodes: post-filtering would
// incorrectly retain the far endpoint at depth two.
const nodes: Node[] = [
  ['orders.Event.start', 'orders', 'DomainEvent'],
  ['shared.Schema.middle', 'shared', 'Schema'],
  ['orders.Event.end', 'orders', 'DomainEvent'],
  ['orders.Event.before', 'orders', 'DomainEvent'],
  ['orders.Event.other', 'orders', 'DomainEvent'],
].map(([id, namespace, template]) => ({
  id, namespace, template, state: 'proposed', stability: 'unstable',
  schemaVersion: '1', lastModifiedAt: '2026-11-30', properties: {},
}))
const [start, middle, end, upstream, other] = nodes.map(node => node.id)
const edges: Edge[] = [
  [start, middle, 'calls'], [middle, end, 'calls'],
  [upstream, start, 'calls'], [start, other, 'produces'],
  [middle, 'external.Event.missing', 'calls'],
].map(([from, to, type]) => ({
  id: `${from}__${type}__${to}`, from, to, type,
  state: 'proposed', stability: 'unstable',
}))
const graph: Graph = {
  nodesById: new Map(nodes.map(node => [node.id, node])),
  edgesByFrom: new Map(nodes.map(node => [node.id, edges.filter(edge => edge.from === node.id)])),
  edgesByTo: new Map(nodes.map(node => [node.id, edges.filter(edge => edge.to === node.id)])),
  templates: new Map(), diagnostics: [], edgeTypes: new Map(Object.entries(CORE_EDGE_TYPES)),
}

describe('lineage traversal and transport parity', () => {
  let server: WebServerHandle
  before(async () => { server = await startWebServer(graph, { port: 0 }) })
  after(async () => { await server.close() })

  async function query(params: URLSearchParams) {
    const response = await fetch(`http://localhost:${server.port}/api/lineage?${params}`)
    return { status: response.status, body: await response.json() }
  }

  for (const options of [
    { namespaces: ['orders'] },
    { excludeNamespaces: ['shared'] },
    { namespaces: ['orders', 'shared'], excludeNamespaces: ['shared'] },
    { nodeTypes: ['DomainEvent'] },
    { excludeNodeTypes: ['Schema'] },
  ] satisfies GetLineageOptions[]) {
    it(`stops traversal at excluded intermediate nodes: ${JSON.stringify(options)}`, () => {
      const result = getLineage(graph, [start], { depth: 2, ...options })
      assert.deepEqual(result.nodes.map(node => node.id), [other])
    })
  }

  const listFilters = {
    edge_types: ['calls', 'produces'], node_types: ['DomainEvent', 'Schema'],
    exclude_node_types: ['Schema', 'Field'], namespaces: ['orders', 'shared'],
    exclude_namespaces: ['shared', 'external'], node_ids: [start, upstream],
  }
  for (const [name, values] of Object.entries(listFilters)) {
    for (const form of ['scalar', 'repeated', 'comma']) {
      it(`normalizes ${name} in ${form} form`, async () => {
        const params = new URLSearchParams({ node_ids: start })
        params.delete(name)
        const expectedValues = form === 'scalar' ? values.slice(0, 1) : values
        if (form === 'comma') params.append(name, ` , ${values.join(' , ')}, `)
        else for (const value of expectedValues) params.append(name, ` ${value} `)
        const { status, body } = await query(params)
        assert.equal(status, 200)
        const optionNames: Record<string, string> = {
          edge_types: 'edgeTypes', node_types: 'nodeTypes', exclude_node_types: 'excludeNodeTypes',
          namespaces: 'namespaces', exclude_namespaces: 'excludeNamespaces',
        }
        const expected = getLineage(graph, name === 'node_ids' ? expectedValues : [start],
          name === 'node_ids' ? {} : { [optionNames[name]]: expectedValues })
        assert.deepEqual(body, expected)
        if (name === 'edge_types' && form === 'scalar') {
          assert.ok(body.nodes.some((node: Node) => node.id === end))
          assert.ok(!body.nodes.some((node: Node) => node.id === other))
        }
      })
    }
  }

  it('rejects unknown edge types, including mixed valid and invalid lists', async () => {
    for (const types of ['typo', 'calls,typo']) {
      const { status, body } = await query(new URLSearchParams({ node_ids: start, edge_types: types }))
      assert.equal(status, 400)
      assert.match(body.error, /Unknown edge type: typo/)
    }
  })

  it('ignores empty entries and retains default traversal and dangling-edge inclusion', async () => {
    const { body } = await query(new URLSearchParams({ node_ids: `, ${start}, `, edge_types: ' , ', include_dangling_edges: 'true' }))
    assert.deepEqual(body, getLineage(graph, [start], { includeDanglingEdges: true }))
    assert.equal(body.dangling_edges?.length, 1)
    assert.equal((await query(new URLSearchParams({ node_ids: ' , ' }))).status, 400)
  })

  for (const lean of [true, false]) {
    it(`preserves MCP directions and namespace scoping with lean=${lean}`, async () => {
      const handlers = createMcpHandlers(graph)
      for (const filters of [{}, { namespaces: ['orders'] }, { exclude_namespaces: ['shared'] }]) {
        const result = await handlers.get_lineage({ node_ids: [start], direction: 'both', lean, format: 'json', ...filters })
        assert.ok(!result.isError)
        const data = JSON.parse(result.content[0].text)
        const expected = getLineage(graph, [start], {
          direction: 'both', namespaces: filters.namespaces, excludeNamespaces: filters.exclude_namespaces,
        })
        assert.deepEqual(data.nodes.map((node: { id: string; direction: string }) => [node.id, node.direction]),
          expected.nodes.map(node => [node.id, node.direction]))
        assert.ok(data.nodes.some((node: { direction: string }) => node.direction === 'upstream'))
        assert.ok(data.nodes.some((node: { direction: string }) => node.direction === 'downstream'))
      }
    })
  }

  it('advertises both namespace filters in the MCP schema', () => {
    const tool = getMcpToolDefinitions().find(tool => tool.name === 'get_lineage')!
    assert.ok(tool.inputSchema.properties.namespaces)
    assert.ok(tool.inputSchema.properties.exclude_namespaces)
  })
})

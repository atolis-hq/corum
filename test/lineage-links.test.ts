import { CORE_EDGE_TYPES } from '../src/loader/constants.js'
import { loadGraph } from '../src/loader/index.js'
import { getTemplateRole } from '../src/graph/roles.js'
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

type Link = { edge: { id: string }; relation: string; derived: boolean }
const { lineageLinks, fieldLocation, fieldDescription } = (await import(
  pathToFileURL(path.join(process.cwd(), 'web', 'sdk', 'schema-model.js')).href
)) as {
  lineageLinks: (edges: unknown[], id: string) => { upstream: Link[]; downstream: Link[] }
  fieldLocation: (id: string) => Record<string, string>
  fieldDescription: (props: Record<string, unknown>) => string
}

const { setGraphMetadata } = await import(pathToFileURL(path.join(process.cwd(), 'web/sdk/graph-metadata.js')).href)
const metadataGraph = await loadGraph({ graphPath: path.join(process.cwd(), 'fixtures/sample-graph') })
setGraphMetadata([...metadataGraph.templates.values()].map(t => ({ name: t.name, role: getTemplateRole(metadataGraph.templates, t.name) })), Object.values(CORE_EDGE_TYPES))

const AMOUNT = 'orders.DomainModel.order.schemas.order.fields.Amount'
const TOTAL = 'orders.DomainModel.order.schemas.order.fields.Total'
const EVENT = 'orders.Event.orderCreated.schemas.payload.fields.Amount'
const API = 'orders.RestAPI.ordersApi.schemas.resp.fields.Amount'

const edges = [
  { id: 'a', type: 'maps-to', from: AMOUNT, to: EVENT },
  { id: 'b', type: 'maps-to', from: API, to: AMOUNT },
  // authored computed -> input, i.e. against the data flow
  { id: 'c', type: 'derived-from', from: TOTAL, to: AMOUNT },
  { id: 'd', type: 'uses-type', from: AMOUNT, to: API },
]

describe('lineageLinks', () => {
  it('orients maps-to and derived-from by data flow', () => {
    const amount = lineageLinks(edges, AMOUNT)
    assert.deepEqual(amount.upstream.map(l => [l.edge.id, l.relation]), [['b', 'copied from']])
    assert.deepEqual(amount.downstream.map(l => [l.edge.id, l.relation]), [['a', 'maps to'], ['c', 'derives']])
  })

  it('treats the computed side of derived-from as downstream of its input', () => {
    const total = lineageLinks(edges, TOTAL)
    assert.deepEqual(total.upstream.map(l => [l.edge.id, l.relation, l.derived]), [['c', 'derived from', true]])
    assert.equal(total.downstream.length, 0)
  })

  it('ignores non-lineage edges and unrelated fields', () => {
    assert.deepEqual(lineageLinks(edges, API).downstream.map(l => l.edge.id), ['b'])
    assert.deepEqual(lineageLinks([], AMOUNT), { upstream: [], downstream: [] })
  })
})

describe('fieldLocation', () => {
  it('names the owning root, namespace, template and Schema.Field path', () => {
    const loc = fieldLocation(EVENT)
    assert.equal(loc.rootId, 'orders.Event.orderCreated')
    assert.equal(loc.rootName, 'orderCreated')
    assert.equal(loc.namespace, 'orders')
    assert.equal(loc.template, 'Event')
    assert.equal(loc.path, 'payload.Amount')
  })

  it('shortens the path when the schema shares the root name', () => {
    assert.equal(fieldLocation(AMOUNT).path, '.Amount')
    assert.equal(fieldLocation('orders.DomainModel.order.schemas.order.fields.Id').schemaName, 'order')
    assert.equal(fieldLocation('x.Schema.Order.fields.Id').path, '.Id')
  })
})

describe('fieldDescription', () => {
  it('returns the description or an empty string', () => {
    assert.equal(fieldDescription({ description: 'hi' }), 'hi')
    assert.equal(fieldDescription({}), '')
  })
})

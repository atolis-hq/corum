import { CORE_EDGE_TYPES } from '../src/loader/constants.js'
import { loadGraph } from '../src/loader/index.js'
import { getTemplateRole } from '../src/graph/roles.js'
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const { setGraphMetadata } = await import(pathToFileURL(path.join(process.cwd(), 'web/sdk/graph-metadata.js')).href)
const metadataGraph = await loadGraph({ graphPath: path.join(process.cwd(), 'fixtures/sample-graph') })
setGraphMetadata([...metadataGraph.templates.values()].map(t => ({ name: t.name, role: getTemplateRole(metadataGraph.templates, t.name) })), Object.values(CORE_EDGE_TYPES))

const WEB = path.join(process.cwd(), 'web')
const { scopeClusterToNode, classifyEdges } = await import(pathToFileURL(path.join(WEB, 'host', 'node-scope.js')).href)

const M = 'orders.DomainModel.order'
const node = (id: string, template: string, parentId?: string, ownedSection?: string) =>
  ({ id, template, ...(parentId ? { parentId } : {}), ...(ownedSection ? { ownedSection } : {}) })
const edge = (from: string, type: string, to: string) => ({ id: `${from}__${type}__${to}`, from, to, type })
const PANEL = new Set(['triggers', 'produces', 'calls', 'implements', 'reads'])

const placeOp = `${M}.operations.place`
const completeOp = `${M}.operations.complete`
const orderSchema = `${M}.schemas.order`
const statusField = `${orderSchema}.fields.status`
const totalField = `${orderSchema}.fields.totalAmount`
const statusEnum = `${M}.enums.order-status`
const pendingValue = `${statusEnum}.values.pending`

function cluster() {
  return {
    root: node(M, 'DomainModel'),
    descendants: [
      node(placeOp, 'DomainOperation', M, 'operations'),
      node(completeOp, 'DomainOperation', M, 'operations'),
      node(orderSchema, 'Schema', M, 'schemas'),
      node(statusField, 'Field', orderSchema, 'fields'),
      node(totalField, 'Field', orderSchema, 'fields'),
      node(statusEnum, 'EnumDefinition', M, 'enums'),
      node(pendingValue, 'EnumValue', statusEnum, 'values'),
    ],
    includedNodes: [
      node('orders.APIEndpoint.create-order', 'APIEndpoint'),
      node('orders.DomainEvent.order-placed', 'DomainEvent'),
      node('orders.DomainEvent.order-completed', 'DomainEvent'),
      node('orders.APIEndpoint.complete-order', 'APIEndpoint'),
    ],
    edges: [
      edge('orders.APIEndpoint.create-order', 'calls', placeOp),
      edge('orders.APIEndpoint.complete-order', 'calls', completeOp),
      edge(placeOp, 'produces', 'orders.DomainEvent.order-placed'),
      edge(completeOp, 'produces', 'orders.DomainEvent.order-completed'),
      edge('orders.APIEndpoint.create-order', 'reads', M),
      edge(completeOp, 'calls', placeOp),
      edge(statusField, 'uses-type', statusEnum),
    ],
  }
}

describe('scopeClusterToNode', () => {
  it('leaves a root page unscoped', () => {
    const c = cluster()
    const scoped = scopeClusterToNode(c, M)
    assert.equal(scoped.view, c)
    assert.deepEqual(scoped.ancestors, [])
    assert.equal(scoped.container, null)
    const { inbound, outbound } = classifyEdges(c.edges, new Set([c.root.id, ...c.descendants.map((d: any) => d.id)]), PANEL)
    assert.deepEqual(inbound.map((e: any) => e.from), ['orders.APIEndpoint.create-order', 'orders.APIEndpoint.complete-order', 'orders.APIEndpoint.create-order'])
    assert.equal(outbound.length, 2)
  })

  it('scopes an operation page to the operation, with sibling edges, without owner edges', () => {
    const c = cluster()
    const { view, ancestors } = scopeClusterToNode(c, placeOp)
    assert.equal(view.root.id, placeOp)
    assert.deepEqual(view.descendants, [])
    assert.deepEqual(ancestors.map((n: any) => n.id), [M])
    const scope = new Set([view.root.id, ...view.descendants.map((d: any) => d.id)])
    const { inbound, outbound } = classifyEdges(view.edges, scope, PANEL)
    // The endpoint that calls it and the sibling operation that calls it; not the owner-level `reads` edge.
    assert.deepEqual(inbound.map((e: any) => e.from).sort(), ['orders.APIEndpoint.create-order', completeOp].sort())
    assert.deepEqual(outbound.map((e: any) => e.to), ['orders.DomainEvent.order-placed'])
  })

  it('shows a sibling edge on both siblings and keeps the owner edge on the owner only', () => {
    const c = cluster()
    const onComplete = scopeClusterToNode(c, completeOp)
    const { outbound } = classifyEdges(onComplete.view.edges, new Set([completeOp]), PANEL)
    assert.ok(outbound.some((e: any) => e.to === placeOp), 'complete -> place shows on complete')
    const { inbound, outbound: ownerOut } = classifyEdges(c.edges, new Set([M, ...c.descendants.map((d: any) => d.id)]), PANEL)
    assert.ok(inbound.some((e: any) => e.type === 'reads' && e.to === M), 'reads edge to the owner shows on the owner page')
    assert.ok(!ownerOut.some((e: any) => e.from === completeOp && e.to === placeOp), 'sibling edge is internal on the owner page')
    const onOp = classifyEdges(c.edges, new Set([placeOp]), PANEL)
    assert.ok(!onOp.inbound.some((e: any) => e.type === 'reads'))
  })

  it('keeps the whole cluster available for resolving the other end of an edge', () => {
    const { lookupNodes } = scopeClusterToNode(cluster(), placeOp)
    const ids = new Set(lookupNodes.map((n: any) => n.id))
    assert.ok(ids.has(completeOp), 'sibling operation resolves')
    assert.ok(ids.has(M), 'owner resolves')
    assert.ok(ids.has('orders.APIEndpoint.create-order'))
  })

  it('drops external nodes the subtree does not link to', () => {
    const { view } = scopeClusterToNode(cluster(), placeOp)
    assert.deepEqual(view.includedNodes.map((n: any) => n.id).sort(), ['orders.APIEndpoint.create-order', 'orders.DomainEvent.order-placed'])
  })

  it('scopes a field page to the field, with its container and the type it uses', () => {
    const { view, ancestors, container, siblingTypeIds } = scopeClusterToNode(cluster(), statusField)
    assert.equal(view.root.id, statusField)
    assert.equal(container?.id, orderSchema)
    assert.deepEqual(ancestors.map((n: any) => n.id), [M, orderSchema])
    // The enum is owned by the same model: carried in as an included type, not dropped.
    assert.ok(view.includedNodes.some((n: any) => n.id === statusEnum))
    assert.ok(siblingTypeIds.has(statusEnum))
    assert.ok(view.edges.some((e: any) => e.type === 'uses-type' && e.from === statusField))
  })

  it('does not carry sibling types the subtree does not use, or the ancestors, into a field page', () => {
    const { view } = scopeClusterToNode(cluster(), totalField)
    assert.deepEqual(view.includedNodes, [])
  })

  it('scopes a schema page to the schema and its fields', () => {
    const { view, container } = scopeClusterToNode(cluster(), orderSchema)
    assert.deepEqual(view.descendants.map((n: any) => n.id).sort(), [statusField, totalField].sort())
    assert.equal(container, null)
    assert.ok(view.includedNodes.some((n: any) => n.id === statusEnum), 'enum used by a field of the schema is included')
  })

  it('gives an enum value page its enum as container', () => {
    const { container } = scopeClusterToNode(cluster(), pendingValue)
    assert.equal(container?.id, statusEnum)
  })
})

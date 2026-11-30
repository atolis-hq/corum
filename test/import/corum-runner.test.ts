import { parse as parseYaml, stringify as stringifyYaml } from 'yaml'
import { getLinkedFields, getNamespaces } from '../../src/graph/index.js'
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadGraph } from '../../src/loader/index.js'
import { saveGraph } from '../../src/writer/graph-writer.js'
import { runImport } from '../../src/import/runner.js'
import { createGraphRuntimeConfig } from '../../src/source/config.js'
import type { ImportConfig } from '../../src/import/config.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const repoRoot = path.resolve(__dirname, '..', '..', '..')
const fixtureGraphDir = path.join(repoRoot, 'fixtures/sample-graph')
const specsDir = path.join(repoRoot, 'test/fixtures/corum/specs')
const expectedBaseDir = path.join(repoRoot, 'test/fixtures/corum/expected')

function makeRuntimeConfig(graphDir: string) {
  process.env.CORUM_GRAPH_PATH = graphDir
  return createGraphRuntimeConfig()
}

async function setupGraphDir() {
  const graphDir = fs.mkdtempSync(path.join(os.tmpdir(), 'corum-runner-'))
  const graph = await loadGraph({ graphPath: fixtureGraphDir })
  await saveGraph(graph, { sourceGraphPath: fixtureGraphDir, outputGraphPath: graphDir })
  return { graphDir, cleanup: () => fs.rmSync(graphDir, { recursive: true, force: true }) }
}

function normalizeYaml(content: string): string {
  return content
    .replace(/\r\n/g, '\n')
    .replace(/lastModifiedAt: .+/g, 'lastModifiedAt: <date>')
    .replace(/extractedFrom: .+/g, 'extractedFrom: <spec>')
}

function assertMatchesExpected(graphDir: string, goldenSubdir: string): void {
  const goldenDir = path.join(expectedBaseDir, goldenSubdir)
  function readYamlFiles(baseDir: string): Map<string, string> {
    const map = new Map<string, string>()
    if (!fs.existsSync(baseDir)) return map
    function walk(dir: string) {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name)
        if (entry.isDirectory()) walk(full)
        else if (entry.name.endsWith('.yaml')) {
          const key = path.relative(baseDir, full).split(path.sep).join('/')
          map.set(key, fs.readFileSync(full, 'utf-8'))
        }
      }
    }
    walk(baseDir)
    return map
  }
  const golden = readYamlFiles(goldenDir)
  assert.ok(golden.size > 0, `golden dir ${goldenSubdir} should contain at least one file`)
  for (const [key, expected] of golden) {
    const actualPath = path.join(graphDir, key)
    assert.ok(fs.existsSync(actualPath), `expected ${key} to exist in graph output`)
    const actual = fs.readFileSync(actualPath, 'utf-8')
    if (process.env.CORUM_UPDATE_GOLDEN) {
      fs.writeFileSync(path.join(goldenDir, key), normalizeYaml(actual))
      continue
    }
    assert.equal(normalizeYaml(actual), normalizeYaml(expected), `${key} content mismatch`)
  }
}

describe('corum import — basic fixture', () => {
  it('replaces opaque source lists, preserves omissions, and clears explicitly across reloads', async () => {
    const { graphDir, cleanup } = await setupGraphDir()
    try {
      const spec = path.join(graphDir, 'sources.corum.yaml')
      const document = parseYaml(fs.readFileSync(path.join(specsDir, 'basic.corum.yaml'), 'utf8'))
      const raw = document.edges[0]
      const sources = ['service:path#symbol', ' opaque : # id ', 'service:path#symbol']
      raw.provenance = { sources, extractedFrom: 'legacy' }
      const run = async () => {
        fs.writeFileSync(spec, stringifyYaml(document))
        const result = await runImport({ imports: [{ adapter: 'corum', spec }] }, makeRuntimeConfig(graphDir))
        assert.ok(!result.diagnostics.some(d => d.severity === 'error'), JSON.stringify(result.diagnostics))
        const graph = await loadGraph({ graphPath: graphDir })
        return graph.edgesByFrom.get(raw.from)!.find(e => e.to === raw.to && e.type === raw.type)!
      }
      const first = await run()
      assert.deepEqual(first.sources, sources)
      assert.equal(first.extractedFrom, 'legacy')
      assert.equal(first.corum?.ownership?.source, spec)
      raw.provenance = { sources: sources.slice(0, 2) }
      assert.deepEqual((await run()).sources, sources.slice(0, 2))
      delete raw.provenance
      assert.deepEqual((await run()).sources, sources.slice(0, 2))
      raw.provenance = { sources: [] }
      assert.deepEqual((await run()).sources, [])
      raw.provenance = { extractedFrom: 'legacy-only' }
      assert.deepEqual((await run()).sources, ['legacy-only'])
      raw.provenance = { sources: [42] }
      fs.writeFileSync(spec, stringifyYaml(document))
      const invalid = await runImport({ imports: [{ adapter: 'corum', spec }] }, makeRuntimeConfig(graphDir))
      assert.ok(invalid.diagnostics.some(d => d.severity === 'error' && d.message.includes('sources')))
    } finally {
      cleanup()
    }
  })

  it('keeps node sources apart from ownership through import, save/reload and re-import', async () => {
    const { graphDir, cleanup } = await setupGraphDir()
    try {
      const spec = path.join(graphDir, 'node-sources.corum.yaml')
      const document = parseYaml(fs.readFileSync(path.join(specsDir, 'basic.corum.yaml'), 'utf8'))
      const [nodeId] = Object.keys(document.nodes)
      const entry = document.nodes[nodeId]
      const sources = ['repo:src/A.cs#A.Do', ' opaque : # id ', 'repo:src/A.cs#A.Do']
      entry.provenance = { sources, extractedFrom: 'legacy' }
      const run = async () => {
        fs.writeFileSync(spec, stringifyYaml(document))
        const result = await runImport({ imports: [{ adapter: 'corum', spec }] }, makeRuntimeConfig(graphDir))
        assert.ok(!result.diagnostics.some(d => d.severity === 'error'), JSON.stringify(result.diagnostics))
        return (await loadGraph({ graphPath: graphDir })).nodesById.get(nodeId)!
      }
      const first = await run()
      assert.deepEqual(first.sources, sources)
      assert.ok(first.extractedFrom !== undefined && first.extractedFrom !== 'legacy', 'extractedFrom stays the importing spec path')
      const reloaded = await loadGraph({ graphPath: graphDir })
      await saveGraph(reloaded, { sourceGraphPath: graphDir, outputGraphPath: graphDir })
      assert.deepEqual((await loadGraph({ graphPath: graphDir })).nodesById.get(nodeId)!.sources, sources)
      assert.deepEqual((await run()).sources, sources)
      entry.provenance = { sources: sources.slice(0, 2) }
      assert.deepEqual((await run()).sources, sources.slice(0, 2))
      delete entry.provenance
      assert.deepEqual((await run()).sources, sources.slice(0, 2))
      entry.provenance = { sources: [] }
      assert.equal((await run()).sources, undefined)
      entry.provenance = { extractedFrom: 'legacy-only' }
      assert.deepEqual((await run()).sources, ['legacy-only'])
      entry.provenance = { sources: [42] }
      fs.writeFileSync(spec, stringifyYaml(document))
      const invalid = await runImport({ imports: [{ adapter: 'corum', spec }] }, makeRuntimeConfig(graphDir))
      assert.ok(invalid.diagnostics.some(d => d.severity === 'error' && d.message.includes('sources')))
    } finally {
      cleanup()
    }
  })

  it('keeps owned-child node sources across reload and re-import, and replaces them on an owner change', async () => {
    const { graphDir, cleanup } = await setupGraphDir()
    try {
      const childId = 'orders.DomainModel.OrderAggregate.operations.Place'
      const document = parseYaml(fs.readFileSync(path.join(specsDir, 'basic.corum.yaml'), 'utf8'))
      const entry = document.nodes[childId]
      assert.ok(entry)
      const specA = path.join(graphDir, 'child-a.corum.yaml')
      const specB = path.join(graphDir, 'child-b.corum.yaml')
      const run = async (spec: string) => {
        fs.writeFileSync(spec, stringifyYaml(document))
        const result = await runImport({ imports: [{ adapter: 'corum', spec }] }, makeRuntimeConfig(graphDir))
        assert.ok(!result.diagnostics.some(d => d.severity === 'error'), JSON.stringify(result.diagnostics))
        return (await loadGraph({ graphPath: graphDir })).nodesById.get(childId)!
      }
      const sources = ['repo:src/A.cs#A.Do', 'repo:src/A.cs#A.Do', 'repo:src/B.cs#B']
      entry.provenance = { sources }
      assert.deepEqual((await run(specA)).sources, sources)
      const reloaded = await loadGraph({ graphPath: graphDir })
      await saveGraph(reloaded, { sourceGraphPath: graphDir, outputGraphPath: graphDir })
      assert.deepEqual((await loadGraph({ graphPath: graphDir })).nodesById.get(childId)!.sources, sources)
      assert.deepEqual((await run(specA)).sources, sources)
      entry.provenance = { sources: ['repo:src/C.cs#C'] }
      assert.deepEqual((await run(specA)).sources, ['repo:src/C.cs#C'])
      delete entry.provenance
      assert.deepEqual((await run(specA)).sources, ['repo:src/C.cs#C'])
      entry.provenance = { sources: [] }
      assert.equal((await run(specA)).sources, undefined)
      // Owner change: a different import source takes the node over.
      entry.provenance = { sources: ['repo:src/D.cs#D'] }
      assert.deepEqual((await run(specA)).sources, ['repo:src/D.cs#D'])
      delete entry.provenance
      assert.deepEqual((await run(specB)).sources, undefined)
      entry.provenance = { sources: ['repo:src/E.cs#E'] }
      assert.deepEqual((await run(specB)).sources, ['repo:src/E.cs#E'])
    } finally {
      cleanup()
    }
  })

  it('persists edge notes and extraction sources through import and another save/load', async () => {
    const { graphDir, cleanup } = await setupGraphDir()
    try {
      const specPath = path.join(graphDir, 'evidence.corum.yaml')
      const document = parseYaml(fs.readFileSync(path.join(specsDir, 'basic.corum.yaml'), 'utf8'))
      const rawEdge = document.edges[0]
      rawEdge.notes = 'Copied by the publishing activity\nvia a child workflow'
      rawEdge.provenance = { extractedFrom: 'src/workflow.ts:42', derivation: 'inferred', derivedBy: 'extractor:workflow' }
      fs.writeFileSync(specPath, stringifyYaml(document))
      const result = await runImport({ imports: [{ adapter: 'corum', spec: specPath }] }, makeRuntimeConfig(graphDir))
      assert.ok(!result.diagnostics.some(d => d.severity === 'error'))
      const edgeId = rawEdge.from + '__' + rawEdge.type + '__' + rawEdge.to
      const check = (graph: Awaited<ReturnType<typeof loadGraph>>) => {
        const edge = graph.edgesByFrom.get(rawEdge.from)?.find(e => e.id === edgeId)
        assert.ok(edge)
        assert.equal(edge.notes, rawEdge.notes)
        assert.equal(edge.extractedFrom, 'src/workflow.ts:42')
        assert.equal(edge.state, 'implemented')
        assert.equal(edge.stability, 'unstable')
      }
      const imported = await loadGraph({ graphPath: graphDir })
      check(imported)
      await saveGraph(imported, { sourceGraphPath: graphDir, outputGraphPath: graphDir })
      check(await loadGraph({ graphPath: graphDir }))
    } finally {
      cleanup()
    }
  })

  it('persists supplied edge refreshes without applying omitted provenance defaults', async () => {
    const { graphDir, cleanup } = await setupGraphDir()
    try {
      const spec = path.join(graphDir, 'refresh.corum.yaml')
      const document = parseYaml(fs.readFileSync(path.join(specsDir, 'basic.corum.yaml'), 'utf8'))
      const raw = document.edges[0]
      raw.notes = 'first note'
      raw.provenance = { derivation: 'inferred', derivedBy: 'extractor:x', extractedFrom: 'src/controller.ts:10' }
      const id = raw.from + '__' + raw.type + '__' + raw.to
      const find = (graph: Awaited<ReturnType<typeof loadGraph>>) => graph.edgesByFrom.get(raw.from)!.find(e => e.id === id)!
      const run = async () => {
        fs.writeFileSync(spec, stringifyYaml(document))
        const result = await runImport({ imports: [{ adapter: 'corum', spec }] }, makeRuntimeConfig(graphDir))
        assert.ok(!result.diagnostics.some(d => d.severity === 'error'), JSON.stringify(result.diagnostics))
        return loadGraph({ graphPath: graphDir })
      }
      let graph = await run()
      find(graph).state = 'proposed'
      await saveGraph(graph, { sourceGraphPath: graphDir, outputGraphPath: graphDir })
      raw.notes = 'second note'
      raw.provenance = { extractedFrom: 'src/handler.ts:42' }
      graph = await run()
      const updated = find(graph)
      assert.equal(updated.notes, 'second note')
      assert.equal(updated.extractedFrom, 'src/handler.ts:42')
      assert.equal(updated.derivation, 'inferred')
      assert.equal(updated.derivedBy, 'extractor:x')
      assert.equal(updated.state, 'proposed')
      assert.equal(updated.corum?.ownership?.source, spec)
      assert.deepEqual(find(await run()), updated)
      delete raw.notes
      delete raw.provenance
      assert.deepEqual(find(await run()), updated)
      raw.provenance = { derivation: 'determined', derivedBy: 'extractor:y' }
      graph = await run()
      assert.equal(find(graph).derivation, 'determined')
      assert.equal(find(graph).derivedBy, 'extractor:y')
      document.edges = []
      assert.equal(find(await run()).state, 'removed')
      raw.notes = 'returned note'
      document.edges = [raw]
      graph = await run()
      assert.equal(find(graph).state, 'implemented')
      assert.equal(find(graph).notes, 'returned note')
      assert.equal(find(graph).extractedFrom, 'src/handler.ts:42')
    } finally {
      cleanup()
    }
  })

  it('removes and restores only source-owned edges across reloads', async () => {
    const { graphDir, cleanup } = await setupGraphDir()
    try {
      const spec = path.join(graphDir, 'ownership.corum.yaml')
      const document = parseYaml(fs.readFileSync(path.join(specsDir, 'basic.corum.yaml'), 'utf8'))
      const raw = document.edges[0]
      raw.type = 'maps-to'
      raw.from = 'orders.APIEndpoint.complete-order.schemas.order-response.fields.createdAt'
      raw.to = 'orders.ReadModel.order-detail.schemas.order-detail.fields.customerId'
      raw.provenance = { extractedFrom: 'src/workflow.ts:42' }
      const write = () => fs.writeFileSync(spec, stringifyYaml(document))
      const run = async (source = spec) => {
        const result = await runImport({ imports: [{ adapter: 'corum', spec: source }] }, makeRuntimeConfig(graphDir))
        assert.ok(!result.diagnostics.some(d => d.severity === 'error'), JSON.stringify(result.diagnostics))
        return loadGraph({ graphPath: graphDir })
      }
      const id = raw.from + '__' + raw.type + '__' + raw.to
      const find = (graph: Awaited<ReturnType<typeof loadGraph>>) => graph.edgesByFrom.get(raw.from)!.find(e => e.id === id)!
      write()
      let graph = await run()
      assert.equal(find(graph).corum?.ownership?.source, spec)
      assert.equal(find(graph).extractedFrom, 'src/workflow.ts:42')
      // Persist unowned and other-source relationships alongside this import's edge.
      const original = find(graph)
      const protectedEdges = [
        { ...original, type: 'calls', id: raw.from + '__calls__' + raw.to, corum: undefined },
        { ...original, type: 'reads', id: raw.from + '__reads__' + raw.to, corum: { ownership: { source: 'other.yaml' } } },
      ]
      graph.edgesByFrom.get(raw.from)!.push(...protectedEdges)
      graph.edgesByTo.get(raw.to)!.push(...protectedEdges)
      await saveGraph(graph, { sourceGraphPath: graphDir, outputGraphPath: graphDir })
      document.edges = []
      write()
      graph = await run(path.join(graphDir, 'redundant', '..', 'ownership.corum.yaml'))
      assert.equal(find(graph).state, 'removed')
      assert.ok(!getLinkedFields(graph, 'orders.APIEndpoint.complete-order').edges.some(e => e.id === id))
      assert.equal(graph.edgesByTo.get(raw.to)!.find(e => e.id === id)!.state, 'removed')
      for (const edge of protectedEdges) {
        assert.equal(graph.edgesByFrom.get(raw.from)!.find(e => e.id === edge.id)!.state, edge.state)
      }
      document.edges = [raw]
      write()
      graph = await run()
      assert.equal(find(graph).state, 'implemented')
      assert.ok(getLinkedFields(graph, 'orders.APIEndpoint.complete-order').edges.some(e => e.id === id))
      assert.equal(find(graph).extractedFrom, 'src/workflow.ts:42')
      assert.equal(find(graph).corum?.ownership?.source, spec)
    } finally {
      cleanup()
    }
  })

  it('imports nodes and produces edge from basic.corum.yaml', async () => {
    const { graphDir, cleanup } = await setupGraphDir()
    try {
      const config: ImportConfig = {
        imports: [{
          adapter: 'corum',
          spec: path.join(specsDir, 'basic.corum.yaml'),
        }],
      }
      const declaration = '# retained on import\nkind: journey\ndescription: Order journey\n'
      const declarationPath = path.join(graphDir, 'nodes/orders/namespace.yaml')
      fs.writeFileSync(declarationPath, declaration)
      const runtimeConfig = makeRuntimeConfig(graphDir)
      const result = await runImport(config, runtimeConfig)

      assert.ok(!result.diagnostics.some(d => d.severity === 'error'), `unexpected errors: ${JSON.stringify(result.diagnostics.filter(d => d.severity === 'error'))}`)
      assert.ok(result.diagnostics.some(d => d.severity === 'warning' && d.message.includes('unresolved-field-type')))
      assert.ok(fs.existsSync(path.join(graphDir, 'nodes/orders/DomainEvents/OrderPlacedDomainEvent.yaml')))
      assert.ok(fs.existsSync(path.join(graphDir, 'nodes/orders/DomainModels/OrderAggregate.yaml')))

      assert.equal(fs.readFileSync(declarationPath, 'utf8'), declaration)
      assert.equal(getNamespaces(await loadGraph({ graphPath: graphDir })).get('orders')?.kind, 'journey')
      const imported = await loadGraph({ graphPath: graphDir })
      const event = imported.nodesById.get('orders.DomainEvent.OrderPlacedDomainEvent')!
      assert.equal(event.properties.payload, 'OrderPlacedDomainEvent')
      assert.ok(imported.nodesById.has('orders.DomainEvent.OrderPlacedDomainEvent.schemas.OrderPlacedDomainEvent.fields.OrderId'))
      assert.equal(event.properties.schema, undefined)
      assert.ok(!imported.diagnostics.some(d => d.message.includes("unknown property 'schema'") && d.message.includes('DomainEvent')))
      assertMatchesExpected(graphDir, 'basic')
    } finally {
      cleanup()
    }
  })

  it('strips transient x-aka from persisted nodes when no deduplication is configured', async () => {
    const { graphDir, cleanup } = await setupGraphDir()
    const specPath = path.join(graphDir, 'aka.corum.yaml')
    fs.writeFileSync(specPath, `corum: '1.0'
nodes:
  orders.DomainEvent.AkaEvent:
    type: DomainEvent
    x-aka: [LegacyName]
`)
    try {
      const config: ImportConfig = { imports: [{ adapter: 'corum', spec: specPath }] }
      await runImport(config, makeRuntimeConfig(graphDir))
      const graph = await loadGraph({ graphPath: graphDir })
      const node = graph.nodesById.get('orders.DomainEvent.AkaEvent')
      assert.ok(node, 'node imported')
      assert.ok(!('x-aka' in node.properties), 'x-aka must not be persisted')
    } finally {
      cleanup()
    }
  })

  it('inlines single-cluster edge-only schemas and skips unused schemas', async () => {
    const { graphDir, cleanup } = await setupGraphDir()
    const specPath = path.join(graphDir, 'unresolved.corum.yaml')
    fs.writeFileSync(specPath, `corum: '1.0'
nodes:
  _.DomainEvent.OrderPlaced:
    type: DomainEvent
components:
  schemas:
    workers.ReactToPersonCreatedCommand:
      type: object
      properties:
        PersonId:
          type: string
          format: uuid
    NeverUsed:
      type: object
      properties:
        Ignored:
          type: string
edges:
  - type: reads
    from: _.DomainEvent.OrderPlaced
    to: '#/components/schemas/workers.ReactToPersonCreatedCommand'
`)

    try {
      const config: ImportConfig = {
        imports: [{
          adapter: 'corum',
          spec: specPath,
        }],
      }
      const runtimeConfig = makeRuntimeConfig(graphDir)
      const result = await runImport(config, runtimeConfig)

      assert.ok(!result.diagnostics.some(d => d.severity === 'error'), `unexpected errors: ${JSON.stringify(result.diagnostics.filter(d => d.severity === 'error'))}`)
      assert.ok(fs.existsSync(path.join(graphDir, 'nodes', '_unresolved', 'DomainEvents', 'OrderPlaced.yaml')))
      assert.ok(fs.existsSync(path.join(graphDir, 'nodes', '_unresolved', 'DomainEvents', 'OrderPlaced.yaml')))

      const rootYaml = fs.readFileSync(path.join(graphDir, 'nodes', '_unresolved', 'DomainEvents', 'OrderPlaced.yaml'), 'utf-8')
      assert.match(rootYaml, /schemas:\n\s+ReactToPersonCreatedCommand:/)
      assert.ok(!fs.existsSync(path.join(graphDir, 'nodes', 'workers', 'Schemas', 'ReactToPersonCreatedCommand.yaml')))
      assert.ok(!fs.existsSync(path.join(graphDir, 'nodes', '_unresolved', 'Schemas', 'NeverUsed.yaml')))
      assert.ok(result.diagnostics.some(d => d.severity === 'warning' && d.message.includes('Skipping unused schema') && d.message.includes('NeverUsed')))
    } finally {
      cleanup()
    }
  })
})

describe('corum import — pack edge vocabulary', () => {
  it('persists custom edges, skips unknown types, and retains endpoint lint constraints', async () => {
    const { graphDir, cleanup } = await setupGraphDir()
    try {
      const packDir = path.join(graphDir, 'custom-pack')
      fs.mkdirSync(path.join(packDir, 'templates'), { recursive: true })
      fs.writeFileSync(path.join(packDir, 'pack.yaml'), 'name: custom\nversion: "1.0.0"\nrequires: [core]\ntemplates: [Worker]\n')
      fs.writeFileSync(path.join(packDir, 'edge-types.yaml'), 'edge-types:\n  updates:\n    category: semantic\n')
      fs.writeFileSync(path.join(packDir, 'templates/Worker.yaml'), 'name: Worker\ninfo:\n  version: "1.0.0"\nedge-types:\n  incoming: [updates]\n  outgoing: [updates]\n')
      const graphYamlPath = path.join(graphDir, 'graph.yaml')
      const graphYaml = parseYaml(fs.readFileSync(graphYamlPath, 'utf8'))
      graphYaml.templatePacks.push({ name: 'custom', path: './custom-pack' })
      fs.writeFileSync(graphYamlPath, stringifyYaml(graphYaml))
      const specPath = path.join(graphDir, 'custom.corum.yaml')
      fs.writeFileSync(specPath, stringifyYaml({
        corum: '1.0',
        nodes: {
          'custom.Worker.source': { type: 'Worker' },
          'custom.Worker.target': { type: 'Worker' },
          'custom.ReadModel.target': { type: 'ReadModel' },
        },
        edges: [
          { type: 'updates', from: 'custom.Worker.source', to: 'custom.Worker.target' },
          { type: 'updates', from: 'custom.Worker.source', to: 'custom.ReadModel.target' },
          { type: 'undeclared', from: 'custom.Worker.source', to: 'custom.Worker.target' },
        ],
      }))
      const result = await runImport({ imports: [{ adapter: 'corum', spec: specPath }] }, makeRuntimeConfig(graphDir))
      assert.ok(!result.diagnostics.some(d => d.severity === 'error'), JSON.stringify(result.diagnostics))
      assert.ok(!result.diagnostics.some(d => d.message.includes("Unknown edge type 'updates'")))
      assert.ok(result.diagnostics.some(d => d.severity === 'warning' && d.message.includes("Unknown edge type 'undeclared'")))
      const graph = await loadGraph({ graphPath: graphDir })
      const edges = graph.edgesByFrom.get('custom.Worker.source') ?? []
      assert.equal(edges.filter(e => e.type === 'updates').length, 2)
      assert.ok(!edges.some(e => e.type === 'undeclared'))
      assert.ok(!graph.diagnostics.some(d => d.nodeId === 'custom.Worker.target' && d.message.includes('updates')))
      assert.ok(graph.diagnostics.some(d => d.nodeId === 'custom.ReadModel.target' && d.message.includes("edge type 'updates' is not declared as incoming")))
    } finally {
      cleanup()
    }
  })
})

describe('edge type schema contracts', () => {
  it('allows pack names while enforcing the edge name grammar in both schemas', () => {
    const interchange = parseYaml(fs.readFileSync(path.join(repoRoot, '.corum/packs/extract/interchange.schema.yaml'), 'utf8'))
    const template = parseYaml(fs.readFileSync(path.join(repoRoot, '.corum/packs/core/template.schema.yaml'), 'utf8'))
    for (const schema of [interchange.properties.edges.items.properties.type, template.$defs.EdgeType]) {
      assert.equal(schema.type, 'string')
      assert.equal(schema.enum, undefined)
      const pattern = new RegExp(schema.pattern)
      for (const name of ['updates', 'custom-edge2', 'calls']) assert.ok(pattern.test(name), name)
      for (const name of ['', 'Updates', 'has_field', 'two.words', '1edge']) assert.ok(!pattern.test(name), name)
    }
  })
})

describe('corum import — deduplicated field references', () => {
  it('warns and drops unmatched fields while persisting exact primary field redirects', async () => {
    const { graphDir, cleanup } = await setupGraphDir()
    try {
      const openapiPath = path.join(graphDir, 'address.openapi.json')
      const corumPath = path.join(graphDir, 'address.corum.yaml')
      const address = { type: 'object', properties: { line1: { type: 'string' }, postcode: { type: 'string' } } }
      fs.writeFileSync(openapiPath, JSON.stringify({
        openapi: '3.0.3', info: { title: 'Orders', version: '1' },
        components: { schemas: { Address: address } },
        paths: Object.fromEntries(['create', 'update'].map(name => ['/orders/' + name, {
          post: { operationId: name, requestBody: { content: { 'application/json': { schema: { $ref: '#/components/schemas/Address' } } } }, responses: {} },
        }])),
      }))
      const target = 'orders.Command.CreateOrderCommand.schemas.CreateOrderCommand.fields.Postcode'
      const sources = ['postcode', 'Line1', 'InternalNote'].map(name => 'orders.Schema.AddressDto.fields.' + name)
      fs.writeFileSync(corumPath, stringifyYaml({
        corum: '1.0', info: { title: 'Orders', packs: ['domain', 'rest'] },
        nodes: {
          'orders.Schema.AddressDto': { type: 'Schema', 'x-aka': ['Address'], schema: { $ref: '#/components/schemas/AddressDto' } },
          'orders.Command.CreateOrderCommand': { type: 'Command', schema: { $ref: '#/components/schemas/CreateOrderCommand' } },
        },
        components: { schemas: {
          AddressDto: { type: 'object', properties: { Line1: { type: 'string' }, postcode: { type: 'string' }, InternalNote: { type: 'string' } } },
          CreateOrderCommand: { type: 'object', properties: { Postcode: { type: 'string' } } },
        } },
        edges: [
          ...sources.map(from => ({ type: 'derived-from', from, to: target })),
          { type: 'maps-to', from: '#/components/schemas/AddressDto/properties/postcode', to: target },
        ],
      }))
      const result = await runImport({
        deduplication: [{ primary: 'openapi', secondary: 'corum' }],
        imports: [
          { adapter: 'openapi', spec: openapiPath, componentMapping: { strategy: 'hardcoded', component: 'orders' } },
          { adapter: 'corum', spec: corumPath },
        ],
      }, makeRuntimeConfig(graphDir))
      assert.ok(!result.diagnostics.some(d => d.severity === 'error'), JSON.stringify(result.diagnostics))
      assert.equal(result.diagnostics.filter(d => d.message.includes('Deduplication dropped edge')).length, 2)
      for (const source of sources.slice(1)) {
        assert.ok(result.diagnostics.some(d => d.severity === 'warning' && d.message.includes(source) && d.message.includes('derived-from')))
      }
      const graph = await loadGraph({ graphPath: graphDir })
      assert.ok(!graph.nodesById.has('orders.Schema.AddressDto'))
      const edges = [...graph.edgesByFrom.values()].flat()
      for (const type of ['derived-from', 'maps-to']) {
        assert.ok(edges.some(e => e.type === type && e.from === 'orders.Schema.Address.fields.postcode' && e.to === target))
      }
      for (const edge of edges) {
        assert.ok(graph.nodesById.has(edge.from), edge.id)
        assert.ok(graph.nodesById.has(edge.to), edge.id)
      }
      assert.ok(!graph.diagnostics.some(d => d.message.includes('unresolved node')))
    } finally {
      cleanup()
    }
  })
})

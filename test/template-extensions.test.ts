import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadPacks } from '../src/loader/pack-loader.js'
import { loadEdgeTypes } from '../src/loader/edge-type-loader.js'
import { applyTemplateExtensions } from '../src/loader/template-extension-loader.js'
import { loadGraph } from '../src/loader/index.js'
import { getEdgeTypeConstraints } from '../src/graph/roles.js'
import { FileGraphSource } from '../src/source/file-source.js'
import { LoadError } from '../src/schema/index.js'
import type { Diagnostic } from '../src/schema/index.js'
import type { ContentMap } from '../src/source/index.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const repoRoot = path.resolve(__dirname, '..', '..')
const packsDir = path.join(repoRoot, '.corum/packs')

function readPack(dir: string, prefix: string, into: ContentMap): void {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) readPack(full, prefix + '/' + entry.name, into)
    else into.set(prefix + '/' + entry.name, fs.readFileSync(full, 'utf8'))
  }
}

function content(packs: string[], extensions: Record<string, string> = {}): ContentMap {
  const map: ContentMap = new Map()
  for (const p of packs) readPack(path.join(packsDir, p), p, map)
  for (const [pack, yaml] of Object.entries(extensions)) map.set(pack + '/template-extensions.yaml', yaml)
  return map
}

function apply(map: ContentMap) {
  const diagnostics: Diagnostic[] = []
  const templates = loadPacks(map, diagnostics)
  const edgeTypes = loadEdgeTypes(map, diagnostics)
  applyTemplateExtensions(map, templates, edgeTypes, diagnostics)
  return { templates, diagnostics }
}

const BASE = ['core', 'domain', 'handlers']
const WRITES = 'Handler:\n  edge-types:\n    outgoing: [writes]\n'

describe('template extensions', () => {
  it('adds writes to Handler and its subtypes, with provenance', () => {
    const { templates, diagnostics } = apply(content(BASE, { mine: WRITES }))
    assert.deepEqual(diagnostics, [])
    for (const name of ['Handler', 'CommandHandler', 'EventHandler']) {
      assert.ok(getEdgeTypeConstraints(templates, name)?.outgoing?.includes('writes'), name)
    }
    assert.deepEqual(templates.get('Handler')!.edgeTypeExtensions, { outgoing: { writes: ['mine'] } })
  })

  it('leaves behaviour unchanged without an extension', () => {
    const { templates } = apply(content(BASE))
    assert.equal(getEdgeTypeConstraints(templates, 'CommandHandler')?.outgoing?.includes('writes'), false)
    assert.equal(templates.get('Handler')!.edgeTypeExtensions, undefined)
  })

  it('does not shadow an inherited block when extending a subtype', () => {
    const { templates, diagnostics } = apply(content(BASE, { mine: 'CommandHandler:\n  edge-types:\n    outgoing: [writes]\n' }))
    assert.deepEqual(diagnostics, [])
    assert.deepEqual(getEdgeTypeConstraints(templates, 'CommandHandler')?.outgoing, ['calls', 'reads', 'triggers', 'produces', 'writes'])
    assert.equal(getEdgeTypeConstraints(templates, 'EventHandler')?.outgoing?.includes('writes'), false)
  })

  it('does not reach a subtype that declares its own block', () => {
    const map = content(BASE, { mine: WRITES })
    map.set('handlers/templates/CommandHandler.yaml', (map.get('handlers/templates/CommandHandler.yaml') ?? '') + '\nedge-types:\n  outgoing: [calls]\n')
    const { templates } = apply(map)
    assert.deepEqual(getEdgeTypeConstraints(templates, 'CommandHandler')?.outgoing, ['calls'])
  })

  it('is idempotent and lists every contributing pack', () => {
    const { templates, diagnostics } = apply(content(BASE, {
      a: 'Handler:\n  edge-types:\n    outgoing: [writes, writes, calls]\n',
      b: WRITES,
    }))
    assert.deepEqual(diagnostics, [])
    const outgoing = getEdgeTypeConstraints(templates, 'Handler')!.outgoing!
    assert.equal(outgoing.filter(t => t === 'writes').length, 1)
    assert.equal(outgoing.filter(t => t === 'calls').length, 1)
    assert.deepEqual(templates.get('Handler')!.edgeTypeExtensions!.outgoing!.writes, ['a', 'b'])
  })

  const cases: Array<[string, string]> = [
    ['unknown target', 'Nope:\n  edge-types:\n    outgoing: [writes]\n'],
    ['unknown edge type', 'Handler:\n  edge-types:\n    outgoing: [nonsense]\n'],
    ['hidden edge type', 'Handler:\n  edge-types:\n    outgoing: [renamed-from]\n'],
    ['unsupported key', 'Handler:\n  ui:\n    icon: x\n'],
    ['unsupported edge-types key', 'Handler:\n  edge-types:\n    sideways: [writes]\n'],
    ['non-string entry', 'Handler:\n  edge-types:\n    outgoing: [1]\n'],
    ['empty entry', 'Handler:\n  edge-types:\n    outgoing: [""]\n'],
    ['non-list direction', 'Handler:\n  edge-types:\n    outgoing: writes\n'],
    ['non-map file', '- Handler\n'],
    ['bad yaml', 'Handler: [\n'],
  ]
  for (const [name, yaml] of cases) {
    it('reports an error for ' + name, () => {
      const { diagnostics } = apply(content(BASE, { mine: yaml }))
      assert.ok(diagnostics.some(d => d.severity === 'error' && d.file === 'mine/template-extensions.yaml'), name)
    })
  }

  it('throws in strict mode and applies extensions through loadGraph', async () => {
    const source = new FileGraphSource({ graphDir: path.join(repoRoot, 'fixtures/handlers-graph') })
    const good = content(BASE, { mine: WRITES })
    source.loadPackContent = async () => good
    const graph = await loadGraph({ source })
    assert.deepEqual(graph.diagnostics.filter(d => d.severity === 'error'), [])
    assert.ok(getEdgeTypeConstraints(graph.templates, 'CommandHandler')?.outgoing?.includes('writes'))

    const bad = content(BASE, { mine: 'Nope:\n  edge-types:\n    outgoing: [writes]\n' })
    source.loadPackContent = async () => bad
    await assert.rejects(loadGraph({ source }), LoadError)
  })

  it('ships a tested example pack', () => {
    const map = content(BASE)
    readPack(path.join(repoRoot, 'fixtures/handlers-writes-pack'), 'handlers-writes', map)
    const { templates, diagnostics } = apply(map)
    assert.deepEqual(diagnostics, [])
    assert.ok(getEdgeTypeConstraints(templates, 'CommandHandler')?.outgoing?.includes('writes'))
  })
})

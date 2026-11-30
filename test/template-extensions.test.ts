import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadPacks } from '../src/loader/pack-loader.js'
import { loadEdgeTypes } from '../src/loader/edge-type-loader.js'
import { applyTemplateExtensions } from '../src/loader/template-extension-loader.js'
import { loadGraph } from '../src/loader/index.js'
import { createMcpHandlers } from '../src/mcp/index.js'
import { startWebServer } from '../src/web/server.js'
import { installPackFiles } from '../src/pack/installer.js'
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

  it('gives the same result whatever order extensions are applied in', () => {
    const files: Array<[string, string]> = [
      ['a', 'CommandHandler:\n  edge-types:\n    outgoing: [implements]\n'],
      ['b', WRITES],
      ['c', 'CommandHandler:\n  edge-types:\n    outgoing: [maps-to]\n    incoming: [writes]\n'],
    ]
    const results: string[] = []
    for (const order of [[0, 1, 2], [2, 1, 0], [1, 2, 0], [0, 2, 1]]) {
      const map = content(BASE)
      for (const i of order) map.set(files[i][0] + '/template-extensions.yaml', files[i][1])
      const { templates, diagnostics } = apply(map)
      assert.deepEqual(diagnostics, [])
      results.push(JSON.stringify({
        ch: templates.get('CommandHandler')!['edge-types'],
        chProv: templates.get('CommandHandler')!.edgeTypeExtensions,
        h: templates.get('Handler')!['edge-types'],
      }))
      assert.ok(getEdgeTypeConstraints(templates, 'CommandHandler')!.outgoing!.includes('writes'))
    }
    assert.equal(new Set(results).size, 1)
  })

  it('applies subtype-before-base keys in one file the same way', () => {
    const { templates } = apply(content(BASE, {
      mine: 'CommandHandler:\n  edge-types:\n    outgoing: [implements]\nHandler:\n  edge-types:\n    outgoing: [writes]\n',
    }))
    const outgoing = getEdgeTypeConstraints(templates, 'CommandHandler')!.outgoing!
    assert.ok(outgoing.includes('writes') && outgoing.includes('implements'))
  })
})

describe('template extensions: end to end', () => {
  function makeGraphDir(): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'corum-ext-'))
    const packs = ['core', 'domain', 'handlers', 'messaging'].map(p =>
      '  - name: ' + p + '\n    path: ' + path.join(packsDir, p)).join('\n')
    fs.writeFileSync(path.join(dir, 'graph.yaml'),
      'schemaVersion: "1"\ntemplatePacks:\n' + packs + '\n  - name: handlers-writes\n    path: ' +
      path.join(dir, 'ext-pack') + '\n')
    fs.mkdirSync(path.join(dir, 'nodes'))
    const meta = 'schemaVersion: "1"\nmetadata:\n  component: orders\n  state: proposed\n  stability: unstable\n  lastModifiedAt: "2026-01-01"\n'
    fs.writeFileSync(path.join(dir, 'nodes/handler.yaml'),
      'id: orders.CommandHandler.place\ntemplate: CommandHandler\n' + meta + 'properties:\n  description: Places an order\n')
    fs.writeFileSync(path.join(dir, 'nodes/rm.yaml'),
      'id: orders.ReadModel.summary\ntemplate: ReadModel\n' + meta + 'properties:\n  description: Summary\n')
    fs.mkdirSync(path.join(dir, 'edges'))
    fs.writeFileSync(path.join(dir, 'edges/e.yaml'),
      'edges:\n  - from: orders.CommandHandler.place\n    to: orders.ReadModel.summary\n    type: writes\n    state: proposed\n    stability: unstable\n')
    return dir
  }

  const warning = /edge type 'writes' is not declared as outgoing or supported by template 'CommandHandler'/

  it('lints CommandHandler --writes--> ReadModel clean with the example pack, and warns without it', async () => {
    const dir = makeGraphDir()
    try {
      fs.mkdirSync(path.join(dir, 'ext-pack'))
      const without = await loadGraph({ graphPath: dir, strict: false })
      assert.ok(without.diagnostics.some(d => warning.test(d.message)), 'expected the warning without the pack')

      fs.cpSync(path.join(repoRoot, 'fixtures/handlers-writes-pack'), path.join(dir, 'ext-pack'), { recursive: true })
      const withPack = await loadGraph({ graphPath: dir, strict: false })
      assert.deepEqual(withPack.diagnostics.filter(d => d.message.includes('writes')), [])
      assert.equal(withPack.diagnostics.filter(d => d.severity === 'error').length, 0)
      assert.ok(withPack.edgesByFrom.get('orders.CommandHandler.place')?.some(e => e.type === 'writes'))

      const handlers = createMcpHandlers(withPack)
      const tpl = JSON.parse((await handlers.get_template({ name: 'Handler', format: 'json' })).content[0].text)
      assert.deepEqual(tpl.edgeTypeExtensions, { outgoing: { writes: ['ext-pack'] } })

      const handle = await startWebServer(withPack, { port: 0 })
      try {
        const res = await fetch('http://localhost:' + handle.port + '/api/templates')
        const body = await res.json() as Array<{ name: string; edgeTypeExtensions?: unknown; edgeTypes?: { outgoing?: string[] } }>
        const handler = body.find(t => t.name === 'Handler')!
        assert.deepEqual(handler.edgeTypeExtensions, { outgoing: { writes: ['ext-pack'] } })
        assert.ok(handler.edgeTypes?.outgoing?.includes('writes'))
      } finally {
        await handle.close()
      }
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it('installs the example pack with corum pack install --path and applies it', async () => {
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'corum-ext-cli-'))
    try {
      fs.mkdirSync(path.join(cwd, '.corum/graph'), { recursive: true })
      fs.writeFileSync(path.join(cwd, '.corum/graph/graph.yaml'),
        'schemaVersion: "1"\ntemplatePacks:\n' +
        ['core', 'domain', 'handlers'].map(p => '  - name: ' + p + '\n    path: ' + path.join(packsDir, p)).join('\n') + '\n')
      const result = spawnSync(process.execPath, [
        path.join(repoRoot, 'dist/src/bin/corum.js'), 'pack', 'install', 'handlers-writes',
        '--path', path.join(repoRoot, 'fixtures/handlers-writes-pack'),
      ], { cwd, encoding: 'utf8' })
      assert.equal(result.status, 0, result.stderr)
      assert.ok(fs.existsSync(path.join(cwd, '.corum/packs/handlers-writes/template-extensions.yaml')))
      const graph = await loadGraph({ graphPath: path.join(cwd, '.corum/graph'), strict: false })
      assert.ok(getEdgeTypeConstraints(graph.templates, 'CommandHandler')?.outgoing?.includes('writes'))
    } finally {
      fs.rmSync(cwd, { recursive: true, force: true })
    }
  })

  it('fetches template-extensions.yaml on remote install only when listed in files', async () => {
    const base = 'https://example.test/packs/mine'
    const extYaml = WRITES
    const fetchFn = (async (url: string | URL | Request) => {
      const key = url.toString()
      const body: Record<string, string> = {
        [base + '/pack.yaml']: String(fetchedPackYaml),
        [base + '/template-extensions.yaml']: extYaml,
      }
      if (body[key] === undefined) return { ok: false, status: 404, statusText: 'Not Found' } as unknown as Response
      return { ok: true, text: async () => body[key] } as unknown as Response
    }) as typeof fetch
    let fetchedPackYaml = 'name: mine\nversion: "1.0.0"\ntemplates: []\nfiles:\n  - template-extensions.yaml\n'
    for (const listed of [true, false]) {
      fetchedPackYaml = 'name: mine\nversion: "1.0.0"\ntemplates: []\n' + (listed ? 'files:\n  - template-extensions.yaml\n' : '')
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'corum-ext-remote-'))
      try {
        await installPackFiles(base, path.join(dir, 'mine'), fetchFn)
        assert.equal(fs.existsSync(path.join(dir, 'mine/template-extensions.yaml')), listed)
      } finally {
        fs.rmSync(dir, { recursive: true, force: true })
      }
    }
  })
})

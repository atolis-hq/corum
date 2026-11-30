import { parse as parseYaml } from 'yaml'
import type { ContentMap } from '../source/index.js'
import type { Diagnostic, EdgeTypeDef, Template } from '../schema/index.js'
import { listYamlKeys, readYaml } from '../source/content-utils.js'
import { getEdgeTypeConstraints } from '../graph/roles.js'

const DIRECTIONS = ['outgoing', 'incoming', 'supports'] as const
type Direction = typeof DIRECTIONS[number]

/**
 * Apply `template-extensions.yaml` files from packs. Extensions only add edge
 * types to templates (possibly defined in other packs). They are merged into the
 * target's `edge-types` block and recorded in `edgeTypeExtensions` for provenance.
 * Must run after templates and the edge type vocabulary are loaded.
 */
export function applyTemplateExtensions(
  packContent: ContentMap,
  templates: Map<string, Template>,
  edgeTypes: Map<string, EdgeTypeDef>,
  diagnostics: Diagnostic[],
): void {
  const additions: Addition[] = []
  const keys = listYamlKeys(packContent, '').filter(key => key.endsWith('/template-extensions.yaml'))
  for (const key of keys) {
    const pack = key.slice(0, key.length - '/template-extensions.yaml'.length).split('/').pop() ?? key
    const error = (message: string): void => {
      diagnostics.push({ severity: 'error', file: key, message })
    }

    let raw: unknown
    try {
      raw = parseYaml(readYaml(packContent, key))
    } catch (err) {
      error(`failed to parse YAML: ${err}`)
      continue
    }
    if (raw === null || raw === undefined) continue
    if (typeof raw !== 'object' || Array.isArray(raw)) {
      error('template-extensions.yaml must be a map of template name to extensions')
      continue
    }

    for (const [target, specRaw] of Object.entries(raw as Record<string, unknown>)) {
      const template = target === 'base' ? undefined : templates.get(target)
      if (!template) {
        error(`template extension target '${target}' is not a template in the installed packs`)
        continue
      }
      if (typeof specRaw !== 'object' || specRaw === null || Array.isArray(specRaw)) {
        error(`template extension for '${target}' must be a map`)
        continue
      }
      const spec = specRaw as Record<string, unknown>
      for (const k of Object.keys(spec)) {
        if (k !== 'edge-types') {
          error(`template extension for '${target}' has unsupported key '${k}': only 'edge-types' can be extended`)
        }
      }
      const sectionRaw = spec['edge-types']
      if (typeof sectionRaw !== 'object' || sectionRaw === null || Array.isArray(sectionRaw)) {
        if (!('edge-types' in spec) || sectionRaw !== undefined) {
          error(`template extension for '${target}' must declare an 'edge-types' map`)
        }
        continue
      }
      const section = sectionRaw as Record<string, unknown>
      for (const k of Object.keys(section)) {
        if (!(DIRECTIONS as readonly string[]).includes(k)) {
          error(`template extension for '${target}' has unsupported edge-types key '${k}': expected outgoing, incoming or supports`)
        }
      }

      for (const dir of DIRECTIONS) {
        const list = section[dir]
        if (list === undefined) continue
        if (!Array.isArray(list)) {
          error(`template extension for '${target}': '${dir}' must be a list of edge type names`)
          continue
        }
        for (const entry of list) {
          if (typeof entry !== 'string' || entry.trim() === '') {
            error(`template extension for '${target}': '${dir}' entries must be non-empty strings`)
            continue
          }
          const def = edgeTypes.get(entry)
          if (!def) {
            error(`template extension for '${target}': edge type '${entry}' is not declared by any installed pack`)
            continue
          }
          if (def.hidden) {
            error(`template extension for '${target}': hidden edge type '${entry}' cannot be added to a template`)
            continue
          }
          additions.push({ template, dir, entry, pack })
        }
      }
    }
  }

  // Apply in a fixed order, independent of file order: ancestors before
  // descendants (so a subtype that copies an inherited block sees every base
  // extension), then by template, direction, pack and entry.
  const depth = new Map<string, number>()
  for (const t of templates.values()) depth.set(t.name, extendsDepth(templates, t.name))
  additions.sort((a, b) =>
    (depth.get(a.template.name) ?? 0) - (depth.get(b.template.name) ?? 0) ||
    a.template.name.localeCompare(b.template.name) ||
    a.dir.localeCompare(b.dir) ||
    a.pack.localeCompare(b.pack) ||
    a.entry.localeCompare(b.entry))
  for (const { template, dir, entry, pack } of additions) addEntry(templates, template, dir, entry, pack)
}

interface Addition { template: Template; dir: Direction; entry: string; pack: string }

function extendsDepth(templates: Map<string, Template>, name: string): number {
  const seen = new Set<string>()
  let n = 0
  let current = templates.get(name)
  while (current?.extends && !seen.has(current.name)) {
    seen.add(current.name)
    n++
    current = templates.get(current.extends)
  }
  return n
}

function addEntry(
  templates: Map<string, Template>,
  template: Template,
  dir: Direction,
  entry: string,
  pack: string,
): void {
  if (!template['edge-types']) {
    // Seed from the inherited block so adding our own block does not shadow it.
    const inherited = getEdgeTypeConstraints(templates, template.name)
    const seeded: Record<string, string[]> = {}
    for (const [k, v] of Object.entries(inherited ?? {})) seeded[k] = [...(v as string[])]
    template['edge-types'] = seeded
  }
  const block = template['edge-types'] as Record<string, string[] | undefined>
  const list = block[dir] ?? (block[dir] = [])
  if (!list.includes(entry)) list.push(entry)

  const prov = (template.edgeTypeExtensions ??= {})
  const byType = (prov[dir] ??= {})
  const packs = (byType[entry] ??= [])
  if (!packs.includes(pack)) packs.push(pack)
}

/* Branch-local pack metadata, refreshed by the host together with graph data. */
let templates = new Map()
let edgeTypes = new Map()

export function setGraphMetadata(templateDefs, edgeDefs) {
  templates = new Map((templateDefs ?? []).map(def => [def.name, def]))
  edgeTypes = new Map((edgeDefs ?? []).map(def => [def.name, def]))
}

export function templateRole(name) {
  const seen = new Set()
  while (name && !seen.has(name)) {
    seen.add(name)
    const def = templates.get(name)
    if (def?.role) return def.role
    name = def?.extends
  }
}

export function edgeDefinition(name) { return edgeTypes.get(name) }

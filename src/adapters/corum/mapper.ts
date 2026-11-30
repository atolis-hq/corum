import { edgeSourceFields, type Diagnostic, type Edge, type EdgeType, type EdgeTypeDef, type Node, type Template } from '../../schema/index.js'
import { getTemplateSchema } from '../../loader/template-props.js'
import type { CorumInterchangeDocument, CorumInterchangeEdge, CorumInterchangeProvenance } from './parser.js'
import { CORE_EDGE_TYPE_MAP } from '../../loader/constants.js'
import { shapeDriftDiagnostic } from '../shared/schema-reuse.js'
import type { DeferredRef, SourceId } from '../index.js'

const UNRESOLVED_COMPONENT = '_unresolved'

export interface MapResult {
  nodes: Node[]
  edges: Edge[]
  diagnostics: Diagnostic[]
  sourceIds?: SourceId[]
  deferredRefs?: DeferredRef[]
}

type SchemaUsage = {
  rootsBySchema: Map<string, Set<string>>
  directEdgeSchemas: Set<string>
}

type SchemaOwnership =
  | { kind: 'inline'; rootNodeId: string; component: string }
  | { kind: 'shared'; component: string }
  | { kind: 'unused' }
  | { kind: 'unresolved' }

export function mapDocument(
  document: CorumInterchangeDocument,
  specPath: string,
  existingSchemas: Map<string, Set<string>> = new Map(),
  edgeTypes: ReadonlyMap<string, EdgeTypeDef> = CORE_EDGE_TYPE_MAP,
  templates: ReadonlyMap<string, Template> = new Map(),
  nodeRefs: NodeRefResolver = { ids: new Set(), aliases: new Map() },
): MapResult {
  activeNodeRefs = nodeRefs
  activeDeferred = []
  try {
    const result = mapDocumentInner(document, specPath, existingSchemas, edgeTypes, templates)
    return { ...result, deferredRefs: activeDeferred }
  } finally {
    activeNodeRefs = undefined
    activeDeferred = undefined
  }
}

/**
 * Target-graph and earlier successful import-entry nodes a field `$ref` may point at by bare node ID.
 * `ids` holds current non-removed node IDs; `aliases` maps retired IDs to the
 * node they were renamed to.
 */
export interface NodeRefResolver {
  ids: ReadonlySet<string>
  aliases: ReadonlyMap<string, string>
}

// mapDocument is synchronous; this avoids threading the resolver through every helper.
let activeNodeRefs: NodeRefResolver | undefined
let activeDeferred: DeferredRef[] | undefined

function resolveNodeRef(ref: string, ownerId: string, specPath: string, diagnostics: Diagnostic[]): string | undefined {
  const refs = activeNodeRefs
  if (refs?.ids.has(ref)) return ref
  const aliased = refs?.aliases.get(ref)
  if (aliased !== undefined && refs?.ids.has(aliased)) return aliased
  const message = `Field '${ownerId}' references '${ref}', which is not an existing node in the target graph; falling back to type string`
  diagnostics.push({ severity: 'warning', file: specPath, message })
  // The node keeps its type-string fallback. The import runner retries once
  // every adapter has run (source IDs, ID maps) and drops this warning if the
  // reference resolves then.
  activeDeferred?.push({ nodeId: ownerId, ref, owner: ownerId, file: specPath, message })
  return undefined
}

function mapDocumentInner(
  document: CorumInterchangeDocument,
  specPath: string,
  existingSchemas: Map<string, Set<string>>,
  edgeTypes: ReadonlyMap<string, EdgeTypeDef>,
  templates: ReadonlyMap<string, Template>,
): MapResult {
  const nodes: Node[] = []
  const edges: Edge[] = []
  const diagnostics: Diagnostic[] = []
  const sourceIds: SourceId[] = []
  const allSchemas = (document.components?.schemas ?? {}) as Record<string, unknown>
  // Maps #/components/schemas/X and #/components/schemas/X/properties/Y to materialized node IDs
  const refToNodeId = new Map<string, string>()
  const parents = resolveDocumentParents(document.nodes, specPath, diagnostics)
  const rootNodeIds = [...parents.keys()]
    .filter(nodeId => parents.get(nodeId) === undefined)
    .sort((a, b) => b.length - a.length)
  // Pre-pass: determine canonical component for each schema (shared if referenced by 2+ components)
  const schemaComponents = computeSchemaComponents(document, allSchemas)
  const schemaUsage = computeSchemaUsage(document, allSchemas, rootNodeIds)

  for (const gap of document.gaps ?? []) {
    const msg = gap.nodeId
      ? `[${gap.kind}] ${gap.nodeId}: ${gap.reason ?? ''}`
      : `[${gap.kind}] ${gap.reason ?? ''}`
    diagnostics.push({ severity: 'warning', file: specPath, message: msg })
  }

  for (const [nodeId, entry] of Object.entries(document.nodes)) {
    if (!nodeId || !entry.type) {
      diagnostics.push({ severity: 'warning', file: specPath, message: 'Node missing id or type — skipping' })
      continue
    }

    const normalizedNodeId = normalizeNodeId(nodeId)
    const component = componentFromNodeId(normalizedNodeId)
    const properties: Record<string, unknown> = {}

    let schemaName: string | undefined
    if (entry.schema?.$ref) {
      schemaName = schemaRefName(entry.schema.$ref)
      if (schemaName) {
        const property = schemaReferenceProperty(templates.get(entry.type))
        if (property !== undefined) {
          properties[property] = schemaName
        } else {
          diagnostics.push({
            severity: 'warning', file: specPath,
            message: `Node '${normalizedNodeId}' template '${entry.type}' has ambiguous node-ref properties; schema reference '${entry.schema.$ref}' left unset`,
          })
        }
      }
    }

    if (entry.title && !schemaName) {
      properties.description = entry.title
    }

    if (entry['x-aka']?.length) {
      properties['x-aka'] = entry['x-aka']
    }

    const node = makeNode(entry.type, component, specPath, normalizedNodeId, entry.provenance, properties, parents.get(normalizedNodeId))
    nodes.push(node)
    for (const id of entry.ids ?? []) sourceIds.push({ id, target: normalizedNodeId })

    if (schemaName) {
      const expanded = new Map<string, string>()
      expandSchema(schemaName, normalizedNodeId, allSchemas, nodes, edges, specPath, component, expanded, refToNodeId, schemaComponents, existingSchemas, diagnostics)
    }
  }

  for (const schemaName of Object.keys(allSchemas)) {
    const schemaRef = `#/components/schemas/${schemaName}`
    if (refToNodeId.has(schemaRef)) continue

    const ownership = determineSchemaOwnership(schemaName, schemaUsage)
    if (ownership.kind === 'unused') {
      diagnostics.push({
        severity: 'warning',
        file: specPath,
        message: `Skipping unused schema '${schemaName}' because no node or edge refers to it`,
      })
      continue
    }

    if (ownership.kind === 'unresolved') {
      diagnostics.push({
        severity: 'warning',
        file: specPath,
        message: `Schema '${schemaName}' is only referenced by unresolved schema edges; keeping it under ${UNRESOLVED_COMPONENT}`,
      })
      materializeStandaloneSchema(schemaName, UNRESOLVED_COMPONENT, allSchemas, nodes, edges, specPath, refToNodeId, schemaComponents, existingSchemas, diagnostics)
      continue
    }

    if (ownership.kind === 'inline') {
      expandSchema(schemaName, ownership.rootNodeId, allSchemas, nodes, edges, specPath, ownership.component, new Map(), refToNodeId, schemaComponents, existingSchemas, diagnostics)
      continue
    }

    materializeStandaloneSchema(schemaName, ownership.component, allSchemas, nodes, edges, specPath, refToNodeId, schemaComponents, existingSchemas, diagnostics)
  }

  // Build case-insensitive fallback index to handle PascalCase/camelCase mismatches
  // between edge field refs and actual schema property names
  const refToNodeIdLower = new Map(
    [...refToNodeId.entries()].map(([k, v]) => [k.toLowerCase(), v]),
  )

  for (const raw of document.edges ?? []) {
    if (!edgeTypes.has(raw.type)) {
      diagnostics.push({
        severity: 'warning',
        file: specPath,
        message: `Unknown edge type '${raw.type}' from '${raw.from}' to '${raw.to}' — skipping`,
      })
      continue
    }
    const from = refToNodeId.get(raw.from) ?? refToNodeIdLower.get(raw.from.toLowerCase()) ?? normalizeNodeId(raw.from)
    const to = refToNodeId.get(raw.to) ?? refToNodeIdLower.get(raw.to.toLowerCase()) ?? normalizeNodeId(raw.to)
    if (from.startsWith('#/') || to.startsWith('#/')) {
      diagnostics.push({
        severity: 'warning',
        file: specPath,
        message: `edge references unresolvable node — skipping: ${from} → ${to}`,
      })
      continue
    }
    edges.push(mapEdge({ ...raw, from, to }))
  }

  return { nodes, edges, diagnostics, sourceIds }
}

// Resolved templates include inherited declarations through allOf.
function schemaReferenceProperty(template: Template | undefined): string | undefined {
  const { properties } = getTemplateSchema(template?.properties)
  const candidates = Object.keys(properties).filter(name => properties[name].format === 'node-ref')
  if (candidates.length === 0) return 'schema' // Legacy fallback, including unavailable templates.
  if (candidates.length === 1) return candidates[0]
  if (candidates.includes('schema')) return 'schema'
  if (candidates.includes('payload')) return 'payload'
  return undefined
}

// Pre-pass: walk every node's schema tree to determine which component each schema belongs to.
// If a schema is referenced by nodes in 2+ different components it is assigned 'shared'.
function computeSchemaComponents(
  document: CorumInterchangeDocument,
  allSchemas: Record<string, unknown>,
): Map<string, string> {
  const result = new Map<string, string>()

  for (const [nodeId, entry] of Object.entries(document.nodes)) {
    const rootName = entry.schema?.$ref ? schemaRefName(entry.schema.$ref) : undefined
    if (!rootName) continue
    const component = componentFromNodeId(normalizeNodeId(nodeId))
    const visited = new Set<string>()
    collectSchemaRefNames(rootName, allSchemas, visited)
    for (const name of visited) {
      const existing = result.get(name)
      if (!existing) result.set(name, component)
      else if (existing !== component) result.set(name, 'shared')
    }
  }

  return result
}

// A compatibility heuristic only: packs may declare additional owned sections.
const CONVENTIONAL_SECTIONS = new Set(['schemas', 'enums', 'fields', 'values', 'mappings', 'operations'])

function resolveDocumentParents(
  nodes: CorumInterchangeDocument['nodes'],
  specPath: string,
  diagnostics: Diagnostic[],
): Map<string, string | undefined> {
  const nodeIds = new Set(Object.keys(nodes).map(normalizeNodeId))
  const parents = new Map<string, string | undefined>()
  for (const [rawId, entry] of Object.entries(nodes)) {
    const nodeId = normalizeNodeId(rawId)
    if (entry.parentId !== undefined) {
      const parentId = entry.parentId === null ? undefined : normalizeNodeId(entry.parentId)
      if (parentId !== undefined && !nodeIds.has(parentId)) {
        diagnostics.push({
          severity: 'error', file: specPath,
          message: `Node '${nodeId}' references unknown explicit parent '${parentId}'`,
        })
      } else if (parentId !== undefined) {
        const prefix = `${parentId}.`
        const childSegments = nodeId.startsWith(prefix) ? nodeId.slice(prefix.length).split('.') : []
        if (childSegments.length !== 2 || childSegments.some(segment => segment.length === 0)) {
          diagnostics.push({
            severity: 'error', file: specPath,
            message: `Node '${nodeId}' explicit parent '${parentId}' must be its direct owner: expected {parentId}.{section}.{name}`,
          })
        }
      }
      // Keep invalid references visible; error diagnostics prevent importing this entry.
      parents.set(nodeId, parentId)
      continue
    }

    const parts = nodeId.split('.')
    const parentId = parts.slice(0, -2).join('.')
    // Short namespace IDs must not capture ordinary component.Template.name roots.
    if (parts.length >= 5 && nodeIds.has(parentId)) {
      parents.set(nodeId, parentId)
      const section = parts[parts.length - 2]
      if (!CONVENTIONAL_SECTIONS.has(section)) {
        diagnostics.push({
          severity: 'warning', file: specPath,
          message: `Node '${nodeId}' inferred parent '${parentId}' through implausible section '${section}'; set parentId explicitly to disambiguate ownership`,
        })
      }
    } else {
      parents.set(nodeId, undefined)
    }
  }
  return parents
}

function computeSchemaUsage(
  document: CorumInterchangeDocument,
  allSchemas: Record<string, unknown>,
  rootNodeIds: string[],
): SchemaUsage {
  const usage: SchemaUsage = {
    rootsBySchema: new Map(),
    directEdgeSchemas: new Set(),
  }
  const schemaLinks = new Map<string, Set<string>>()

  for (const [nodeId, entry] of Object.entries(document.nodes)) {
    const rootName = entry.schema?.$ref ? schemaRefName(entry.schema.$ref) : undefined
    if (!rootName) continue
    const normalizedNodeId = normalizeNodeId(nodeId)
    const visited = new Set<string>()
    collectSchemaRefNames(rootName, allSchemas, visited)
    for (const name of visited) addSchemaUsage(usage, name, normalizedNodeId)
  }

  for (const [schemaName, rawSchema] of Object.entries(allSchemas)) {
    for (const refName of collectDirectSchemaRefs(rawSchema)) {
      addSchemaLink(schemaLinks, schemaName, refName)
    }
  }

  for (const edge of document.edges ?? []) {
    const fromSchema = extractSchemaName(edge.from)
    const toSchema = extractSchemaName(edge.to)

    if (fromSchema && toSchema) {
      usage.directEdgeSchemas.add(fromSchema)
      usage.directEdgeSchemas.add(toSchema)
      addSchemaLink(schemaLinks, fromSchema, toSchema)
      continue
    }

    if (fromSchema) {
      usage.directEdgeSchemas.add(fromSchema)
      const owner = resolveOwningRootNodeId(normalizeNodeId(edge.to), rootNodeIds)
      if (owner) addSchemaUsage(usage, fromSchema, owner)
    }

    if (toSchema) {
      usage.directEdgeSchemas.add(toSchema)
      const owner = resolveOwningRootNodeId(normalizeNodeId(edge.from), rootNodeIds)
      if (owner) addSchemaUsage(usage, toSchema, owner)
    }
  }

  let changed = true
  while (changed) {
    changed = false
    for (const [schemaName, linkedNames] of schemaLinks) {
      const ownUsage = usage.rootsBySchema.get(schemaName)
      if (!ownUsage) continue
      for (const linkedName of linkedNames) {
        const beforeSize = usage.rootsBySchema.get(linkedName)?.size ?? 0
        for (const rootNodeId of ownUsage) addSchemaUsage(usage, linkedName, rootNodeId)
        if ((usage.rootsBySchema.get(linkedName)?.size ?? 0) !== beforeSize) changed = true
      }
    }
  }

  return usage
}

function collectSchemaRefNames(
  schemaName: string,
  allSchemas: Record<string, unknown>,
  visited: Set<string>,
): void {
  if (visited.has(schemaName)) return
  visited.add(schemaName)
  const def = allSchemas[schemaName] as { properties?: Record<string, unknown>; items?: unknown } | undefined
  for (const prop of Object.values(def?.properties ?? {})) {
    const p = prop as Record<string, unknown>
    const ref = typeof p.$ref === 'string' ? schemaRefName(p.$ref) : undefined
    if (ref) collectSchemaRefNames(ref, allSchemas, visited)
    if (p.type === 'array') {
      const items = p.items as Record<string, unknown> | undefined
      const itemRef = items && typeof items.$ref === 'string' ? schemaRefName(items.$ref) : undefined
      if (itemRef) collectSchemaRefNames(itemRef, allSchemas, visited)
    }
  }
}

function collectDirectSchemaRefs(value: unknown): Set<string> {
  const refs = new Set<string>()
  collectDirectSchemaRefsInto(value, refs)
  return refs
}

function collectDirectSchemaRefsInto(value: unknown, refs: Set<string>): void {
  if (!value || typeof value !== 'object') return
  if (Array.isArray(value)) {
    for (const item of value) collectDirectSchemaRefsInto(item, refs)
    return
  }

  const record = value as Record<string, unknown>
  const refName = typeof record.$ref === 'string' ? schemaRefName(record.$ref) : undefined
  if (refName) refs.add(refName)

  collectDirectSchemaRefsInto(record.properties, refs)
  collectDirectSchemaRefsInto(record.items, refs)
  collectDirectSchemaRefsInto(record.additionalProperties, refs)
  collectDirectSchemaRefsInto(record.allOf, refs)
  collectDirectSchemaRefsInto(record.anyOf, refs)
  collectDirectSchemaRefsInto(record.oneOf, refs)
}

function addSchemaUsage(usage: SchemaUsage, schemaName: string, rootNodeId: string): void {
  const roots = usage.rootsBySchema.get(schemaName) ?? new Set<string>()
  roots.add(rootNodeId)
  usage.rootsBySchema.set(schemaName, roots)
}

function addSchemaLink(schemaLinks: Map<string, Set<string>>, from: string, to: string): void {
  if (from === to) return
  const fromSet = schemaLinks.get(from) ?? new Set<string>()
  fromSet.add(to)
  schemaLinks.set(from, fromSet)
}

function resolveOwningRootNodeId(nodeId: string, rootNodeIds: string[]): string | undefined {
  if (nodeId.startsWith('#/')) return undefined
  // Interchange edge endpoints may be implicit; the longest declared root wins.
  return [...rootNodeIds].sort((a, b) => b.length - a.length).find(rootNodeId => nodeId === rootNodeId || nodeId.startsWith(`${rootNodeId}.`))
}

function schemaRefName(ref: string): string | undefined {
  const prefix = '#/components/schemas/'
  if (!ref.startsWith(prefix)) return undefined
  return ref.slice(prefix.length)
}

function extractSchemaName(endpoint: string): string | undefined {
  const prefix = '#/components/schemas/'
  if (!endpoint.startsWith(prefix)) return undefined
  return endpoint.slice(prefix.length).split('/')[0]
}

function normalizeNodeId(nodeId: string): string {
  if (nodeId.startsWith('#/')) return nodeId
  const parts = nodeId.split('.')
  if (parts.length === 0) return nodeId
  parts[0] = normalizeComponent(parts[0])
  return parts.join('.')
}

function componentFromNodeId(nodeId: string): string {
  return normalizeComponent(nodeId.split('.')[0] ?? '')
}

function normalizeComponent(component: string): string {
  return component === '_' || component.trim() === '' ? UNRESOLVED_COMPONENT : component
}

function determineSchemaOwnership(schemaName: string, usage: SchemaUsage): SchemaOwnership {
  const rootNodeIds = [...(usage.rootsBySchema.get(schemaName) ?? [])]
  if (rootNodeIds.length === 0) {
    return usage.directEdgeSchemas.has(schemaName) ? { kind: 'unresolved' } : { kind: 'unused' }
  }
  if (rootNodeIds.length === 1) {
    return {
      kind: 'inline',
      rootNodeId: rootNodeIds[0],
      component: componentFromNodeId(rootNodeIds[0]),
    }
  }

  const components = new Set(rootNodeIds.map(componentFromNodeId))
  return {
    kind: 'shared',
    component: components.size === 1 ? [...components][0] : 'shared',
  }
}

function localSchemaName(schemaName: string): string {
  return schemaName.includes('.')
    ? schemaName.slice(schemaName.lastIndexOf('.') + 1)
    : schemaName
}

function materializeStandaloneSchema(
  schemaName: string,
  component: string,
  allSchemas: Record<string, unknown>,
  nodes: Node[],
  edges: Edge[],
  specPath: string,
  refToNodeId: Map<string, string>,
  schemaComponents: Map<string, string>,
  existingSchemas: Map<string, Set<string>>,
  diagnostics: Diagnostic[],
): string {
  const schemaLocalName = localSchemaName(schemaName)
  const schemaDef = allSchemas[schemaName] as { type?: string; properties?: Record<string, unknown>; required?: string[]; enum?: unknown[] } | undefined
  const isEnumSchema = Array.isArray(schemaDef?.enum) && !schemaDef?.properties
  const template = isEnumSchema ? 'EnumDefinition' : 'Schema'
  const schemaId = `${component}.${template}.${schemaLocalName}`
  const schemaRef = `#/components/schemas/${schemaName}`

  if (refToNodeId.has(schemaRef)) return refToNodeId.get(schemaRef)!
  refToNodeId.set(schemaRef, schemaId)

  nodes.push(makeNode(template, component, specPath, schemaId, undefined, {}))

  if (isEnumSchema) {
    for (const value of schemaDef.enum!) {
      if (typeof value !== 'string') continue
      const valueId = `${schemaId}.values.${value}`
      refToNodeId.set(`${schemaRef}/properties/${value}`, valueId)
      nodes.push(makeNode('EnumValue', component, specPath, valueId, undefined, { name: value }, schemaId))
      edges.push(makeHasValueEdge(schemaId, valueId))
    }
    return schemaId
  }

  const expanded = new Map<string, string>([[schemaName, schemaId]])
  const localMappings = new Map<string, string>()
  for (const [fieldName, rawProp] of Object.entries(schemaDef?.properties ?? {})) {
    const fieldId = `${schemaId}.fields.${fieldName}`
    const fieldRef = `${schemaRef}/properties/${fieldName}`
    if (!refToNodeId.has(fieldRef)) refToNodeId.set(fieldRef, fieldId)

    const fieldNode = makeNode('Field', component, specPath, fieldId, undefined, {}, schemaId)
    const required = Array.isArray(schemaDef?.required) && schemaDef.required.includes(fieldName)
    fieldNode.properties = resolveFieldProperties(
      fieldName, rawProp as Record<string, unknown>, required,
      schemaId, schemaId, allSchemas, nodes, edges, specPath, component, expanded, localMappings, refToNodeId, schemaComponents, existingSchemas, diagnostics,
    )

    nodes.push(fieldNode)
    edges.push(makeHasFieldEdge(schemaId, fieldId))
  }

  // ADR-009b rule 1 support: register this newly-materialized standalone schema
  // so later same-run entries (and expandSchema's reuse-before-inline check) see it.
  existingSchemas.set(schemaId, new Set(Object.keys(schemaDef?.properties ?? {})))

  return schemaId
}

function expandSchema(
  schemaName: string,
  rootNodeId: string,
  allSchemas: Record<string, unknown>,
  nodes: Node[],
  edges: Edge[],
  specPath: string,
  component: string,
  expanded: Map<string, string>,
  refToNodeId: Map<string, string>,
  schemaComponents: Map<string, string> = new Map(),
  existingSchemas: Map<string, Set<string>> = new Map(),
  diagnostics: Diagnostic[] = [],
): string {
  const existing = expanded.get(schemaName)
  if (existing) return existing

  // Schema names from corum extractors are sometimes prefixed with the component name
  // (e.g. "workers.ReactToPersonCreatedCommand"). Strip the prefix so the local segment
  // in the node ID is a simple identifier — graph serialization rejects local names
  // that contain dots because it uses dots as a hierarchy separator.
  const schemaLocalName = localSchemaName(schemaName)

  const schemaDef = allSchemas[schemaName] as { type?: string; properties?: Record<string, unknown>; required?: string[]; enum?: unknown[] } | undefined
  const isEnumSchema = Array.isArray(schemaDef?.enum) && !schemaDef?.properties

  const schemaRef = `#/components/schemas/${schemaName}`

  if (isEnumSchema) {
    // Enum schemas become standalone EnumDefinition cluster roots, matching the OpenAPI/AsyncAPI
    // adapters. Using refToNodeId as shared dedup so only one node is created per mapDocument call
    // even though `expanded` is scoped per parent node.
    const enumComponent = schemaComponents.get(schemaName) ?? component
    const enumId = `${enumComponent}.EnumDefinition.${schemaLocalName}`
    expanded.set(schemaName, enumId)
    if (!refToNodeId.has(schemaRef)) {
      refToNodeId.set(schemaRef, enumId)
      nodes.push(makeNode('EnumDefinition', enumComponent, specPath, enumId, undefined, {}))
      for (const value of schemaDef.enum!) {
        if (typeof value !== 'string') continue
        const valueId = `${enumId}.values.${value}`
        refToNodeId.set(`${schemaRef}/properties/${value}`, valueId)
        nodes.push(makeNode('EnumValue', enumComponent, specPath, valueId, undefined, { name: value }, enumId))
        edges.push(makeHasValueEdge(enumId, valueId))
      }
    }
    return refToNodeId.get(schemaRef)!
  }

  // ADR-009b rule 1: reuse an existing standalone schema before inlining it under
  // this root — never create a duplicate copy of a schema that already stands
  // alone (whether in the target graph or materialized earlier in this same run).
  const reuseComponent = schemaComponents.get(schemaName) ?? component
  const reuseCandidateId = `${reuseComponent}.Schema.${schemaLocalName}`
  const existingFields = existingSchemas.get(reuseCandidateId)
  if (existingFields) {
    expanded.set(schemaName, reuseCandidateId)
    if (!refToNodeId.has(schemaRef)) refToNodeId.set(schemaRef, reuseCandidateId)

    const incomingFields = new Set(Object.keys(schemaDef?.properties ?? {}))
    const drift = shapeDriftDiagnostic(schemaName, reuseCandidateId, incomingFields, existingFields, specPath)
    if (drift) diagnostics.push(drift)
    return reuseCandidateId
  }

  const schemaId = `${rootNodeId}.schemas.${schemaLocalName}`
  expanded.set(schemaName, schemaId)

  if (!refToNodeId.has(schemaRef)) refToNodeId.set(schemaRef, schemaId)

  nodes.push(makeNode('Schema', component, specPath, schemaId, undefined, {}, rootNodeId))
  edges.push(makeHasFieldEdge(rootNodeId, schemaId))

  const localMappings = new Map<string, string>()

  for (const [fieldName, rawProp] of Object.entries(schemaDef?.properties ?? {})) {
    const fieldId = `${schemaId}.fields.${fieldName}`
    const fieldRef = `${schemaRef}/properties/${fieldName}`
    if (!refToNodeId.has(fieldRef)) refToNodeId.set(fieldRef, fieldId)

    const fieldNode = makeNode('Field', component, specPath, fieldId, undefined, {}, schemaId)
    const required = Array.isArray(schemaDef?.required) && schemaDef.required.includes(fieldName)

    fieldNode.properties = resolveFieldProperties(
      fieldName, rawProp as Record<string, unknown>, required,
      schemaId, rootNodeId, allSchemas, nodes, edges, specPath, component, expanded, localMappings, refToNodeId, schemaComponents, existingSchemas, diagnostics,
    )

    nodes.push(fieldNode)
    edges.push(makeHasFieldEdge(schemaId, fieldId))
  }

  return schemaId
}

function resolveFieldProperties(
  fieldName: string,
  prop: Record<string, unknown>,
  required: boolean,
  schemaId: string,
  rootNodeId: string,
  allSchemas: Record<string, unknown>,
  nodes: Node[],
  edges: Edge[],
  specPath: string,
  component: string,
  expanded: Map<string, string>,
  localMappings: Map<string, string>,
  refToNodeId: Map<string, string>,
  schemaComponents: Map<string, string>,
  existingSchemas: Map<string, Set<string>>,
  diagnostics: Diagnostic[],
): Record<string, unknown> {
  const nullable = !required

  if (typeof prop.$ref === 'string') {
    const refName = schemaRefName(prop.$ref)
    if (refName) {
      const refId = expandSchema(refName, rootNodeId, allSchemas, nodes, edges, specPath, component, expanded, refToNodeId, schemaComponents, existingSchemas, diagnostics)
      return { $ref: refId, nullable, collection: 'one' }
    }
    if (!prop.$ref.startsWith('#/')) {
      const target = resolveNodeRef(prop.$ref, `${schemaId}.fields.${fieldName}`, specPath, diagnostics)
      if (target) return { $ref: target, nullable, collection: 'one' }
    }
    return { type: 'string', nullable, collection: 'one' }
  }

  const type = prop.type as string | undefined

  if (type === 'array') {
    const items = prop.items as Record<string, unknown> | undefined
    if (items && typeof items.$ref === 'string') {
      const refName = schemaRefName(items.$ref as string)
      if (refName) {
        const refId = expandSchema(refName, rootNodeId, allSchemas, nodes, edges, specPath, component, expanded, refToNodeId, schemaComponents, existingSchemas, diagnostics)
        return { $ref: refId, nullable, collection: 'array' }
      }
      if (!items.$ref.startsWith('#/')) {
        const target = resolveNodeRef(items.$ref, `${schemaId}.fields.${fieldName}`, specPath, diagnostics)
        if (target) return { $ref: target, nullable, collection: 'array' }
      }
    }
    const itemType = mapScalar(
      (items?.type as string | undefined) ?? 'string',
      items?.format as string | undefined,
    )
    return { type: itemType, nullable, collection: 'array' }
  }

  if (type === 'object' && prop.additionalProperties !== undefined) {
    createMapping(fieldName, prop.additionalProperties, schemaId, rootNodeId, allSchemas, nodes, edges, specPath, component, expanded, localMappings, refToNodeId, schemaComponents, existingSchemas, diagnostics)
    return { $ref: `#/mappings/${fieldName}`, nullable, collection: 'one' }
  }

  const scalarType = mapScalar(type ?? 'string', prop.format as string | undefined)
  return { type: scalarType, nullable, collection: 'one' }
}

function createMapping(
  mappingName: string,
  addlDef: unknown,
  schemaId: string,
  rootNodeId: string,
  allSchemas: Record<string, unknown>,
  nodes: Node[],
  edges: Edge[],
  specPath: string,
  component: string,
  expanded: Map<string, string>,
  localMappings: Map<string, string>,
  refToNodeId: Map<string, string>,
  schemaComponents: Map<string, string>,
  existingSchemas: Map<string, Set<string>>,
  diagnostics: Diagnostic[],
): string {
  const existing = localMappings.get(mappingName)
  if (existing) return existing

  const mappingId = `${schemaId}.mappings.${mappingName}`
  localMappings.set(mappingName, mappingId)

  const mappingNode = makeNode('Mapping', component, specPath, mappingId, undefined, {}, schemaId)
  const props: Record<string, unknown> = {}

  if (!addlDef || typeof addlDef === 'boolean') {
    props.type = 'string'
  } else {
    const addl = addlDef as Record<string, unknown>
    if (typeof addl.$ref === 'string') {
      const refName = schemaRefName(addl.$ref)
      if (refName) {
        props.$ref = expandSchema(refName, rootNodeId, allSchemas, nodes, edges, specPath, component, expanded, refToNodeId, schemaComponents, existingSchemas, diagnostics)
      } else {
        const target = addl.$ref.startsWith('#/') ? undefined : resolveNodeRef(addl.$ref, mappingId, specPath, diagnostics)
        if (target) props.$ref = target
        else props.type = 'string'
      }
    } else if (addl.type === 'array') {
      props['value-collection'] = 'array'
      const items = addl.items as Record<string, unknown> | undefined
      if (items && typeof items.$ref === 'string') {
        const refName = schemaRefName(items.$ref as string)
        if (refName) {
          props.$ref = expandSchema(refName, rootNodeId, allSchemas, nodes, edges, specPath, component, expanded, refToNodeId, schemaComponents, existingSchemas, diagnostics)
        } else {
          const target = items.$ref.startsWith('#/') ? undefined : resolveNodeRef(items.$ref as string, mappingId, specPath, diagnostics)
          if (target) props.$ref = target
          else props.type = 'string'
        }
      } else {
        props.type = mapScalar((items?.type as string) ?? 'string', items?.format as string | undefined)
      }
    } else if (addl.type === 'object' && addl.additionalProperties !== undefined) {
      const innerName = `${mappingName}-values`
      props.$ref = createMapping(innerName, addl.additionalProperties, schemaId, rootNodeId, allSchemas, nodes, edges, specPath, component, expanded, localMappings, refToNodeId, schemaComponents, existingSchemas, diagnostics)
    } else {
      props.type = mapScalar((addl.type as string) ?? 'string', addl.format as string | undefined)
    }
  }

  mappingNode.properties = props
  nodes.push(mappingNode)
  return mappingId
}

function mapScalar(type: string, format: string | undefined): string {
  if (type === 'string') {
    if (format === 'uuid') return 'uuid'
    if (format === 'date-time') return 'datetime'
    if (format === 'date') return 'date'
    return 'string'
  }
  if (type === 'integer') return 'integer'
  if (type === 'number') return 'decimal'
  if (type === 'boolean') return 'boolean'
  return 'string'
}

function makeNode(
  template: string,
  component: string,
  specPath: string,
  id: string,
  provenance: (CorumInterchangeProvenance & { sources?: string[] }) | undefined,
  properties: Record<string, unknown>,
  parentId?: string,
): Node {
  const sources = provenance?.sources ?? (provenance?.extractedFrom !== undefined ? [provenance.extractedFrom] : undefined)
  return {
    id,
    ...(parentId !== undefined && { parentId }),
    template,
    namespace: component,
    state: 'implemented',
    stability: 'unstable',
    schemaVersion: '1',
    lastModifiedAt: new Date().toISOString().split('T')[0],
    extractedFrom: specPath,
    ...(Array.isArray(sources) && { sources }),
    derivation: provenance?.derivation === 'inferred' ? 'inferred' : 'determined',
    derivedBy: provenance?.derivedBy ?? 'adapter:corum',
    properties,
  }
}

function makeHasFieldEdge(from: string, to: string): Edge {
  return {
    id: `${from}__has-field__${to}`,
    from,
    to,
    type: 'has-field',
    state: 'implemented',
    stability: 'unstable',
    derivation: 'determined',
    derivedBy: 'adapter:corum',
  }
}

function makeHasValueEdge(from: string, to: string): Edge {
  return {
    id: `${from}__has-value__${to}`,
    from,
    to,
    type: 'has-value',
    state: 'implemented',
    stability: 'unstable',
    derivation: 'determined',
    derivedBy: 'adapter:corum',
  }
}

function mapEdge(raw: CorumInterchangeEdge): Edge {
  return {
    [edgeSourceFields]: [
      ...(raw.notes !== undefined ? ['notes' as const] : []),
      ...(raw.provenance?.sources !== undefined || raw.provenance?.extractedFrom !== undefined ? ['sources' as const] : []),
      ...(raw.provenance?.extractedFrom !== undefined ? ['extractedFrom' as const] : []),
      ...(raw.provenance?.derivation !== undefined ? ['derivation' as const] : []),
      ...(raw.provenance?.derivedBy !== undefined ? ['derivedBy' as const] : []),
    ],
    id: `${raw.from}__${raw.type}__${raw.to}`,
    from: raw.from,
    to: raw.to,
    type: raw.type as EdgeType,
    notes: raw.notes,
    ...(raw.provenance?.sources !== undefined || raw.provenance?.extractedFrom !== undefined
      ? { sources: raw.provenance.sources ?? [raw.provenance.extractedFrom!] } : {}),
    extractedFrom: raw.provenance?.extractedFrom,
    state: 'implemented',
    stability: 'unstable',
    derivation: raw.provenance?.derivation === 'inferred' ? 'inferred' : 'determined',
    derivedBy: raw.provenance?.derivedBy ?? 'adapter:corum',
  }
}

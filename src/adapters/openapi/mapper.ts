import type { OpenAPIV3 } from 'openapi-types'
import type { Node, Edge, Diagnostic } from '../../schema/index.js'
import type { AdapterPackConfig, SourceId } from '../index.js'
import type { ComponentMapping, OpenAPIImportEntry, ComponentNameReplacement } from '../../import/config.js'
import { applyComponentNameReplacements } from '../../import/config.js'
import { sanitizeIdSegment } from '../../loader/id-grammar.js'
import { shapeDriftDiagnostic } from '../shared/schema-reuse.js'

export interface MapResult {
  nodes: Node[]
  edges: Edge[]
  diagnostics: Diagnostic[]
  sourceIds?: SourceId[]
}

export function deriveComponent(path: string, mapping: ComponentMapping): string | undefined {
  if (mapping.strategy === 'hardcoded') return mapping.component
  if (mapping.strategy === 'tag') return undefined
  const segments = path.split('/').filter(Boolean)
  if ('pattern' in mapping) {
    const match = path.match(mapping.pattern)
    return match?.[1]
  }
  return segments[mapping.segment]
}

export function deriveScalarType(
  type: string,
  format: string | undefined,
  scalarTypes: Record<string, string>,
): string | undefined {
  if (format && scalarTypes[`${type}/${format}`]) return scalarTypes[`${type}/${format}`]
  return scalarTypes[type]
}

export function isRefSchema(schema: unknown): schema is OpenAPIV3.ReferenceObject {
  return typeof schema === 'object' && schema !== null && '$ref' in schema
}

// Unwrap allOf: [{$ref}] — the OpenAPI 3.0 pattern for nullable/described refs
function resolveAllOfRef(
  schema: OpenAPIV3.SchemaObject | OpenAPIV3.ReferenceObject,
): OpenAPIV3.SchemaObject | OpenAPIV3.ReferenceObject {
  if (isRefSchema(schema)) return schema
  const s = schema as OpenAPIV3.SchemaObject
  if (Array.isArray(s.allOf) && s.allOf.length === 1 && isRefSchema(s.allOf[0])) {
    return s.allOf[0] as OpenAPIV3.ReferenceObject
  }
  return schema
}

export function deriveNodeId(
  kind: 'operation' | 'schema' | 'field' | 'enum' | 'enumValue',
  component: string | undefined,
  name: string,
  parentId?: string,
  section?: string,
): string {
  // Spec-supplied names (operationIds, schema names) may contain dots or other
  // characters reserved by the node ID grammar — sanitise them to one segment.
  if (kind === 'operation') return `${sanitizeIdSegment(component ?? '')}.APIEndpoint.${sanitizeIdSegment(name)}`
  return `${parentId}.${section}.${sanitizeIdSegment(name)}`
}

export function refName(ref: string): string {
  return ref.split('/').pop() ?? ref
}

export function mapDocument(
  document: OpenAPIV3.Document,
  entry: OpenAPIImportEntry,
  packConfig: AdapterPackConfig,
  componentNameReplacements: ComponentNameReplacement[] = [],
  existingSchemas: Map<string, Set<string>> = new Map(),
  ownedSchemaIds: ReadonlySet<string> = new Set(),
): MapResult {
  const nodes: Node[] = []
  const edges: Edge[] = []
  const diagnostics: Diagnostic[] = []
  const sharedSchemas = new Map<string, string>()
  const sourceSchemas = new Map<string, OpenAPIV3.SchemaObject>()
  const reusedSchemaNames = new Set<string>()
  const sourceIds: SourceId[] = []

  for (const [name, schema] of Object.entries(document.components?.schemas ?? {})) {
    if (!isRefSchema(schema)) sourceSchemas.set(name, schema as OpenAPIV3.SchemaObject)
  }

  // Schemas referenced by 2+ operations become shared files; single-use schemas are inlined
  const opCounts = countSchemaOperationUsage(document)
  const sharedSchemaNames = collectAllSharedSchemaNames(document, opCounts)

  // Pass 1: register all enum and shared-schema IDs upfront so cross-references
  // resolve correctly regardless of definition order in the spec.
  if (document.components?.schemas) {
    for (const [name, schema] of Object.entries(document.components.schemas)) {
      if (isRefSchema(schema)) continue
      const s = schema as OpenAPIV3.SchemaObject
      const component = deriveComponentForSchema(name, document, entry, componentNameReplacements)
      if (!component) continue
      if (s.type !== 'object' && s.enum) {
        sharedSchemas.set(name, `${component}.EnumDefinition.${name}`)
      } else {
        const candidateId = `${component}.Schema.${name}`
        // ADR-009b rule 1: reuse an existing standalone schema before inlining —
        // never demote it, and never duplicate it, even if this document would
        // otherwise treat it as single-use.
        if (existingSchemas.has(candidateId)) {
          sharedSchemas.set(name, candidateId)
          reusedSchemaNames.add(name)
        } else if (sharedSchemaNames.has(name)) {
          sharedSchemas.set(name, candidateId)
        }
      }
    }
  }

  // Pass 2: emit nodes and fields now that all IDs are registered.
  if (document.components?.schemas) {
    for (const [name, schema] of Object.entries(document.components.schemas)) {
      if (isRefSchema(schema)) continue
      const s = schema as OpenAPIV3.SchemaObject

      if (s.type !== 'object' && s.enum) {
        const enumId = sharedSchemas.get(name)
        if (!enumId) continue
        const [component] = enumId.split('.')
        const enumNode = makeNode(packConfig.constructs.enumDefinition?.template ?? 'EnumDefinition', component, entry.spec, enumId)
        nodes.push(enumNode)
        s.enum.forEach((value) => {
          const valueId = deriveNodeId('enumValue', undefined, String(value), enumId, 'values')
          const valueNode = makeNode(packConfig.constructs.enumValue?.template ?? 'EnumValue', component, entry.spec, valueId, enumId)
          valueNode.properties = { name: String(value) }
          nodes.push(valueNode)
          edges.push({ id: `${enumId}__has-value__${valueId}`, from: enumId, to: valueId, type: 'has-value', state: 'implemented', stability: 'unstable' })
        })
        continue
      }

      if (!sharedSchemaNames.has(name) && !reusedSchemaNames.has(name)) continue

      const schemaId = sharedSchemas.get(name)
      if (!schemaId) {
        diagnostics.push({ severity: 'warning', file: entry.spec, message: `Cannot derive component for schema ${name}, skipping` })
        continue
      }

      // Same-source schemas must be emitted so reconciliation can preserve or update them.
      if (reusedSchemaNames.has(name) && !ownedSchemaIds.has(schemaId)) {
        // ADR-009b rule 2: shape-drift warning — surface contract drift instead of
        // silently merging it. Never create a duplicate/inline node for a reused schema.
        const incomingFields = new Set(Object.keys(s.properties ?? {}))
        const existingFields = existingSchemas.get(schemaId)
        if (existingFields) {
          const drift = shapeDriftDiagnostic(name, schemaId, incomingFields, existingFields, entry.spec)
          if (drift) diagnostics.push(drift)
        }
        continue
      }

      const [component] = schemaId.split('.')
      const node = makeNode(packConfig.constructs.requestSchema?.template ?? 'Schema', component, entry.spec, schemaId)
      nodes.push(node)
      emitFields(s, schemaId, 'fields', undefined, packConfig, entry.spec, nodes, edges, diagnostics, sharedSchemas, sourceSchemas, new Map(), new Map())
      existingSchemas.set(schemaId, new Set(Object.keys(s.properties ?? {})))
    }
  }

  for (const [urlPath, pathItem] of Object.entries(document.paths ?? {})) {
    if (!pathItem) continue
    const methods = ['get', 'post', 'put', 'patch', 'delete', 'head', 'options'] as const
    for (const method of methods) {
      const operation = (pathItem as Record<string, unknown>)[method] as OpenAPIV3.OperationObject | undefined
      if (!operation) continue

      const operationId = operation.operationId ?? `${method}-${urlPath.replace(/\//g, '-').replace(/^-/, '')}`
      const rawComponent = entry.componentMapping.strategy === 'tag'
        ? operation.tags?.[0]
        : deriveComponent(urlPath, entry.componentMapping)
      const component = rawComponent !== undefined
        ? applyComponentNameReplacements(rawComponent, componentNameReplacements)
        : undefined

      if (!component) {
        diagnostics.push({ severity: 'warning', file: entry.spec, message: `Cannot derive component for ${method.toUpperCase()} ${urlPath}, skipping` })
        continue
      }

      const endpointId = deriveNodeId('operation', component, operationId)
      const endpointNode = makeNode(packConfig.constructs.operation.template, component, entry.spec, endpointId)
      endpointNode.properties = {
        method: method.toUpperCase(),
        path: urlPath,
        ...(operation.summary && { description: operation.summary }),
      }
      nodes.push(endpointNode)
      sourceIds.push({
        id: `openapi:${component}/op/${operation.operationId ?? `${method.toUpperCase()} ${urlPath}`}`,
        target: endpointId,
      })

      const parameters = extractParameters(pathItem, operation, packConfig, entry.spec, diagnostics)
      if (parameters) endpointNode.properties.parameters = parameters

      const localSchemas = new Map<string, string>()
      const localMappings = new Map<string, string>()

      const requestBody = operation.requestBody as OpenAPIV3.RequestBodyObject | undefined
      if (requestBody?.content) {
        const jsonContent = requestBody.content['application/json']
        if (jsonContent?.schema) {
          const ref = emitSchemaNode(
            jsonContent.schema, `${operationId}-request`, endpointId, 'schemas', endpointId,
            packConfig, entry.spec, nodes, edges, diagnostics, sharedSchemas, sourceSchemas, localSchemas, localMappings,
          )
          if (ref) endpointNode.properties.request = ref
        }
      }

      const responses: Record<string, string> = {}
      for (const [status, response] of Object.entries(operation.responses ?? {})) {
        const responseObj = response as OpenAPIV3.ResponseObject
        const jsonContent = responseObj.content?.['application/json']
        if (jsonContent?.schema) {
          const ref = emitSchemaNode(
            jsonContent.schema, `${operationId}-response-${status}`, endpointId, 'schemas', endpointId,
            packConfig, entry.spec, nodes, edges, diagnostics, sharedSchemas, sourceSchemas, localSchemas, localMappings,
          )
          if (ref) responses[status] = ref
        }
      }
      if (Object.keys(responses).length > 0) endpointNode.properties.responses = responses
    }
  }

  registerSchemaSourceIds(document, entry, componentNameReplacements, sharedSchemas, nodes, sourceIds)

  return { nodes, edges, diagnostics, sourceIds }
}

/**
 * Registers `openapi:{component}/schema/{Name}` and `.../{property}` IDs taken
 * from the spec. The component is the one the adapter assigned and the name is
 * the spec's schema name, so the IDs hold whether the schema is inlined under
 * an operation or standalone.
 */
function registerSchemaSourceIds(
  document: OpenAPIV3.Document,
  entry: OpenAPIImportEntry,
  componentNameReplacements: ComponentNameReplacement[],
  sharedSchemas: Map<string, string>,
  nodes: Node[],
  sourceIds: SourceId[],
): void {
  const nodeIds = new Set(nodes.map(n => n.id))
  for (const [name, schema] of Object.entries(document.components?.schemas ?? {})) {
    if (isRefSchema(schema)) continue
    const component = deriveComponentForSchema(name, document, entry, componentNameReplacements)
    if (!component) continue
    let target = sharedSchemas.get(name)
    if (!target) {
      const suffix = `.schemas.${sanitizeIdSegment(name)}`
      const inlined = nodes.filter(n => n.parentId !== undefined && n.id.endsWith(suffix) && n.id.startsWith(`${component}.`))
      if (inlined.length === 1) target = inlined[0].id
    }
    if (!target) continue
    sourceIds.push({ id: `openapi:${component}/schema/${name}`, target })
    const s = schema as OpenAPIV3.SchemaObject
    for (const property of Object.keys(s.properties ?? {})) {
      const fieldId = deriveNodeId('field', undefined, property, target, 'fields')
      // Reused standalone schemas are not re-emitted, so their fields are not in this run's nodes.
      if (nodeIds.has(fieldId) || !nodeIds.has(target)) sourceIds.push({ id: `openapi:${component}/schema/${name}/${property}`, target: fieldId })
    }
  }
}

// Structural walk of $ref values — visits every object/array reachable from the
// root and calls `visit` on any literal `#/components/schemas/{name}` ref found.
// Never treats plain strings (descriptions, examples, defaults) as refs.
function walkRefs(node: unknown, visit: (schemaName: string) => void): void {
  if (Array.isArray(node)) {
    for (const item of node) walkRefs(item, visit)
    return
  }
  if (typeof node !== 'object' || node === null) return

  const obj = node as Record<string, unknown>
  const ref = obj['$ref']
  if (typeof ref === 'string' && ref.startsWith('#/components/schemas/')) {
    visit(ref.slice('#/components/schemas/'.length))
  }
  for (const value of Object.values(obj)) {
    walkRefs(value, visit)
  }
}

function countSchemaOperationUsage(document: OpenAPIV3.Document): Map<string, number> {
  const counts = new Map<string, number>()
  const schemas = document.components?.schemas ?? {}
  for (const [, pathItem] of Object.entries(document.paths ?? {})) {
    if (!pathItem) continue
    const methods = ['get', 'post', 'put', 'patch', 'delete', 'head', 'options'] as const
    for (const method of methods) {
      const operation = (pathItem as Record<string, unknown>)[method] as OpenAPIV3.OperationObject | undefined
      if (!operation) continue
      const referenced = new Set<string>()
      // Mark before descending so cycles terminate and multiple paths from the
      // same operation contribute only one use of each component schema.
      const visit = (name: string): void => {
        if (!Object.hasOwn(schemas, name) || referenced.has(name)) return
        referenced.add(name)
        walkRefs(schemas[name], visit)
      }
      walkRefs(operation, visit)
      for (const name of referenced) {
        counts.set(name, (counts.get(name) ?? 0) + 1)
      }
    }
  }
  return counts
}

// Schemas referenced by 2+ operations are shared. Schemas referenced by shared schemas are also shared.
function collectAllSharedSchemaNames(document: OpenAPIV3.Document, opCounts: Map<string, number>): Set<string> {
  const shared = new Set<string>()
  for (const [name, count] of opCounts) {
    if (count > 1) shared.add(name)
  }
  let changed = true
  while (changed) {
    changed = false
    for (const [candidateName] of Object.entries(document.components?.schemas ?? {})) {
      if (shared.has(candidateName)) continue
      for (const sharedName of shared) {
        const sharedSchema = document.components?.schemas?.[sharedName]
        if (isRefSchema(sharedSchema)) continue
        let references = false
        walkRefs(sharedSchema, (name) => { if (name === candidateName) references = true })
        if (references) {
          shared.add(candidateName)
          changed = true
          break
        }
      }
    }
  }
  return shared
}

function extractParameters(
  pathItem: OpenAPIV3.PathItemObject,
  operation: OpenAPIV3.OperationObject,
  packConfig: AdapterPackConfig,
  specPath: string,
  diagnostics: Diagnostic[],
): Record<string, unknown> | undefined {
  const pathItemParams = (pathItem.parameters ?? []) as (OpenAPIV3.ParameterObject | OpenAPIV3.ReferenceObject)[]
  const operationParams = (operation.parameters ?? []) as (OpenAPIV3.ParameterObject | OpenAPIV3.ReferenceObject)[]

  const merged = new Map<string, OpenAPIV3.ParameterObject>()
  for (const param of [...pathItemParams, ...operationParams]) {
    if (isRefSchema(param)) continue
    const p = param as OpenAPIV3.ParameterObject
    if (p.in === 'cookie') continue
    merged.set(p.name, p)
  }

  if (merged.size === 0) return undefined

  const parameters: Record<string, unknown> = {}
  for (const [name, param] of merged) {
    const schema = param.schema as OpenAPIV3.SchemaObject | undefined
    if (!schema) continue

    let type: string
    let collection: 'one' | 'array' | undefined

    if (schema.type === 'array') {
      collection = 'array'
      const items = schema.items as OpenAPIV3.SchemaObject | undefined
      type = deriveScalarType(items?.type ?? 'string', items?.format, packConfig.scalarTypes) ?? 'string'
    } else if (schema.enum) {
      type = 'string'
    } else {
      const derived = deriveScalarType(schema.type ?? 'string', schema.format, packConfig.scalarTypes)
      if (!derived) {
        diagnostics.push({ severity: 'warning', file: specPath, message: `Unknown type for parameter ${name}: ${schema.type}/${schema.format}, defaulting to string` })
        type = 'string'
      } else {
        type = derived
      }
    }

    parameters[name] = {
      location: param.in as 'path' | 'query' | 'header',
      type,
      required: param.required ?? false,
      ...(collection ? { collection } : {}),
    }
  }

  return Object.keys(parameters).length > 0 ? parameters : undefined
}

function makeNode(template: string, component: string, specPath: string, id: string, parentId?: string): Node {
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
    derivation: 'determined',
    derivedBy: 'adapter:openapi',
    properties: {},
  }
}

function emitSchemaNode(
  schema: OpenAPIV3.SchemaObject | OpenAPIV3.ReferenceObject,
  name: string,
  parentId: string,
  section: string,
  rootId: string | undefined,
  packConfig: AdapterPackConfig,
  specPath: string,
  nodes: Node[],
  edges: Edge[],
  diagnostics: Diagnostic[],
  sharedSchemas: Map<string, string>,
  sourceSchemas: Map<string, OpenAPIV3.SchemaObject>,
  localSchemas: Map<string, string>,
  localMappings: Map<string, string>,
): string | undefined {
  schema = resolveAllOfRef(schema)

  if (isRefSchema(schema)) {
    const schemaName = refName(schema.$ref)

    const globalId = sharedSchemas.get(schemaName)
    if (globalId) {
      return globalId
    }

    if (localSchemas.has(schemaName)) return localSchemas.get(schemaName)

    const sourceSchema = sourceSchemas.get(schemaName)
    if (sourceSchema) {
      const effectiveParent = rootId ?? parentId
      return createInlineSchema(sourceSchema, schemaName, effectiveParent, section, rootId, packConfig, specPath, nodes, edges, diagnostics, sharedSchemas, sourceSchemas, localSchemas, localMappings)
    }

    return undefined
  }

  if (localSchemas.has(name)) return localSchemas.get(name)
  return createInlineSchema(schema as OpenAPIV3.SchemaObject, name, parentId, section, rootId, packConfig, specPath, nodes, edges, diagnostics, sharedSchemas, sourceSchemas, localSchemas, localMappings)
}

function createInlineSchema(
  schema: OpenAPIV3.SchemaObject,
  name: string,
  parentId: string,
  section: string,
  rootId: string | undefined,
  packConfig: AdapterPackConfig,
  specPath: string,
  nodes: Node[],
  edges: Edge[],
  diagnostics: Diagnostic[],
  sharedSchemas: Map<string, string>,
  sourceSchemas: Map<string, OpenAPIV3.SchemaObject>,
  localSchemas: Map<string, string>,
  localMappings: Map<string, string>,
): string {
  const schemaId = deriveNodeId('schema', undefined, name, parentId, section)
  const [component] = parentId.split('.')
  const node = makeNode(packConfig.constructs.requestSchema?.template ?? 'Schema', component, specPath, schemaId, parentId)
  nodes.push(node)
  edges.push({ id: `${parentId}__has-field__${schemaId}`, from: parentId, to: schemaId, type: 'has-field', state: 'implemented', stability: 'unstable' })
  const localRef = `#/${section}/${name}`
  localSchemas.set(name, localRef)
  emitFields(schema, schemaId, 'fields', rootId, packConfig, specPath, nodes, edges, diagnostics, sharedSchemas, sourceSchemas, localSchemas, localMappings)
  return localRef
}

function resolveFieldRef(
  schemaName: string,
  collection: 'one' | 'array',
  required: boolean,
  rootId: string | undefined,
  refSchema: OpenAPIV3.ReferenceObject,
  packConfig: AdapterPackConfig,
  specPath: string,
  nodes: Node[],
  edges: Edge[],
  diagnostics: Diagnostic[],
  sharedSchemas: Map<string, string>,
  sourceSchemas: Map<string, OpenAPIV3.SchemaObject>,
  localSchemas: Map<string, string>,
  localMappings: Map<string, string>,
): Record<string, unknown> {
  const extra: Record<string, unknown> = { nullable: !required }
  if (collection !== 'one') extra.collection = collection

  const globalId = sharedSchemas.get(schemaName)
  if (globalId) {
    return { $ref: globalId, ...extra }
  }

  if (localSchemas.has(schemaName)) return { $ref: localSchemas.get(schemaName)!, ...extra }

  if (rootId) {
    const localRef = emitSchemaNode(refSchema, schemaName, rootId, 'schemas', rootId, packConfig, specPath, nodes, edges, diagnostics, sharedSchemas, sourceSchemas, localSchemas, localMappings)
    if (localRef) return { $ref: localRef, ...extra }
  }

  return { $ref: schemaName, ...extra }
}

function createMapping(
  mappingName: string,
  addlRaw: OpenAPIV3.SchemaObject | OpenAPIV3.ReferenceObject | boolean,
  parentId: string,
  rootId: string | undefined,
  packConfig: AdapterPackConfig,
  specPath: string,
  nodes: Node[],
  edges: Edge[],
  diagnostics: Diagnostic[],
  sharedSchemas: Map<string, string>,
  sourceSchemas: Map<string, OpenAPIV3.SchemaObject>,
  localSchemas: Map<string, string>,
  localMappings: Map<string, string>,
): string {
  const existingId = localMappings.get(mappingName)
  if (existingId) return existingId

  const [component] = parentId.split('.')
  const mappingId = `${parentId}.mappings.${mappingName}`
  const mappingNode = makeNode('Mapping', component, specPath, mappingId, parentId)
  const props: Record<string, unknown> = {}

  if (typeof addlRaw === 'boolean' || addlRaw === undefined) {
    props['type'] = 'string'
  } else {
    const addlSchema = resolveAllOfRef(addlRaw as OpenAPIV3.SchemaObject | OpenAPIV3.ReferenceObject)
    if (isRefSchema(addlSchema)) {
      const valueSchemaName = refName(addlSchema.$ref)
      const globalId = sharedSchemas.get(valueSchemaName)
      if (globalId) {
        props['$ref'] = globalId
      } else {
        const localRef = localSchemas.get(valueSchemaName)
        if (localRef) {
          props['$ref'] = localRef
        } else if (rootId) {
          const emitted = emitSchemaNode(addlSchema as OpenAPIV3.ReferenceObject, valueSchemaName, rootId, 'schemas', rootId, packConfig, specPath, nodes, edges, diagnostics, sharedSchemas, sourceSchemas, localSchemas, localMappings)
          props['$ref'] = emitted ?? valueSchemaName
        } else {
          props['$ref'] = valueSchemaName
        }
      }
    } else {
      const addlObj = addlSchema as OpenAPIV3.SchemaObject
      if (addlObj.type === 'array') {
        const rawItems = addlObj.items as OpenAPIV3.SchemaObject | OpenAPIV3.ReferenceObject | undefined
        const items = rawItems ? resolveAllOfRef(rawItems) : undefined
        props['value-collection'] = 'array'
        if (items && isRefSchema(items)) {
          const valueSchemaName = refName(items.$ref)
          const globalId = sharedSchemas.get(valueSchemaName)
          if (globalId) {
            props['$ref'] = globalId
          } else {
            const localRef = localSchemas.get(valueSchemaName)
            if (localRef) {
              props['$ref'] = localRef
            } else if (rootId) {
              const emitted = emitSchemaNode(items as OpenAPIV3.ReferenceObject, valueSchemaName, rootId, 'schemas', rootId, packConfig, specPath, nodes, edges, diagnostics, sharedSchemas, sourceSchemas, localSchemas, localMappings)
              props['$ref'] = emitted ?? valueSchemaName
            } else {
              props['$ref'] = valueSchemaName
            }
          }
        } else {
          const scalarType = items ? deriveScalarType((items as OpenAPIV3.SchemaObject).type ?? 'string', (items as OpenAPIV3.SchemaObject).format, packConfig.scalarTypes) : undefined
          props['type'] = scalarType ?? 'string'
        }
      } else if (addlObj.type === 'object' && addlObj.additionalProperties) {
        // map-of-map: inner additionalProperties → second Mapping node
        const innerName = `${mappingName}-values`
        const innerRef = createMapping(innerName, addlObj.additionalProperties as OpenAPIV3.SchemaObject | OpenAPIV3.ReferenceObject | boolean, parentId, rootId, packConfig, specPath, nodes, edges, diagnostics, sharedSchemas, sourceSchemas, localSchemas, localMappings)
        props['$ref'] = innerRef
      } else {
        const scalarType = deriveScalarType(addlObj.type ?? 'string', addlObj.format, packConfig.scalarTypes)
        props['type'] = scalarType ?? 'string'
      }
    }
  }

  mappingNode.properties = props
  nodes.push(mappingNode)
  localMappings.set(mappingName, mappingId)
  return mappingId
}

function emitFields(
  schema: OpenAPIV3.SchemaObject,
  parentId: string,
  section: string,
  rootId: string | undefined,
  packConfig: AdapterPackConfig,
  specPath: string,
  nodes: Node[],
  edges: Edge[],
  diagnostics: Diagnostic[],
  sharedSchemas: Map<string, string>,
  sourceSchemas: Map<string, OpenAPIV3.SchemaObject>,
  localSchemas: Map<string, string>,
  localMappings: Map<string, string>,
): void {
  for (const [fieldName, rawFieldSchema] of Object.entries(schema.properties ?? {})) {
    const fieldSchema = resolveAllOfRef(rawFieldSchema as OpenAPIV3.SchemaObject | OpenAPIV3.ReferenceObject)
    const fieldId = deriveNodeId('field', undefined, fieldName, parentId, section)
    const [component] = parentId.split('.')
    const fieldNode = makeNode(packConfig.constructs.schemaProperty?.template ?? 'Field', component, specPath, fieldId, parentId)
    const required = Array.isArray(schema.required) && schema.required.includes(fieldName)

    if (isRefSchema(fieldSchema)) {
      fieldNode.properties = resolveFieldRef(
        refName(fieldSchema.$ref), 'one', required, rootId,
        fieldSchema as OpenAPIV3.ReferenceObject,
        packConfig, specPath, nodes, edges, diagnostics, sharedSchemas, sourceSchemas, localSchemas, localMappings,
      )
    } else {
      const fs = fieldSchema as OpenAPIV3.SchemaObject

      if (fs.enum && fs.type !== 'object') {
        const enumRef = sharedSchemas.get(fieldName)
        fieldNode.properties = { ...(enumRef ? { $ref: enumRef } : { type: 'string' }), nullable: !required }
      } else if (fs.type === 'array') {
        const rawItems = fs.items as OpenAPIV3.SchemaObject | OpenAPIV3.ReferenceObject | undefined
        const items = rawItems ? resolveAllOfRef(rawItems) : undefined

        if (!items) {
          fieldNode.properties = { type: 'string', nullable: !required, collection: 'array' }
        } else if (isRefSchema(items)) {
          fieldNode.properties = resolveFieldRef(
            refName(items.$ref), 'array', required, rootId,
            items as OpenAPIV3.ReferenceObject,
            packConfig, specPath, nodes, edges, diagnostics, sharedSchemas, sourceSchemas, localSchemas, localMappings,
          )
        } else {
          const itemType = deriveScalarType((items as OpenAPIV3.SchemaObject).type ?? 'string', (items as OpenAPIV3.SchemaObject).format, packConfig.scalarTypes)
          fieldNode.properties = { type: itemType ?? 'string', nullable: !required, collection: 'array' }
        }
      } else if (fs.type === 'object' && fs.properties) {
        // Anonymous object with named properties → inline as sibling schema
        const schemaParent = rootId ?? parentId
        const localRef = emitSchemaNode(fs, fieldName, schemaParent, 'schemas', rootId, packConfig, specPath, nodes, edges, diagnostics, sharedSchemas, sourceSchemas, localSchemas, localMappings)
        fieldNode.properties = localRef
          ? { $ref: localRef, nullable: !required }
          : { type: 'string', nullable: !required }
      } else if (fs.type === 'object' && fs.additionalProperties) {
        // Map/dictionary: emit a Mapping node scoped to the parent schema, ref it from the field
        createMapping(fieldName, fs.additionalProperties as OpenAPIV3.SchemaObject | OpenAPIV3.ReferenceObject | boolean, parentId, rootId, packConfig, specPath, nodes, edges, diagnostics, sharedSchemas, sourceSchemas, localSchemas, localMappings)
        fieldNode.properties = { $ref: `#/mappings/${fieldName}`, nullable: !required }
      } else {
        const scalarType = deriveScalarType(fs.type ?? 'string', fs.format, packConfig.scalarTypes)
        if (scalarType) {
          fieldNode.properties = { type: scalarType, nullable: !required }
        } else {
          diagnostics.push({ severity: 'warning', file: specPath, message: `Unknown type for field ${fieldId}: ${fs.type}/${fs.format}` })
          fieldNode.properties = { type: 'string', nullable: !required }
        }
      }
    }

    nodes.push(fieldNode)
    edges.push({ id: `${parentId}__has-field__${fieldId}`, from: parentId, to: fieldId, type: 'has-field', state: 'implemented', stability: 'unstable' })
  }
}

function deriveComponentForSchema(name: string, document: OpenAPIV3.Document, entry: OpenAPIImportEntry, componentNameReplacements: ComponentNameReplacement[], visited: Set<string> = new Set()): string | undefined {
  if (visited.has(name)) return undefined
  visited.add(name)
  const directComponents = new Set<string>()
  for (const [urlPath, pathItem] of Object.entries(document.paths ?? {})) {
    if (!pathItem) continue
    const methods = ['get', 'post', 'put', 'patch', 'delete'] as const
    for (const method of methods) {
      const operation = (pathItem as Record<string, unknown>)[method] as OpenAPIV3.OperationObject | undefined
      if (!operation) continue
      if (referencesSchema(operation, name)) {
        const rawComponent = entry.componentMapping.strategy === 'tag'
          ? operation.tags?.[0]
          : deriveComponent(urlPath, entry.componentMapping)
        if (rawComponent) directComponents.add(applyComponentNameReplacements(rawComponent, componentNameReplacements))
      }
    }
  }
  if (directComponents.size > 1) return 'shared'
  if (directComponents.size === 1) return [...directComponents][0]
  for (const [schemaName, schema] of Object.entries(document.components?.schemas ?? {})) {
    if (schemaName === name || isRefSchema(schema)) continue
    if (referencesSchema(schema, name)) {
      const comp = deriveComponentForSchema(schemaName, document, entry, componentNameReplacements, visited)
      if (comp) return comp
    }
  }
  return undefined
}

function referencesSchema(container: unknown, schemaName: string): boolean {
  let found = false
  walkRefs(container, (name) => { if (name === schemaName) found = true })
  return found
}

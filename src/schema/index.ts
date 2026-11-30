import type { ContentMap, GraphSource } from '../source/index.js'

export type State = 'draft' | 'proposed' | 'agreed' | 'future' | 'removed' | 'implemented'
export type Stability = 'unstable' | 'stable' | 'deprecated'

/**
 * Edge types are an open, pack-extensible vocabulary. Core types are declared
 * in `loader/constants.ts` (CORE_EDGE_TYPES); packs add more via
 * `edge-types.yaml`. Engine behaviour keys off EdgeTypeDef.category, never
 * off hardcoded name lists.
 */
export type EdgeType = string

/** A pack colour: one hex string for every theme, or separate hex strings per colour scheme. */
export type PackColour = string | { light: string; dark: string }

export type EdgeCategory = 'structural' | 'semantic' | 'lineage'

export interface EdgeTypeDef {
  name: string
  category: EdgeCategory
  flow?: 'forward' | 'reverse'
  labels?: { outgoing?: string; incoming?: string }
  description?: string
  /** JSON-schema for edge properties of this type. */
  properties?: Record<string, unknown>
  /** Hidden edges are bookkeeping (e.g. renamed-from): excluded from summaries, lineage defaults, and collapsed views. */
  hidden?: boolean
  /**
   * Inbound traversal policy. 'outbound-only' types (consumer → type, e.g. reads)
   * are not followed backwards from the target. Default 'bidirectional'.
   */
  traversal?: 'bidirectional' | 'outbound-only'
  /** Optional display colour for this edge type (UI). Falls back to the `--edge-default` token. */
  colour?: PackColour
  /** Optional line style (UI). `dash` is an SVG dash pattern such as `5 5`. */
  line?: { dash?: string }
}

export interface NodeCorumIdentity {
  previousIds?: string[]
  /** Source-native and declared IDs registered against this node by imports (sorted). */
  sourceIds?: string[]
}

export interface NodeCorumOwnership {
  /** Property keys a `derivation: determined` import supplied on its last run (system-owned). */
  importedProperties?: string[]
}

export interface NodeCorum {
  identity?: NodeCorumIdentity
  ownership?: NodeCorumOwnership
}

export interface Node {
  id: string
  template: string
  /** First ID segment. */
  namespace: string
  /** Owning parent node id, materialised at load time for owned children. */
  parentId?: string
  state: State
  stability: Stability
  schemaVersion: string
  lastModifiedAt: string
  extractedFrom?: string
  /** Ordered, opaque source-location IDs (e.g. `repo:src/A.cs#A.Do`); separate from import ownership (`extractedFrom`). */
  sources?: string[]
  derivation?: 'determined' | 'inferred' | 'manual'
  derivedBy?: string
  corum?: NodeCorum
  properties: Record<string, unknown>
}

export interface EdgeCorum {
  ownership?: {
    /** Normalized importing spec path, distinct from source-location provenance. */
    source?: string
  }
}

/** Import-only field presence, carried through endpoint rewrites but never persisted. */
export const edgeSourceFields: unique symbol = Symbol('edgeSourceFields')
export type EdgeSourceField = 'notes' | 'sources' | 'extractedFrom' | 'derivation' | 'derivedBy'

export interface Edge {
  sources?: string[]
  [edgeSourceFields]?: readonly EdgeSourceField[]
  id: string
  from: string
  to: string
  type: EdgeType
  state: State
  stability: Stability
  notes?: string
  extractedFrom?: string
  properties?: Record<string, unknown>
  derivation?: 'determined' | 'inferred' | 'manual'
  derivedBy?: string
  corum?: EdgeCorum
  generated?: true
  /** Unresolved endpoints, each holding the reference as written. Re-derived on load. */
  pending?: { from?: string; to?: string }
  /** Set when a mutation changes the edge (e.g. soft-delete cascade). */
  lastModifiedAt?: string
}

export interface Template {
  name: string
  info: {
    version: string
    core?: boolean
    abstract?: boolean
    description?: string
    /** Capability role (field, value, type-container, enum-container, mapping); inherited via extends. */
    role?: string
  }
  extends?: string
  properties?: Record<string, unknown>
  'edge-types'?: {
    outgoing?: EdgeType[]
    incoming?: EdgeType[]
    supports?: EdgeType[]
  }
  /**
   * Provenance for edge types added by another pack's `template-extensions.yaml`:
   * direction -> edge type -> names of the packs that added it.
   */
  edgeTypeExtensions?: {
    outgoing?: Record<string, string[]>
    incoming?: Record<string, string[]>
    supports?: Record<string, string[]>
  }
  ui?: {
    icon?: string
    colour?: PackColour
    displayName?: string
    displayProperties?: string[]
    badge?: string
    nav?: {
      nestOwned?: Array<{
        section: string
        label?: string
      }>
      navGroup?: string
    }
  }
  [section: string]: unknown
}

export interface Diagnostic {
  severity: 'error' | 'warning'
  file: string
  nodeId?: string
  message: string
}

export interface Namespace {
  kind: string
  description?: string
}

export interface KindDef {
  id: string
  /** Display label. */
  label: string
  /** Optional advisory list of templates namespaces of this kind are expected to own. */
  templates?: string[]
}

export interface Graph {
  /** Merged kind registry (built-in default + pack kinds.yaml). */
  kinds?: Map<string, KindDef>
  /** Parsed declarations only; use getNamespaces() to derive current namespace membership. */
  namespaceDeclarations?: Map<string, Namespace>
  nodesById: Map<string, Node>
  edgesByFrom: Map<string, Edge[]>
  edgesByTo: Map<string, Edge[]>
  templates: Map<string, Template>
  /** Core + pack-declared edge type definitions. Absent maps fall back to core. */
  edgeTypes?: Map<string, EdgeTypeDef>
  diagnostics: Diagnostic[]
  sourceContent?: ContentMap
}

export interface LoadOptions {
  source?: GraphSource
  ref?: string
  graphPath?: string
  packsPath?: string
  strict?: boolean
}

export class LoadError extends Error {
  constructor(public readonly diagnostics: Diagnostic[]) {
    const errorCount = diagnostics.filter(d => d.severity === 'error').length
    super(`Graph load failed with ${errorCount} error(s)`)
    this.name = 'LoadError'
  }
}

export class QueryError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'QueryError'
  }
}

export { SourceError } from '../source/index.js'

export type GhostState =
  | 'local'
  | 'local-modified'
  | 'shared'
  | 'default-only'
  | 'ghost-single'
  | 'ghost-consensus'
  | 'ghost-conflict'

export interface BranchGraph {
  ref: string
  sha?: string
  isDefault: boolean
  graph: Graph
}

export type BranchLoadStatus = 'loaded' | 'failed'

export interface BranchLoadResult {
  ref: string
  status: BranchLoadStatus
  error?: string
  diagnostics?: Diagnostic[]
}

export interface OverlayNode {
  id: string
  presence: Map<string, Node>
  ghostState: GhostState
}

export interface OverlayEdge {
  id: string
  presence: Map<string, Edge>
  ghostState: GhostState
}

export interface BranchOverlay {
  viewingRef: string
  nodes: Map<string, OverlayNode>
  edges: Map<string, OverlayEdge>
}

/**
 * Emitted when a branch modifies a node under an ID the default branch has
 * since renamed — the branch edits a retired name and should rebase or apply
 * the rename before merging.
 */
export interface BranchDiffWarning {
  kind: 'retired-name-edit'
  /** The retired ID as held on the branch. */
  branchId: string
  /** The live ID it resolves to on the default branch. */
  resolvedId: string
  message: string
}

export interface BranchDiff {
  added: Node[]
  modified: Node[]
  removed: Node[]
  /** Present only when at least one warning applies. */
  warnings?: BranchDiffWarning[]
}

export interface MultiGraph {
  default: BranchGraph
  branches: BranchGraph[]
  branchResults: BranchLoadResult[]
  overlay(viewingRef: string): BranchOverlay
  diff(branchRef: string): BranchDiff
}

export type ClusterOverlayField = {
  id: string
  ghostState: GhostState
  sourceRef: string
  node: Node
}

export type ClusterOverlay = {
  viewingRef: string
  overlayRefs: string[]
  fields: ClusterOverlayField[]
}

export interface MultiLoadOptions {
  source: GraphSource
  branches?: string[]
  strict?: boolean
}

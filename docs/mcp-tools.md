# MCP tools

Corum runs as an MCP stdio server (`corum mcp`). Your agent calls these tools;
see [Working with agents](working-with-agents.md) for how they fit together.

## Client configuration

```json
{
  "mcpServers": {
    "corum": {
      "command": "corum",
      "args": ["mcp", "--no-web"],
      "env": { "CORUM_GRAPH_PATH": "/path/to/your/graph" }
    }
  }
}
```

Without a global install, use `"command": "npx"` and
`"args": ["@atolis-hq/corum", "mcp", "--no-web"]`. Other settings can be
supplied as environment variables; see [Configuration](configuration.md).

The server also exposes a `usage-guide` prompt covering graph structure,
read/write workflow, output formats and graph-completeness caveats.

## Read tools

| Tool | Description |
| --- | --- |
| `get_graph_metadata` | Template names, templates in use, edge types, the kind registry (`kinds`: id, label), each namespace's kind (`namespaces`), valid enum values. Usually the first call. `edge_types_in_use` avoids traversing types that don't exist. Pass `include_static_enums: true` for valid edge types, states, stabilities and formats |
| `get_coupling_summary` | Grouped coupling counts, boundary pairs, exact edge drill-down and architectural cycles |
| `get_graph_summary` | Node, namespace (with counts by kind) and edge counts, orphan breakdown, diagnostics |
| `search_nodes` | Fuzzy search of root nodes by ID, with template filters and property search. Accepts `queries: string[]` |
| `list_nodes` | Inventory using a `filter` of `templates`, `exclude_templates`, `namespace` (first ID segment), `kind` (namespace kind, exact match), `state`, `stability` |
| `list_templates` / `get_template` | Template summaries and full detail |
| `get_cluster` | A node's structure. Schemas and enums are collapsed into compact blocks by default; pass `collapse_schemas: false` for node-per-field output |
| `get_graph` | The semantic graph as `{ nodes, edges }`, excluding structural templates and edges by default |
| `find_paths` | Find bounded shortest chains between known nodes or namespaces |
| `get_lineage` | Traverse lineage from one or more start nodes |
| `get_linked_fields` | Visible lineage-category edges touching fields owned by a root node; optional `field` (name or full ID) limits to one field |
| `list_branches` | Branches and their load status |
| `diff_branch` | Diff a branch against the default branch |

### `find_paths`

Use this when both endpoints are known. Supply exactly one of `from` / `from_namespace` and one of `to` / `to_namespace`. Namespace selectors match exact namespaces. Results contain shortest simple paths (no repeated nodes), ordered deterministically by hop count and edge/node IDs, and only participating nodes.

- `direction`: `directed` (default) follows causal flow; `undirected` permits either orientation. Field-to-field `derived-from` runs from input to computed field. A step's `reversed: true` always means against the authored edge orientation.
- `max_depth`: default 6, capped at 15; zero returns only endpoint overlaps. `max_paths`: default 5, capped at 20. Bounds must be integers; path count must be positive.
- `edge_types` narrows visible, live edges. `node_types`, `exclude_node_types`, `namespaces`, and `exclude_namespaces` filter every node, including endpoints. Field nodes are eligible when explicitly targeted or field lineage edges are selected.
- `lean` defaults to true: nodes contain `id`, `template`, `namespace`, `state`, and `stability`. Set false for full details.
- `branch` and `format` use the usual MCP conventions. Unbranched queries reflect an active working session.

HTTP exposes the same query at `GET /api/paths`, using comma-separated filter lists, `ref` in place of `branch`, and JSON output. Unknown node IDs, unknown edge types, ambiguous selectors, and invalid bounds produce HTTP 400 or an MCP tool error. Missing namespaces or disconnected endpoints return empty paths and nodes. Retired node IDs resolve through rename aliases.

### `get_lineage`

Accepts `node_ids` (pass several in one call), `depth`, `direction`,
`edge_types`, `node_types`, `exclude_node_types`, `namespaces`,
`exclude_namespaces`, `include_dangling_edges`,
`reads_outbound_only`, `lean` and `include_edges`. By default it is lean (nodes
carry only `id`, `origin_id`, `depth`, `via_edge_type`, `via_node_id`) and
omits edges. When `direction: "both"` is requested, each node also carries
`direction` (`upstream` or `downstream`), including in lean mode. Namespace
allowlists and denylists match exact namespace values and apply during traversal;
excluded intermediate nodes stop expansion along that path.

#### Impact through read models

`get_lineage` defaults `reads_outbound_only` to `true`: upstream traversal skips
inbound reads so a shared model does not pull in every consumer during ordinary
lineage exploration. Keep the default for ordinary queries; opt into
`reads_outbound_only: false` when finding consumers affected by a read model
change. Shared models can expand results substantially.

For a modeled writer → read model ← reader path, writes points from writer to
model and reads points from reader to model. Check
`get_graph_metadata.edge_types_in_use` first: writes is supplied by the domain
pack, not a universal core edge type. When those edges are present, make these
two `get_lineage` calls, replacing the example IDs with IDs from your graph:

1. Discover read models:

   ```json
   { "node_ids": ["orders.Command.updateOrder"], "direction": "downstream", "edge_types": ["writes"], "depth": 1 }
   ```

2. Use the discovered model IDs to find consumers (batch multiple model IDs in `node_ids`):

   ```json
   { "node_ids": ["orders.ReadModel.orderSummary"], "direction": "upstream", "edge_types": ["reads"], "depth": 1, "reads_outbound_only": false }
   ```

Direction "both" runs upstream and downstream traversals independently from the
original start IDs; it cannot switch direction at the intermediate model in one
writer query. Results cover modeled relationships only: missing edges do not
prove absence of impact. Verify against the relevant clusters and source.

### Referenced type trees

Pass `expand_types: true` to `get_cluster` or `get_linked_fields` to follow outbound semantic references from data-role nodes and their owned children to other data-role nodes. Expansion includes owned fields and values and one hop of visible lineage. It never follows inbound consumers or operational targets. Cycles are visited once; at most 500 additional nodes are included, and `expansion.truncated` reports when the limit cuts off the tree.

Without this option, cluster payloads retain their existing shape. With `collapse_schemas: true`, `get_cluster` also returns compact expanded types in `types`, keyed by full node ID. Raw included nodes still require `include_descendants: true`; edge lists require `include_edges: true`. Added items omit provenance and bookkeeping. `get_linked_fields` defaults to every visible lineage-category type, including pack types; `edge_types` explicitly narrows that set and `field` filters expanded fields too.

The web equivalent is `/api/cluster?nodeId=…&expand=types`. `includeCategories=semantic,lineage` selects visible edge types by category. Node pages request these options; other views retain their existing requests.

### Tips

- Use `search_nodes` for discovery and `list_nodes` only for full inventories.
- Use `get_cluster` for one node's detail; use `get_lineage` for relationships.
- `branch` is supported on query tools when running against a Git source.
- Read tools reflect an open working session, including uncommitted changes.

## Write tools

Writes need an open session; they are thin wrappers over the mutation engine.

| Tool | Description |
| --- | --- |
| `start_changes` | Open a working session (optionally `branch`, `create`, `autosave`) |
| `apply_cluster` | Upsert a cluster document in `merge` or `replace` mode |
| `create_node` | Create a root cluster or owned child node |
| `update_node` | Patch properties, state or stability |
| `rename_node` | Rename a node, preserving identity trail metadata |
| `delete_node` | Soft- or hard-delete a node subtree |
| `create_edges` | Create explicit edges atomically |
| `update_edge` / `delete_edge` | Patch or remove an explicit edge |
| `create_fields` | Batch-create fields across schemas |
| `pending_changes` | Session journal and summary diff |
| `commit_changes` | Lint, serialise and persist |
| `discard_changes` | Abort the session |

Example sequence:

```yaml
start_changes:
  branch: feat/order-design
  create: true

rename_node:
  id: orders.Schema.invoice
  new_name: bill

pending_changes: {}

commit_changes:
  message: rename invoice schema to bill
```

Rules worth knowing:

- No write works without a session.
- `rename_node` is the only rename path.
- `apply_cluster` `replace` removes children that are absent from the document.
- `delete_node` is soft for nodes on the default branch, hard for branch-local ones.

## Output options

Every tool accepts:

- `format`: `toon` (default, most compact for models), `yaml` or `json`.
- `compact_keys: true`: shortens common keys (`id`→`i`, `template`→`t`...) to save tokens.

Node-returning tools accept `include_provenance: true` to include
`extractedFrom`, `lastModifiedAt`, `derivation` and `derivedBy`, which are
omitted by default.

### Scoped graph queries

`get_graph` accepts `filter.namespaces` (unioned with the singular `namespace`),
`kinds`, templates, exclusions, state and stability. Filters combine conjunctively.
With `include_edges: true`, set `include_boundary: true` to include inbound and
outbound one-hop peers, marked `external: true`. Boundary peers use the usual node
summary and respect `include_provenance`. No second-hop edges are included.
`edge_types` narrows visible live edges. Edges remain omitted by default.

HTTP `GET /api/graph` supports `namespaces`, `kinds`, `templates`,
`exclude_templates`, `state`, `stability`, and `edge_types` as scalar,
comma-separated, or repeated parameters. `include_boundary=true` enables the same
boundary behavior. Boolean flags also accept 1, yes and on (case insensitive);
false, 0, no and off disable them. Boundary expansion requires an active node filter.

Both surfaces accept `exclude_redundant_edges` (default false). Reduction preserves
directed reachability per declared edge category, retains cycle-internal edges,
and removes shortcuts only when a surviving path of at least two hops exists.
Parallel direct types alone do not replace one another; unknown edge types remain.
Structural node templates are excluded by default unless templates or exclusions
are explicitly selected. Structural, hidden and removed edges are always omitted.

### `get_coupling_summary`

Returns `groups`, directed cross-group `pairs`, and non-trivial strongly connected
components (`sccs`, arrays of group IDs). Choose `group_by`: `namespace` (default),
`kind`, or `template`. Optional `namespaces` and `kinds` arrays intersect to scope
participating nodes; `edge_types` narrows live visible edges. Structural, hidden,
removed and unresolved-endpoint edges do not contribute.

Groups include node/template counts, internal edge counts, inbound/outbound
cross-group edge counts and instability (outbound / total boundary edges, zero
for isolated groups). Namespace groups include their kind. Pairs include total
counts, counts by edge type and a bidirectional flag. SCCs follow authored edge
direction; singleton self-loops are internal and no topological order is returned.

Pass both `from_group` and `to_group` for exact directed boundary edges (in the
matching pair and the top-level `edges` list, empty for unknown groups).
`sample_limit` is a non-negative integer: zero/default omits samples; a positive
value returns up to that many edges per pair from adjacency traversal order.
Exact drill-down is unlimited. Groups, pairs, count keys and SCCs are sorted
lexically; returned edge lists are sorted by ID. Aggregation and SCC traversal
are O(V + E), with presentation sorting accounted for separately.

Compaction preserves user-defined keys in `countsByTemplate` and `countsByEdgeType`.
Accepts `branch`, `format` and `compact_keys` (also `compact`). Without a branch,
reads reflect the active working session; selecting that session's branch does
too. HTTP parity is available at `GET /api/graph/rollup`, with the same option
names except `ref` selects a branch, list parameters accept commas or repetitions,
and the response is JSON. Invalid rollup options return HTTP 400.

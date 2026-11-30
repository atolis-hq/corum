# Templates and packs

## Templates

A **template** defines a kind of node: which properties it accepts, what it
can own, and which edge types it may use. `APIEndpoint`, `DomainModel`,
`Schema` and `Field` are all templates. Templates live as YAML under
`.corum/packs/<pack>/templates/`.

The parts of a template that matter most:

| Key | What it does |
| --- | --- |
| `name` | Template name, used in node IDs and in `template:` |
| `extends` | Inherit from another template (`IntegrationEvent` extends `Event`) |
| `properties` | JSON Schema for the node's properties; the linter checks nodes against it |
| owned sections | Sections such as `schemas`, `fields`, `operations`. Each declares an `item-template`, and every entry becomes a child node |
| `edge-types` | Which edge types the template may use as `outgoing`, `incoming` or `supports` |
| `info.role` | Engine-level behaviour; see below |
| `ui` | Icon, colour and display properties for the web UI |

A trimmed example:

```yaml
name: DomainModel
properties:
  type: object
  properties:
    description: { type: string }
    schema: { type: string, format: node-ref }
invariants:
  item-template: Invariant
operations:
  item-template: DomainOperation
edge-types:
  outgoing: [has-field, has-value, produces]
  supports: [reads, derived-from, maps-to]
```

### Roles

Some templates declare an `info.role`: `field`, `value`, `type-container`,
`enum-container` or `mapping`. Corum's engine keys behaviour such as schema
collapsing and field lineage off roles, never template names. A template that
extends `Schema` inherits its role, so an `AvroSchema extends Schema` works with
lineage tools with no extra work.

### How node blocks become nodes

When a cluster is loaded, owned sections are materialised as child nodes with
IDs that extend the parent's, and structural edges (`has-field`, `has-value`)
are generated. See [Concepts](concepts.md#clusters).

## Packs

A **pack** is a bundle of templates, optional edge types and optional import
adapters, versioned and installed together.

```
.corum/packs/rest/
  pack.yaml          name, version, description, requires, templates, files
  templates/         one YAML file per template
  adapters/          import adapters (e.g. openapi.yaml)
  edge-types.yaml    optional extra edge types
  kinds.yaml         optional namespace kinds
```

```yaml
# pack.yaml
name: rest
version: "1.0.0"
description: "Templates for HTTP and REST services. Adapter: OpenAPI"
requires:
  - core
templates:
  - APIEndpoint
files:
  - adapters/openapi.yaml
```

Packs are loaded in dependency order, and templates are sorted by inheritance
before any graph content is parsed.

Packs can also bundle web UI plugins using `plugins` in `pack.yaml`. See
[Bundle a plugin with a pack](plugins.md#bundle-a-plugin-with-a-pack) for the
directory layout, required `files` entries and current source limits. Bundled
plugins execute JavaScript in the browser, so review them as part of deciding
whether to trust a pack.

### Official packs

| Pack | Provides | Import adapter |
| --- | --- | --- |
| `core` | `Schema`, `Field`, `EnumDefinition`, `EnumValue`, `Mapping`. Required by everything else | - |
| `domain` | `DomainModel`, `DomainOperation`, `Command`, `ReadModel`, `ValueObject`, `Invariant` | - |
| `rest` | `APIEndpoint` | OpenAPI |
| `messaging` | `Event`, `DomainEvent`, `IntegrationEvent` | AsyncAPI |
| `handlers` | Optional `Handler`, `CommandHandler`, `EventHandler` | - |
| `extract` | Interchange format schema (not installed by default) | `corum` interchange files |

The domain pack also provides the semantic `writes` edge type, from a state-changing
command to a read model. Its bidirectional traversal supports finding a read model’s
writers. Read models can own `DomainOperation` entries in an `operations` section.

The optional handlers pack depends only on `core`; it can be used with domain,
messaging, both or neither. Install it with `corum pack install handlers`.
`Handler` is abstract; `CommandHandler` and `EventHandler` inherit its description
property and edge contract: outgoing `calls`, `reads`, `triggers`, `produces`, and
incoming `triggers`. The domain-specific `writes` edge is not part of this contract.
To let handlers write read models when `domain` is installed too, add it with a
[template extension](#template-extensions).

### Installing and listing

```bash
corum pack install domain            # latest
corum pack install domain@v0.1.5    # a specific tag
corum pack install ./packs/my-pack # copy a local pack
corum pack install my-pack --path ./packs/my-pack
corum pack list
```

Installing downloads the pack into `.corum/packs/`, adds it to
`.corum/graph/graph.yaml` and records it in `.corum/packs.yaml`.
`corum init` installs `core`, `domain`, `rest` and `messaging`.

### Custom edge types

A pack can add edge types in `edge-types.yaml`. Each needs a `category`
(`structural`, `semantic` or `lineage`) and may declare a `properties` schema
for data carried on the edge. Set `traversal: outbound-only` to stop tools
following the type backwards from its target (as core `reads` and `uses-type`
do); the default is `bidirectional`. Core types cannot be overridden. The category
decides how tools treat the type: summary counts, lineage defaults and
collapse filtering.

Lineage types may declare `flow: forward` (data flows from `from` to `to`) or `flow: reverse`, plus `labels.outgoing` and `labels.incoming` for field-lineage trays. Missing flow defaults to forward; missing labels use the type name. Invalid flow values or non-string labels are load errors. For example:

```yaml
edge-types:
  computed-from:
    category: lineage
    flow: reverse
    labels:
      outgoing: computed from
      incoming: computes
```

Field traversal and path finding use flow metadata. Root-level relationships retain their authored direction. Node pages show visible semantic connections except references to data-role nodes, which appear in schema/enum cards instead. Inherited template roles work the same as direct roles.

An edge type may also set a display `colour` and a `line` style for the web UI:

```yaml
edge-types:
  publishes:
    category: semantic
    colour: "#0f766e"            # or { light: "#0f766e", dark: "#5eead4" }
    line:
      dash: "5 5"                # optional SVG dash pattern
```

Edge types without a colour use the theme's `--edge-default`. See
[Pack colours](styling.md#pack-colours).

### Template extensions

A pack can add edge types to a template that another pack defines, using an
optional `template-extensions.yaml` at the pack root. Each top-level key is the
target template; only `edge-types` can be extended, with `outgoing`, `incoming`
and `supports` lists:

```yaml
# my-pack/pack.yaml
name: my-pack
version: "1.0.0"
requires: [core, domain, handlers]
templates: []
files: [template-extensions.yaml]
```

```yaml
# my-pack/template-extensions.yaml
Handler:
  edge-types:
    outgoing: [writes]
```

Rules:

- Extensions are applied at load, after every pack is loaded and `extends` is
  resolved, so the order packs load in does not matter.
- Extensions only add. Adding a type that is already declared does nothing, and
  nothing can be removed or redefined.
- The target template and every edge type must exist in the installed packs
  (`requires` is not enforced, so a missing pack shows up as one of these
  errors). Unknown keys, empty entries and hidden edge types such as
  `renamed-from` are errors too. Errors are load diagnostics; strict mode throws.
- Subtypes see an extension the same way they see the base's own edge types: a
  template with no `edge-types` block of its own inherits the nearest one. An
  extension on `Handler` therefore covers `CommandHandler` and `EventHandler`,
  but not a subtype that declares its own `edge-types` block. Extend that
  subtype directly instead.
- `get_template` and `/api/templates` report `edgeTypeExtensions`: for each
  direction, the packs that added each edge type (for example
  `outgoing: { writes: [my-pack] }`).
- Remote installs fetch only files listed in `pack.yaml` `files`, so list
  `template-extensions.yaml` there. `corum pack install --path` copies the whole
  directory, which makes this a good way to keep team conventions in your own
  repository without forking a published pack.

#### Example: handlers that write read models

The `handlers` pack depends only on `core`, so it leaves out the domain-specific
`writes` edge type. With `handlers` and `domain` both installed, the local pack
above (kept in this repository as `fixtures/handlers-writes-pack`) lets
`CommandHandler --writes--> ReadModel` edges lint without the
`edge type 'writes' is not declared as outgoing or supported by template
'CommandHandler'` warning. Install it from wherever your team keeps it (the path
below is illustrative):

```bash
corum pack install handlers-writes --path ./packs/handlers-writes
```

### Template colours

`ui.colour` on a template is either one `#rrggbb` string used in every theme, or
`{ light: "#rrggbb", dark: "#rrggbb" }` to choose per colour scheme. A string
works everywhere. The UI derives tinted backgrounds, borders and readable text
from the colour for each theme; use the object form when one colour cannot meet
contrast in both. The linter warns about malformed colours.

### Custom kinds

Every namespace (the first segment of a node ID) has one **kind**, which
classifies it and decides how tools label it. A pack can declare kinds in an
optional `kinds.yaml`:

```yaml
kinds:
  journey:
    label: Journey          # display label, required
    templates: [Journey, Step]   # optional, advisory
```

- Kind ids are free strings matched exactly, including case and punctuation.
- The `core` pack declares `component` (label `Component`). It is the built-in
  default, so it exists even when no pack declares kinds.
- Redeclaring a kind with an identical definition in another pack is fine;
  redeclaring it with a different definition is an error diagnostic.
- A namespace whose declared kind is not in the registry still loads. Lint
  warns, and the kind id is shown as its label.
- If a kind lists `templates`, lint warns when a namespace of that kind owns
  other templates. This is advisory only; the loader and write path never
  enforce it. `component` is unrestricted.
- A malformed `kinds.yaml` is an error diagnostic and does not stop loading.

Kinds are classification and display metadata only. Engine behaviour keys off
template roles, never kinds.

### Writing your own pack

Create a directory under `.corum/packs/`, give it a `pack.yaml` and templates,
and list it under `templatePacks` in `.corum/graph/graph.yaml`. Start by
extending a core template (for example `extends: Schema`) rather than
defining a new one, so you inherit its roles and behaviour. Run `corum lint` to
check the result. You can also ask your agent to draft a template, using
`list_templates` and `get_template` to study the existing ones.

> **Status:** pack authoring, the registry and versioning are still being
> developed. Expect details of `pack.yaml` and the registry to change.

Local pack installs copy the directory into `.corum/packs/<name>` and record its resolved absolute source path in `.corum/packs.yaml`. Reinstalling replaces the installed copy; source edits take effect only after reinstalling. The source must contain `pack.yaml` with a `templates` array and the declared files. Symbolic links and overlapping source/destination directories are rejected.

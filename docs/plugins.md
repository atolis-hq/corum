# UI plugins

Plugins add pages and links from node pages to the [web UI](web-ui.md). A plugin
is a directory containing a `plugin.yaml` manifest and a browser ES module.
It can be installed separately or bundled with a [template pack](templates-and-packs.md).
No build step is required. Style a plugin with the documented tokens and standard classes in
[Styling](styling.md) so it follows every theme; `corum plugin validate` warns about colour literals and visual
inline styles.

**Trust:** plugins run arbitrary JavaScript with the full privileges of the
web page. They are not sandboxed. Only install plugins, including plugins
bundled in packs, from sources you trust; treat installation like installing
a software package.

## Configure plugins

For a filesystem source, register plugins in the graph's `graph.yaml`
(normally `.corum/graph/graph.yaml`), not `.corum/config.yaml`:

```yaml
# Add these entries alongside the graph's existing metadata and templatePacks.
plugins:
  - path: ../plugins/node-list
  - id: graph
    enabled: false
```

Paths are relative to the directory containing `graph.yaml`. In this example,
`../plugins/node-list` points to `.corum/plugins/node-list/`. It must contain
`plugin.yaml`; merely copying a standalone plugin into `.corum/plugins/`
does not register it. Absolute filesystem paths are also accepted, but
relative paths are easier to share in Git.

Each list entry has one of two forms:

| Entry | Effect |
| --- | --- |
| `{ path: ../plugins/node-list }` | Register a standalone plugin directory |
| `{ id: node-list, enabled: false }` | Disable a discovered plugin by its manifest ID |

Keep registration and overrides in separate entries. Overrides apply to
built-in, pack-bundled and standalone plugins. Plugins are enabled by default;
remove the disabling entry, or change its `enabled` value to `true`, to enable
one again. Enabling does not bypass version or template requirements.
Configuration applies to everyone using this graph, with no per-user toggle.

The built-in Graph page has ID `graph`. Disabling it removes its navigation
entry and its "View in graph" node actions, along with any namespace actions it contributes. The built-in Explorer has ID
`explorer`. Disabling it removes its navigation entry and the namespace tree
beside node pages; the Dashboard and the generic node pages (`#/node?id=…`)
keep working. The Dashboard is a host feature and cannot be disabled through
plugin configuration.

The Explorer's canonical URLs are `#/p/explorer/namespaces` (the landing page
with the tree) and `#/p/explorer/namespace?name=<namespace>` (a namespace
overview); both accept a leading branch segment like any plugin route. The
older `#/namespaces` and `#/namespace?name=<namespace>` URLs still work as
redirects to those pages while the Explorer is enabled, keeping the branch and
`name`. With the Explorer disabled they show the host's "Plugin unavailable"
page. `#/node?id=…` and `view=explorer` are unchanged.

Plugin IDs must be unique. Discovery visits built-ins, pack plugins, then
standalone plugins; a duplicate is logged and the first discovered plugin is
kept. A standalone plugin cannot replace a built-in by reusing its ID.

Restart the server after configuration changes, then reload the browser.
Alternatively, use the UI's Reload control, or run with the file watcher
enabled (`CORUM_FILE_WATCHER=true`), to re-resolve the plugin list without a
restart.

### Current source and tooling limits

Custom plugins and `graph.yaml` overrides work with filesystem and Git sources.
Git sources discover pack-bundled and standalone plugins from the default branch.
Each plugin list or asset request pins one commit, including template compatibility
checks. Branch and overlay views use that same default-branch plugin set. New
default-branch commits are picked up by reloads; asset ETags track content changes.
Only allowed asset types are served, never YAML, and Git symlinks are rejected.

If a declared plugin directory or `plugin.yaml` is missing at that commit, its
unavailable entry uses the exact declared path as both ID and displayed name.
The reason includes that path and the short commit SHA. Once the manifest exists,
the entry uses its real manifest ID. Because the declared path is not a manifest
ID, `/api/plugins` can list an unavailable entry and a different, valid plugin
under the same `id`; the valid plugin is the one that is served. If the
default-branch graph fails to load, built-in and template-free plugins keep
working. The default-branch commit is resolved once per reload (not per request), so plugin requests do no git work and one request always sees one commit. A reload whose plugin state cannot be built fails as a whole and is retried on the next poll, so the graph and plugins never point at different commits. If no state could be built at startup, built-ins are served and the build is retried on later requests (at most every few seconds); plugin errors are logged once per commit. For local plugin development, use
`source: file` (see [Configuration](configuration.md)).

Use `corum plugin init` and `corum plugin validate` (see
[Scaffold and validate](#scaffold-and-validate)) to create and check a plugin.
There is no `corum plugin update` command yet. Create and register directories
as described here, or use development mode below. Development plugins
(`corum web --plugin-dir`) load from local disk for any graph source;
registered custom plugins on Git sources are covered by #168. SDK type declarations are shipped; see
[Type checking and editor support](#type-checking-and-editor-support).

With `CORUM_FILE_WATCHER=true`, saving `.js`, `.mjs` or `.css` inside a registered standalone plugin directory refreshes asset revisions and reloads connected browsers without reloading graph data.

## Namespace actions

Declare `contributes.namespaceActions` to add quick action links beside Explorer's namespace heading and kind pill:

```yaml
contributes:
  pages:
    - { id: map, title: Map, mount: mount }
  namespaceActions:
    - { id: namespace-map, label: View namespace map, icon: network, appliesToKinds: [component], page: map, param: component }
```

Each `PluginNamespaceAction` requires `id`, `label` and `page` (a page declared by the same plugin). `icon`, `param` and `appliesToKinds` are optional. Kinds match the namespace's resolved kind, defaulting to `component`. An omitted or empty list, or a list containing `*`, matches all kinds. Only enabled plugins contribute links.

Links preserve the viewed branch and pass the namespace as the query value. `param` defaults to `namespace`; the example explicitly uses `component`. The route is `#/<branch?>/p/<pluginId>/<page>?<param>=<namespace>`, with query values and branch encoded.

`ctx.namespaceLinks(namespace, kind)` returns `NodeLink[]` for matching enabled contributions, including labels, icons and hrefs. Custom namespace views can render these with the standard `quick-links` and `quick-link` classes.

## Development mode

Run a plugin from an unpacked directory without registering it:

```bash
corum web --plugin-dir ./my-plugin
```

The option is repeatable. Each directory must contain a `plugin.yaml`; a missing
one stops startup. The plugin is listed in `/api/plugins` with origin `dev`, and
its pages and actions work like any other plugin's. Nothing is written to
`graph.yaml`, and there are no new graph configuration options.

- **Live reload:** changing any file in a `--plugin-dir` directory refreshes the
  plugin list and reloads the browser page. This watcher runs whenever the
  option is set; it does not need `CORUM_FILE_WATCHER`. A manifest that becomes
  invalid is logged and the server keeps running; fix it and the plugin returns.
- **Same ID as an installed plugin:** a development plugin replaces a registered
  or pack plugin with the same ID for that run. The replaced plugin is listed as
  unavailable ("shadowed by development plugin at ...") and a startup warning
  names both directories. It cannot replace a built-in plugin, and with two
  `--plugin-dir` plugins of the same ID the first wins and the second is listed
  as unavailable.
- **Overrides:** a `graph.yaml` `enabled: false` override still disables a
  development plugin by ID.
- **Sources:** works with filesystem and Git sources; the directory is always
  read from local disk.
- **Security:** the same serving rules apply (allowed asset types only, never
  YAML, no traversal or symlink escape).

## Scaffold and validate

```bash
corum plugin init my-plugin            # writes ./my-plugin
corum plugin validate ./my-plugin      # checks it
corum web --plugin-dir ./my-plugin     # runs it
```

**`corum plugin init <id> [--dir <path>] [--theme]`** writes `plugin.yaml` and `index.js`
(one page and one node action, the same as the example below) into `./<id>`,
or into `--dir`. It refuses an existing non-empty directory and an invalid ID
(`^[a-z0-9-]+$`), and in both cases writes nothing and exits 1. `engines.corum`
is set to the running Corum minor version; adjust it before publishing. The
page is at `#/p/<id>/home`.

**`corum plugin validate [dir] [--graph <path>]`** checks the directory
(default: the current one) with the same rules the server applies: manifest
structure, `engines.corum` against the running version, and `requires.templates`
against the loaded graph. It prints one `[ERROR]` line per problem on stderr and
a summary on stdout. A `main` file that does not exist is reported as a
`[WARN]` and does not fail validation.

| Exit code | Meaning |
| --- | --- |
| 0 | Valid |
| 1 | The manifest, engine range or required templates are invalid |
| 2 | Setup failure: directory or `plugin.yaml` missing, or the graph cannot be loaded |

## Create a working plugin

`corum plugin init` is the faster path; this section explains what it
generates.

This example adds a **Node list** page and an **Open node list** action on
node pages. It needs an existing, loadable filesystem graph, such as one
created by `corum init`.

### 1. Create the files

```text
.corum/
  graph/
    graph.yaml
  plugins/
    node-list/
      plugin.yaml
      index.js
```

Create `.corum/plugins/node-list/plugin.yaml`:

```yaml
id: node-list
version: "0.1.0"
engines:
  corum: ">=0.1.0 <0.2.0"
main: ./index.js
contributes:
  pages:
    - id: home
      title: Node list
      icon: list
      order: 30
      mount: mountNodeList
  nodeActions:
    - id: open-list
      label: Open node list
      appliesTo: ["*"]
      page: home
```

The compatibility range above targets Corum 0.1.x. Set `engines.corum` to the
versions you have tested when publishing your own plugin.

Create `.corum/plugins/node-list/index.js`:

```js
export function mountNodeList(el, ctx) {
  const content = document.createElement('section')
  content.className = 'node-list-page'
  const title = document.createElement('h1')
  title.textContent = 'Node list'
  const focus = document.createElement('p')
  const list = document.createElement('ul')
  content.append(title, focus, list)
  el.replaceChildren(content)

  let disposed = false
  let request = 0

  async function render() {
    const current = ++request
    focus.textContent = ctx.params.get('id')
      ? `Opened for: ${ctx.params.get('id')}`
      : 'Choose a node to open its view.'
    try {
      const nodes = await ctx.api.get('nodes')
      if (disposed || current !== request) return
      list.replaceChildren()
      for (const node of nodes) {
        const item = document.createElement('li')
        const link = document.createElement('a')
        link.href = ctx.hrefForNode(node.id)
        link.textContent = node.id
        item.append(link)
        list.append(item)
      }
    } catch (error) {
      if (!disposed && current === request) ctx.onError(error)
    }
  }

  const unsubscribe = ctx.subscribe(() => { void render() })
  void render()
  return () => {
    disposed = true
    unsubscribe()
    el.replaceChildren()
  }
}
```

The page uses `textContent` for graph values, gets data through `ctx.api` and
creates node links through the host. It also handles query changes and ignores
responses that arrive after cleanup or a newer request.

### 2. Register and run it

Add the standalone registration to `.corum/graph/graph.yaml`, preserving the
file's existing contents (append to `plugins` if it already exists):

```yaml
plugins:
  - path: ../plugins/node-list
```

Start the web UI from your project directory:

```bash
corum web --graph .corum/graph
```

Open `http://localhost:3000/#/p/node-list/home`. **Node list** should appear
in the navigation rail and list the graph's top-level nodes. An empty graph
produces an empty list. Open a node page and choose **Open node list** in its
**Open in** menu; the plugin receives that node's ID in `ctx.params.get('id')`.
You can also test the parameter directly with
`#/p/node-list/home?id=orders.DomainModel.order`.

### 3. Edit and reload

After editing JavaScript or CSS, reload the browser to load the new module.
After editing registrations or manifests, restart the server and reload the
browser, or use the UI Reload control followed by a browser reload. Plugin
modules are cached within a browser page; navigating away and back does not
reload their code.

The plugin list is resolved at startup and again when plugins or packs change.
With the file watcher enabled (`CORUM_FILE_WATCHER=true`), editing `graph.yaml`,
a file in one of the graph's template packs, or a standalone plugin's
`plugin.yaml` re-resolves the plugin list, and the page reloads if the list
changed. Editing graph data (node files) does not re-resolve plugins. The
watcher does not provide JavaScript/CSS hot reload, so edits to a plugin's
other files need a browser reload. Update a plugin by replacing its directory
contents, then reload as above.
To uninstall a standalone plugin, remove its `path` registration and any
associated override before deleting the directory.

## Manifest reference

| Field | Required | Meaning |
| --- | --- | --- |
| `id` | Yes | Stable, unique ID matching `^[a-z0-9-]+$`; used in routes and asset URLs |
| `version` | Yes | Plugin version string; use semver. Display metadata, not a cache key |
| `engines.corum` | Yes | Semver range supported by the plugin; incompatible or invalid ranges make it unavailable |
| `main` | Yes | Relative `.js` or `.mjs` entry point inside the plugin directory; use forward slashes |
| `requires.templates` | No | Exact template names that must exist in the loaded graph; defaults to `[]` |
| `contributes.pages` | No | Page contributions; defaults to `[]` |
| `contributes.nodeActions` | No | Node action contributions; defaults to `[]` |
| `contributes.themes` | No | Theme contributions (see [Themes](#themes)); defaults to `[]` |
| `contributes.layouts` | No | Layout contributions (see [Layouts](#layouts)); defaults to `[]` |

For example, a plugin that needs the domain pack can declare:

```yaml
requires:
  templates: [DomainModel]
```

Requirements check availability; they do not install packs. A template
requirement is distinct from the matching rules for `opens` and `appliesTo`.

### Themes

A plugin or pack can contribute themes. They appear in **Settings → Theme** and restyle the whole UI, pack colours
included, with no host change. Light and dark are delivered this way by the built-in `themes` plugin, which also ships
`high-contrast`, the worked example below.

```yaml
contributes:
  themes:
    - { id: high-contrast, label: High contrast, colorScheme: light, css: ./high-contrast.css }
```

| Field | Required | Meaning |
| --- | --- | --- |
| `id` | Yes | `^[a-z0-9-]+$`, unique. `system` is reserved. The theme is applied as `data-theme="<id>"` |
| `label` | Yes | Name shown in Settings |
| `colorScheme` | Yes | `light` or `dark`: the browser `color-scheme`, and what **System** matches against `prefers-color-scheme` |
| `css` | Yes | Relative `.css` path inside the plugin directory |

`high-contrast.css` sets documented tokens in one `:root` block, optionally naming colours with private `--c-*`
primitives:

```css
:root {
  --c-ink: #000000;
  --c-paper: #ffffff;

  --background: var(--c-paper);
  --foreground: var(--c-ink);
  --border: #595959;
  --border-strong: var(--c-ink);
  /* ...every other documented token (web/sdk/tokens.json)... */
}
```

Rules (details in [styling](styling.md#themes)):

- A theme sets documented tokens only. Any other custom property is reported and ignored; the rest still applies. A
  selector other than `:root`, an `@import`, `url()` or an escape rejects the file. No JavaScript.
- The server serves a sanitised copy scoped to `html[data-theme="<id>"]`; the browser never receives your file as written.
- The first registered theme with an id wins (built-ins, then pack plugins, then standalone and development plugins), so
  `light` and `dark` cannot be replaced. A duplicate is reported in the server log and, within one plugin, by
  `corum plugin validate`.
- **System** picks the first registered theme whose `colorScheme` matches `prefers-color-scheme` (light defaults when none
  does). A stored choice whose plugin is disabled or removed behaves as **System**; it is not rewritten.
- A theme from a third-party plugin is in the page before first paint, but the host learns it is registered only after
  the plugin list loads, so a stored choice that is no longer registered may repaint once.

`corum plugin init <id> --theme` adds a starter `theme.css` (a copy of the light tokens) and the manifest entry;
`corum plugin validate` rejects an unsafe theme file and warns about undocumented or missing tokens.

### Layouts

A plugin can contribute layouts. They appear in **Settings → Layout**, independent of the theme. The host's own
`default` layout is always available; the built-in `layouts` plugin ships `compact` (narrower rail, tighter spacing).

```yaml
contributes:
  layouts:
    - { id: compact, label: Compact, css: ./compact.css }
```

| Field | Required | Meaning |
| --- | --- | --- |
| `id` | Yes | `^[a-z0-9-]+$`, unique. `default` is reserved. The layout is applied as `data-layout="<id>"` |
| `label` | Yes | Name shown in Settings |
| `css` | Yes | Relative `.css` path inside the plugin directory |

```css
[data-layout="compact"] {
  --nav-width: 64px;
  --density: 0.75;
}
```

Rules (details in [styling](styling.md#layouts)):

- A layout sets only `--nav-width` (48px to 120px), `--content-max` (`none` or 480px to 2400px) and `--density`
  (0.5 to 1.5). Any other declaration, or an out-of-range value, is reported and ignored; the rest still applies.
- The only selector is the root, `[data-layout="<id>"]`. A descendant selector, an `@import`, `@media`, `url()` or an
  escape rejects the file. A layout cannot hide, reorder or replace host regions or change plugin markup. No JavaScript.
- The server serves a sanitised copy at `/api/layouts.css`. The first registered layout with an id wins.
- The choice is stored as `corum:layout`. A stored layout that is no longer registered behaves as `default`; it is not
  rewritten.

`corum plugin validate` rejects an unsafe layout file and warns about ignored declarations.

### Pages and node actions

Every page requires an `id` (unique within the plugin), `title` and `mount`.
`mount` must name a function exported by `main`. Optional `icon` is a Font
Awesome solid icon name without `fa-`; optional numeric `order` defaults to
100. Navigation sorts pages by ascending order, then title, after the host
items. Use simple URL-safe page IDs such as `home` or `map`.

Optional page fields for master-detail screens such as the Explorer:

- `nav: false` keeps the page out of the navigation rail (it is reached by
  links). Default `true`.
- `sidebar` names an export that mounts a navigation panel in the host's list
  pane beside the page. The panel stays mounted while the user moves between
  the plugin's pages and node pages, and is mounted with the same `ctx`.
- `nodeSidebar: true` (with `sidebar`) also shows the panel beside the host's
  node page; the first such enabled page, by `order`, wins. The page's rail
  entry is highlighted while a node is open.
- `detail: true` (with `sidebar`) marks the page as the detail half of the
  layout: on narrow screens it replaces the panel, with a Back button.
- `settings: { label: "..." }` adds an entry with that label to the host's Settings
  menu that opens the page. Use it for secondary pages such as the built-in style
  guide, usually together with `nav: false`. Add `debugOnly: true` (optional,
  default `false`) to list the entry only while the user's Debug mode is on; the
  page itself stays reachable by URL.
- `legacyPaths` lists retired host routes that redirect to this page, keeping
  the branch and query parameters, while the plugin is enabled. Only the retired
  Explorer routes `/namespaces` and `/namespace` are accepted; host routes such
  as `/node` and `/dashboard` cannot be claimed and always win. If the plugin is
  unavailable the host shows its "Plugin unavailable" page for those routes.
  When several plugins claim a path, an enabled one wins, otherwise the first
  registered.

An optional `opens` list claims templates or roles that the page can display:

```yaml
contributes:
  pages:
    - id: map
      title: Journeys
      mount: mountJourneyMap
      opens: [Journey, type-container]
  nodeActions:
    - id: view-journey
      label: View in journey
      icon: route
      appliesTo: [DomainModel]
      page: map
      param: focus
      menu: true
      quick: [header, relations]
```

`opens` and `appliesTo` match a template's name, its inheritance chain and its
resolved role. For an owned child, the host uses its owning cluster root's
template for matching, including when the child is linked in a connection row.
Node actions additionally support `"*"` for all nodes. Each
action needs `id`, `label` and `page`; supply `appliesTo` to select nodes
(an omitted or empty list matches none). `page` must name a page declared in
the same plugin. Actions are generated links, with no action handler export.

`param` defaults to `id`; the example instead supplies the node ID as
`ctx.params.get('focus')`. Optional `quick` accepts only `header` and
`relations`: these add icon shortcuts beside a node title or on connection
rows. Connection shortcuts match and target the linked node. Supply an `icon`
for quick links.

`menu` separately controls whether an action appears in **Open in** menus,
both in node headers and on connection rows. It defaults to `true`; set
`menu: false` for a shortcut-only action. `quick` never changes menu membership.

| Settings | Result |
| --- | --- |
| `menu` omitted, no `quick` | Menu entry only |
| `menu: true`, `quick: [header, relations]` | Menu entry and icons in both places |
| `menu: false`, `quick: [header]` | Header icon only |
| `menu: false`, no `quick` | No visible action |

Declare one action when the same destination should appear in both the menu
and quick links: `quick` adds shortcuts for that action, so no second action
is needed. Two actions targeting the same page create two menu entries if both
allow menu display, even if they differ only in label or query parameter.

Connection rows show icons only for actions that opt into `relations`, plus an
**Open in** overflow menu listing matching page claims and menu-enabled actions.
The menu and shortcuts target the linked node, preserving the viewed branch.
A menu-only action therefore remains accessible from a connection row without
adding an icon. The host hides the overflow trigger when it has no destinations.
Page claims through `opens` remain menu destinations independently of `menu`.

## Mount lifecycle and context

The host lazily imports `main` on first use of a page, then calls its named
export as `mount(el, ctx)`. Mount synchronously into `el` and return a cleanup
function. Start asynchronous work inside the handler, rather than making the
mount function itself `async`. Clean up subscriptions, listeners, timers and
framework roots when the host calls the returned function.

The host remounts when the plugin, page or viewed branch changes. Query-only
navigation does not remount; subscribe to changes and read the live context.

| Context member | Use |
| --- | --- |
| `ctx.route` | Parsed route, including `pathname`, `branch` and `params` |
| `ctx.params` | Current query parameters as `URLSearchParams` |
| `ctx.branch` | Branch segment in the route, if present |
| `ctx.viewingRef` | Viewed branch ref; `null` for filesystem sources |
| `ctx.templates` | Loaded template metadata |
| `ctx.revision` | Data revision, a number the host increments each time the graph reloads (file watcher, git poll, manual reload) |
| `ctx.overlayRefs` | Branch refs whose changes the user is overlaying on the viewed branch (empty when none) |
| `ctx.api.get(path, params)` | Fetch parsed JSON from an API endpoint; throws on non-2xx responses |
| `ctx.navigate(hash)` | Navigate to a hash URL |
| `ctx.hrefForNode(id, options)` | Resolve a node destination; optional `{ via: 'plugin-id', page: 'page-id' }` selects a plugin page |
| `ctx.nodeLinks(id)` | Quick-link and **Open in** entries for a node, as `{ quick: { header, relations }, menu: { explorerHref, destinations, actions } }`. Each link is `{ key, pluginId, id, label, icon, href }`; `explorerHref` (the Explorer view, `#/node?id=…&view=explorer`, which never redirects to a plugin) is non-null only when a plugin page claims the node. A child node resolves through its owning root and keeps its own ID in every href. |
| `ctx.openNode(id, options)` | Navigate using the same resolution as `hrefForNode` |
| `ctx.hrefForPage(params, options)` | Build a URL for this plugin, preserving the viewed branch; optional `{ page: 'map' }`, otherwise the current page |
| `ctx.subscribe(listener)` | Listen for route/query, viewed-ref, template, `overlayRefs` or `revision` changes; returns an unsubscribe function |
| `ctx.onError(error)` | Report an asynchronous failure to the host's error panel for this mount |

Use `ctx.api.get('nodes', { template: 'DomainModel' })` or
`ctx.api.get('/api/graph')` for graph data. Parameters can be an object,
`URLSearchParams` or a list of pairs. The client supplies the viewed `ref`
unless explicitly provided. Other existing read endpoints include
`/api/templates`, `/api/cluster`, `/api/search` and `/api/lineage`; plugins do
not add server endpoints. Use the context API rather than building fetch URLs
so requests retain the viewed branch.

`/api/lineage` accepts `node_ids`, `edge_types`, `node_types`,
`exclude_node_types`, `namespaces` and `exclude_namespaces` as scalar, repeated-key
or comma-separated query values. Values are trimmed and empty entries ignored.
Unknown edge types return HTTP 400. Template and exact namespace filters apply
during traversal, so excluded intermediate nodes stop that path.

### Refreshing after a graph reload

When the graph reloads, the host increments `ctx.revision` and notifies
`ctx.subscribe` listeners. The page is not remounted: query-state, scroll and
local state survive. Plugin pages refresh the same way host screens do. In
React, `useApi(path, params)` from `corum:ui/react` fetches through `ctx.api.get`
and refetches automatically when the path, params, viewed ref or revision
changes. It returns `{ data, error, loading, refresh }`, ignores out-of-date
responses, keeps the previous `data` while a refresh for the same request is
in flight, and reports failures in `error` instead of throwing. Plain DOM
plugins subscribe and refetch when `ctx.revision` changes.

```js
import { html } from 'corum:ui'
import { useApi } from 'corum:ui/react'

const Nodes = () => {
  const { data, error, loading } = useApi('nodes', { template: 'DomainModel' })
  if (error) return html`<p>${error.message}</p>`
  return loading && !data ? html`<p>Loading</p>` : html`<p>${data.length} nodes</p>`
}
```

### Routing and opening nodes

Plugin pages use `#/p/<plugin-id>/<page-id>?...`, with an optional leading
branch segment. `p` is reserved by the router, so a branch literally named
`p` cannot be addressed through the web UI.

Use `ctx.hrefForPage({ id: nodeId })` for links within your plugin. Use
`ctx.hrefForNode(nodeId)` for general node links, or `ctx.openNode(nodeId)`
for programmatic navigation. The host resolves a child node through its owning
root for `opens` matching, while passing the original node ID to the page.
With one matching page, it opens that page; with several, the generic node
page shows an **Open in** chooser; with none, it opens the generic node page.
Only enabled, available plugins participate. Adding `opens` therefore changes
where normal node links lead; omit it when you only want an optional action.

The resolved link is the one that picks the primary plugin view. The host's
built-in node page (the Explorer view) is always available at
`#/node?id=<id>&view=explorer`, which never redirects to a plugin, even with a
single claimant; the **Open in** menu's "Explorer view" entry uses it, and
`hrefForExplorerView(nodeId, { branch })` builds it. Plugin pages shown for a
node should include `<NodeLinks nodeId=... surface="header" />` so users can
reach the other views.

Direct plugin URLs bypass that choice. A link to a disabled, unavailable or
removed plugin shows the host's unavailable page. Retain the node ID under
`id` in a direct link if you want that page to offer a generic node-page link.

## SDK, libraries and styling

Plain DOM plugins need no imports. React plugins use host-provided modules:

```js
import { html, StateTag } from 'corum:ui'
import { mountReact, useCtx } from 'corum:ui/react'

function Page() {
  const ctx = useCtx()
  return html`<section className="node-list-page">
    <h1>Node list</h1>
    <p>${ctx.params.get('id') ?? 'No node selected'}</p>
    <${StateTag} state="proposed" />
  </section>`
}

export const mountNodeList = mountReact(Page)
```

This can replace the example's `index.js` without changing its manifest.
`mountReact(Component)` handles mounting and cleanup. The component receives
`ctx` as a prop; `useCtx()` also exposes it to descendants. Both update when
the context changes. `html` is htm bound to React, so JSX is unnecessary.
If you use JSX or TypeScript, compile it yourself to browser ES modules.

`corum:ui/react` exports `mountReact`, `useCtx`, `useApi`, `CtxProvider` and the node link
components. `NodeLinks({ nodeId, surface })` renders the quick icons for
`surface` (`'header'` or `'relations'`) followed by the **Open in** menu button,
the same controls the host shows on node pages and connection rows.
`QuickLinks({ nodeId, surface })` and `OpenInMenu({ nodeId })` render the two
parts separately; each renders nothing when it has no entries. They read
`useCtx()`, so they work in any component under `mountReact`, or under
`CtxProvider ctx=${ctx}` for a ctx you hold yourself:

```js
import { html } from 'corum:ui'
import { NodeLinks } from 'corum:ui/react'

const Heading = ({ nodeId }) => html`<h2>${nodeId} <${NodeLinks} nodeId=${nodeId} surface="header" /></h2>`
```

The components use the host's `quick-links`, `quick-link`, `open-in`,
`open-in-trigger`, `open-in-menu`, `open-in-item` and `open-in-sep` CSS classes;
these are the styling hooks. The `ok` test fixture plugin
(`test/fixtures/plugins/ok`) demonstrates them together with `SchemaCard`.

`corum:ui` also exports three state panels that use the host's own markup:
`ErrorPanel({ message, title?, testId?, className?, style? })` (a warn-coloured
message with an optional `h1` title and `data-testid`),
`LoadingPanel({ message?, className?, style?, innerStyle? })` (message defaults
to "Loading…") and `EmptyState({ className?, children })`. The caller supplies
the wording.

```js
import { html, ErrorPanel, LoadingPanel, EmptyState } from 'corum:ui'
const loading = html`<${LoadingPanel} message="Loading nodes..." />`
const failed = html`<${ErrorPanel} title="Failed" message="Could not load" testId="my-error" />`
const empty = html`<${EmptyState}>Nothing here yet.<//>`
```

`corum:ui` exports `html` and shared components including `Icon`, `StateTag`,
`StabilityTag`, `Chip`, `TemplateBadge`, `RelationRow`, `RelationList`, `PropertyValue`, `PropertiesTable`,
`SchemaCard` and `BrandMark`, plus the helpers `getDisplayName(id)` (the last
segment of a node ID) and `kindColour(kind)` (a stable colour per node kind, as a
`var(--kind-N)` token reference). Pack colours reach plugins as custom properties:
`edgeTypeStyle(type)` returns the `--edge-colour` / `--edge-dash` properties for an
edge type and `templateColourStyle(...templates)` returns `--node-colour` for a
template (later names are fallbacks). Spread them into `style` next to the
`edge-coloured` / `node-coloured` class and use the derived `--edge-tint`,
`--edge-border`, `--edge-on-tint` (and `--node-*`) tokens in CSS; see
[Styling](styling.md). `TemplateBadge` takes `{ name, template }`, where `template`
is the template name whose colour tints the badge. Plugins never set visual
properties (colour, background, border, font, shadow, opacity) inline.
Shared node references in `SchemaCard`, `PropertyValue` and `PropertiesTable` use
the surrounding context's `hrefForNode`. Render them under `mountReact` or
`CtxProvider` so links preserve the viewed branch and normal plugin resolution.
An explicit property `onNavigate` callback still handles ordinary clicks (for
example, scrolling to a node already displayed); the resolved href remains
available for opening a new tab. The host supplies Explorer routing in Explorer views.

The remaining exports, `navigate`, `createRegistry`, `matchKeysFor`,
`owningRoot`, `resolveNodeTarget`, `hrefForNode`, `hrefForAction`, `hrefForExplorerView` and
`isPageAvailable`, are routing and registry plumbing the host shell uses;
plugins should prefer the equivalent `ctx` members. Adding or removing an SDK
export is a compatibility promise, so the export list is pinned by
`test/architecture.test.ts`.

Plugins use SDK specifiers only: do not read host globals such as
`window.CorumHost` or `window.CorumRouter`, and do not import host or other
plugin files by path. Built-in plugins are held to this by architecture tests. The static import map also provides `react`, `react-dom`,
`react-dom/client`, `react/jsx-runtime`, `htm`, `reactflow` and `elkjs`.
Use the host's copies of these libraries, especially React. Plugins cannot
extend the import map. Vendor other dependencies inside the plugin and import
them with relative module paths.

Plugins share the page's light DOM and CSS. Prefix CSS classes and custom
element names with your plugin ID. A plugin can attach a stylesheet using
`new URL('./style.css', import.meta.url)` as the `href` of a `<link
rel="stylesheet">` element, and remove the link during cleanup. CSS imports
that require a bundler are not handled automatically.

The UI loads assets under a version prefix, `/v/<corum-version>/plugins/<id>/...`,
so relative imports inherit it and an upgrade never mixes old and new files. The
unversioned `/plugins/<id>/...` URLs keep working. Import the SDK only through the
`corum:ui` and `corum:ui/react` specifiers; importing `/sdk/*` by URL would create a
second SDK instance.

Assets are served under `/plugins/<id>/...` only while the plugin is enabled
and available. Allowed extensions are `.js`, `.mjs`, `.css`, `.json`, `.svg`,
`.png` and `.wasm`. YAML, including `plugin.yaml`, is never served. Files must
stay within the plugin directory, including through symlinks. Module and asset
responses use `Cache-Control: no-cache` with ETags; no version query string is
needed for relative imports.

### Type checking and editor support

The package ships hand-written declarations, so plain JavaScript plugins get
type checking and completion from documentation comments with no build step:

- `web/sdk/types/corum-ui.d.ts` declares `corum:ui`
- `web/sdk/types/corum-ui-react.d.ts` declares `corum:ui/react`

In the installed package they live at `node_modules/@atolis-hq/corum/web/sdk/types/`. Include them from your plugin's
`jsconfig.json` (or `tsconfig.json`), then add `// @ts-check` to each file:

```json
{
  "compilerOptions": { "checkJs": true, "noEmit": true, "strict": true, "moduleResolution": "Bundler", "module": "ES2022", "target": "ES2022" },
  "files": ["node_modules/@atolis-hq/corum/web/sdk/types/corum-ui.d.ts", "node_modules/@atolis-hq/corum/web/sdk/types/corum-ui-react.d.ts"],
  "include": ["*.js"]
}
```

Run `npx tsc -p jsconfig.json` to check. The declarations do not depend on
`@types/react`: components are typed as functions returning an opaque
`Element`, and `html` returns `any`.

`corum:ui` also exports types only (no runtime export): `PluginContext` (the
`ctx` object), `PluginMount` (a page export), `PluginManifest`, `PluginPage`,
`PluginNodeAction`, `PluginRoute`, `QuickSurface`, `ApiParams`,
`NodeLinkOptions`, `NodeLink`, `NodeLinks`, `Component` and `Element`.
`PluginManifest` describes the authored `plugin.yaml` (optional fields stay
optional), not the host's normalised form. Use them in JSDoc:

```js
// @ts-check
/** @type {import('corum:ui').PluginMount} */
export function mountPage(el, ctx) {
  return ctx.subscribe(() => { el.textContent = ctx.params.get('id') ?? '' })
}
```

The declarations are pinned to the SDK export list and the `ctx` members by
`test/architecture.test.ts`; changing one means changing the others and this page.

## Bundle a plugin with a pack

Put the plugin under the pack directory and add its directory to `pack.yaml`:

```yaml
# Merge these keys into the pack's existing manifest.
plugins:
  - ui/node-list
files:
  - ui/node-list/plugin.yaml
  - ui/node-list/index.js
```

Plugin directory paths are relative to the pack and must stay inside it.
Discovery uses the packs listed in the graph's `templatePacks`; no standalone
`path` registration is needed. A graph can still disable the plugin by ID.

For packs distributed through `corum pack install`, list every plugin file in
the pack's `files` list, including relative imports and stylesheets, alongside
any existing adapter files. The `plugins` list discovers directories; it does
not download their contents. The current pack installer downloads `files` as
text, so distribute binary assets separately rather than relying on that
installer to preserve them.

## Troubleshooting

Visit `http://localhost:3000/api/plugins` for server-resolved manifests,
versions, origins and statuses. `enabled` means the server accepts the plugin;
its module may not have been imported yet. `disabled` means a graph override
turned it off. `unavailable` includes a reason such as missing templates or an
incompatible Corum version.

| Symptom | Check |
| --- | --- |
| Plugin absent from `/api/plugins` | Filesystem source, registration path relative to `graph.yaml`, and server logs for missing/invalid manifests or duplicate IDs |
| Plugin unavailable | `engines.corum`, `requires.templates`, and the reported reason |
| Page fails on first open | Browser console/network errors, relative imports, and the exact named `mount` export; browser import failures are recorded client-side, not in the server's status response |
| Asset returns 404 | Plugin enabled, correct filename, allowed extension, file inside the plugin directory |
| Query changes have no effect | Use `ctx.subscribe()` or the React adapter; do not capture query values only at mount |
| Edits do not appear | Re-resolve manifests on the server and reload the browser to clear loaded modules |
| Node action absent | `appliesTo` matching, a `page` declared in the same manifest, and `menu`/`quick` settings for the intended surface |

A thrown mount error or a failure reported through `ctx.onError` shows an error
panel for that mount; other pages remain usable. Before sharing a plugin,
check direct navigation, query-only navigation, leaving and reopening the
page, its node actions, and disabling it through `graph.yaml`.

Search is a host feature. The host modal requests `/api/search?include_owned=true` for ranked name and ID matching across all nodes (50 results overall, 8 per template). Without this opt-in, the API retains root-only search, as do MCP and CLI search. Owned results include an `owner` with the cluster root ID and template. Search opens through normal node link resolution using that owner’s template and carries the selected child ID in the href. On plugin pages, focusing or scrolling to that child is the plugin’s responsibility; no additional plugin contract is required.

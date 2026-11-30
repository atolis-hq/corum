/* Host bootstrap: exposes the SDK and plugin registry to the Babel-compiled host shell. */
import * as sdk from 'corum:ui'
import * as sdkReact from 'corum:ui/react'
import { loadPlugins, pluginsChanged } from './plugin-loader.js'
import { createPluginContext } from './context.js'
import * as theme from './theme.js'
import * as layout from './layout.js'
import * as nodeScope from './node-scope.js'
import { provenanceRows } from './provenance.js'
import { applyPackColours } from './pack-colours.js'

const registry = sdk.createRegistry()

const fetchPlugins = () => fetch('/api/plugins', { cache: 'no-store' })
  .then(response => response.ok ? response.json() : Promise.reject(new Error(`/api/plugins ${response.status}`)))

let loadedStatuses = null

const ready = loadPlugins({
  fetchPlugins,
  importModule: url => import(url),
  registry,
  /* Derived from this module's own URL so plugins load under the same version prefix as the page. */
  base: new URL('../plugins/', import.meta.url).pathname,
}).then(statuses => {
  loadedStatuses = statuses
  host.pluginsFailed = statuses === null
  /* Themes come from the enabled plugins; re-apply now that the registry is known (a stored choice whose plugin is
     disabled or gone falls back to System, without rewriting what is stored). */
  /* When the list could not be loaded (null) the registry is empty: Settings says so and the UI stays on the host's
     default (light) values rather than guessing at themes. */
  theme.registerThemes(statuses ?? [])
  theme.applyTheme(theme.getChoice())
  /* Same for layouts: an unregistered stored id falls back to `default` (storage is left alone). */
  layout.registerLayouts(statuses ?? [])
  layout.applyLayout(layout.getChoice())
})

/* After a graph reload: true when the server's plugin list differs from what this page booted with. */
async function pluginsChangedOnServer() {
  try {
    return pluginsChanged(loadedStatuses, await fetchPlugins())
  } catch {
    return false
  }
}

/* Build the ctx for one page mount: `identity` is { pluginId, pageId }; state is the host's current view. */
function createContext(identity, state, onError) {
  return createPluginContext({
    ...identity,
    registry,
    hrefForNode: sdk.hrefForNode,
    hrefForAction: sdk.hrefForAction,
    hrefForExplorerView: sdk.hrefForExplorerView,
    owningRoot: sdk.owningRoot,
    matchKeysFor: sdk.matchKeysFor,
    navigate: sdk.navigate,
    buildRoute: window.CorumRouter.buildRoute,
  }, state, onError)
}

theme.watchSystem()

const host = { sdk, sdkReact, registry, theme, layout, nodeScope, provenanceRows, applyPackColours, ready, createContext, pluginsChangedOnServer, pluginsFailed: false }
window.CorumHost = host

import { html } from './html.js'
import { TemplateBadge } from './ui.js'
import { NodeReference } from './node-reference.js'
import { edgeTypeStyle } from './pack-colours.js'

/* One relationship as an aligned grid row: relation tag, template badge, target (name plus muted sub-path),
   metadata and a non-wrapping actions track. Used by Connections, Namespace edges and field lineage.
   Pass `nodeId` to render the target as a real link (middle-click and open-in-new-tab work; a plain click
   calls `onActivate`). The whole row also activates on click. */
export function RelationRow({
  tag, edgeType, template, templateName, badge, name, subPath, meta, actions,
  nodeId, onActivate, title, testId, compact = false, derived = false,
}) {
  const interactive = typeof onActivate === 'function'
  const linked = interactive && !!nodeId
  const onClick = interactive
    ? event => { if (!event.target.closest('a')) onActivate() }
    : undefined
  const onKeyDown = interactive && !linked
    ? event => {
      if (event.target !== event.currentTarget) return
      if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); onActivate() }
    }
    : undefined
  const className = `relation-row${compact ? ' relation-row-compact' : ''}${interactive ? ' relation-row-link' : ''}`
  return html`
    <div
      className=${className}
      data-testid=${testId}
      title=${title}
      role=${interactive && !linked ? 'link' : undefined}
      tabIndex=${interactive && !linked ? 0 : undefined}
      onClick=${onClick}
      onKeyDown=${onKeyDown}
    >
      <span
        className=${`tag relation-tag${edgeType ? ' edge-type-tag edge-coloured' : ''}${derived ? ' relation-tag-derived' : ''}`}
        style=${edgeType ? edgeTypeStyle(edgeType) : undefined}
      >${tag}</span>
      <span className="relation-badge">
        ${badge ?? ((templateName || template) && html`<${TemplateBadge} name=${templateName ?? template} template=${template} />`)}
      </span>
      <span className="relation-target">
        <span className="relation-name">${linked ? html`<${NodeReference} nodeId=${nodeId} onNavigate=${() => onActivate()}>${name}<//>` : name}</span>
        ${subPath && html`<span className="relation-subpath mono">${subPath}</span>`}
      </span>
      <span className="relation-meta">${meta}</span>
      <span className="relation-actions" onClick=${event => event.stopPropagation()}>${actions}</span>
    </div>
  `
}

/* A titled group of RelationRows. `label` is the optional group heading (e.g. Upstream). */
export function RelationList({ label, children, className }) {
  return html`
    <div className=${`relation-list${className ? ` ${className}` : ''}`}>
      ${label && html`<div className="label-xs relation-list-label">${label}</div>`}
      ${children}
    </div>
  `
}

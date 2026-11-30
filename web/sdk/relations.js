import { html } from './html.js'
import { TemplateBadge } from './ui.js'
import { edgeTypeStyle } from './pack-colours.js'

/* One relationship as an aligned grid row: relation tag, template badge, target (name plus muted sub-path),
   metadata and a fixed, non-wrapping actions track. Used by Connections, Namespace edges and field lineage. */
export function RelationRow({
  tag, edgeType, template, templateName, badge, name, subPath, meta, actions,
  onActivate, title, testId, compact = false, derived = false,
}) {
  const interactive = typeof onActivate === 'function'
  const onKeyDown = interactive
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
      role=${interactive ? 'link' : undefined}
      tabIndex=${interactive ? 0 : undefined}
      onClick=${interactive ? onActivate : undefined}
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
        <span className="relation-name">${name}</span>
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

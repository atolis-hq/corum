/* Sources belong to the selected node; import details belong to its root owner. */
export function provenanceRows(node, ownerRoot = node) {
  const rows = [];
  const sources = (node.sources ?? []).filter(source => source !== '');
  if (sources.length) rows.push({ label: 'Sources', values: sources });
  if (ownerRoot.extractedFrom) rows.push({ label: 'Imported from', values: [ownerRoot.extractedFrom] });
  const { derivedBy, derivation } = ownerRoot;
  const derived = derivedBy && derivation ? `${derivedBy} (${derivation})` : derivedBy || derivation;
  if (derived) rows.push({ label: 'Derived by', values: [derived] });
  return rows;
}

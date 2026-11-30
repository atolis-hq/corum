import { it } from 'node:test'
import assert from 'node:assert/strict'
import { pathToFileURL } from 'node:url'
import path from 'node:path'
const { provenanceRows } = await import(pathToFileURL(path.join(process.cwd(), 'web/host/provenance.js')).href)
it('shows own sources verbatim, preserving order and duplicates but dropping empty entries', () => {
  assert.deepEqual(provenanceRows({ sources: ['a', '', 'a', 'b'] }), [{ label: 'Sources', values: ['a', 'a', 'b'] }])
})
it('uses owner import details without inheriting owner sources', () => {
  assert.deepEqual(provenanceRows({ sources: ['child'], extractedFrom: 'wrong' }, { sources: ['parent'], extractedFrom: 'spec.yaml', derivedBy: 'extractor', derivation: 'determined' }), [
    { label: 'Sources', values: ['child'] }, { label: 'Imported from', values: ['spec.yaml'] }, { label: 'Derived by', values: ['extractor (determined)'] },
  ])
})
it('shows spec imports without sources and omits absent provenance', () => {
  assert.deepEqual(provenanceRows({ extractedFrom: 'openapi.yaml' }), [{ label: 'Imported from', values: ['openapi.yaml'] }])
  assert.deepEqual(provenanceRows({}), [])
  assert.deepEqual(provenanceRows({ sources: [''] }, { sources: ['owner'] }), [])
})
it('shows either derivation field alone', () => {
  for (const key of ['derivedBy', 'derivation']) assert.deepEqual(provenanceRows({ [key]: 'value' }), [{ label: 'Derived by', values: ['value'] }])
})

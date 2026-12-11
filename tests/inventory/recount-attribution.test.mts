import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createElement, type ComponentType } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import { inventoryRecountAttribution, inventoryCountProfileName, inventoryCountVisibleNotes } from '../../src/app/app/inventory/count-presentation.ts';

const automatic = {
  count_kind: 'recount',
  notes: 'Segunda verificación ciega automática de bebidas con diferencias. Los demás grupos permanecen en revisión normal del Máster.',
  requested_by: { full_name: 'Anyeli Chourio' },
  submitted_by: { full_name: 'Anyeli Chourio' },
  submitted_at: '2026-12-11T18:29:16Z',
};
const manual = { ...automatic, notes: null, requested_by: { full_name: 'Jacqueline Aular' } };
const read = (path: string) => readFileSync(new URL('../../' + path, import.meta.url), 'utf8');
const source = read('src/app/app/inventory/InventoryRecountAttribution.tsx');
const compiled = ts.transpileModule(source, { compilerOptions: {
  module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, jsx: ts.JsxEmit.ReactJSX,
} }).outputText;
const component: { default?: ComponentType<Record<string, unknown>> } = {};
new Function('require', 'exports', compiled)(createRequire(import.meta.url), component);
const render = (row: Parameters<typeof inventoryRecountAttribution>[0]) => renderToStaticMarkup(
  createElement(component.default!, { attribution: inventoryRecountAttribution(row) }),
).replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ');

test('INV-0592: automatic requester is not confused with the operator who triggered it', () => {
  const attribution = inventoryRecountAttribution(automatic)!;
  assert.equal(attribution.source, 'system');
  assert.equal(attribution.requestedByName, null);
  assert.equal(attribution.performedByName, 'Anyeli Chourio');
  const text = render(automatic);
  assert.match(text, /Solicitado automáticamente por el sistema/);
  assert.match(text, /Motivo: Diferencia detectada en bebidas/);
  assert.match(text, /Reconteo realizado por: Anyeli Chourio/);
  assert.doesNotMatch(text, /Solicitado por: Anyeli/);
});

test('INV-0593: human requester remains distinct from operator and parent origin', () => {
  const text = render(manual);
  assert.match(text, /Solicitado por: Jacqueline Aular/);
  assert.match(text, /Reconteo realizado por: Anyeli Chourio/);
  assert.doesNotMatch(text, /automáticamente|Motivo:/);
});

test('pending recount never claims its creator or an old submitter already counted', () => {
  const text = render({ ...automatic, submitted_at: null });
  assert.match(text, /Reconteo pendiente de realizar/);
  assert.doesNotMatch(text, /realizado por|Anyeli/);
});

test('historical automatic marker is recognized but a free-text mention is not', () => {
  assert.equal(inventoryRecountAttribution({ ...automatic, notes: 'Segunda verificación ciega automática de las diferencias del conteo padre.' })?.source, 'system');
  assert.equal(inventoryRecountAttribution({ ...manual, notes: 'Revisar después del reconteo automático del sistema.' })?.source, 'person');
});

test('missing identities are explicit, never attributed to a role or creator', () => {
  const text = render({ ...manual, requested_by: null, submitted_by: [] });
  assert.match(text, /Solicitado por: No identificado en el registro/);
  assert.match(text, /Reconteo realizado por: No identificado en el registro/);
  assert.doesNotMatch(text, /automáticamente|Cocina|Máster/);
});

test('non-recount types are unchanged even if their notes contain the marker', () => {
  for (const kind of ['shift_change', 'requested', 'periodic', 'opening']) {
    assert.equal(render({ ...automatic, count_kind: kind }), '');
  }
});

test('profile joins support array/object/null and trim empty names', () => {
  assert.equal(inventoryCountProfileName([{ full_name: ' Ana ' }]), 'Ana');
  for (const value of [null, [], {}, { full_name: '  ' }, { full_name: 3 }]) {
    assert.equal(inventoryCountProfileName(value), null);
  }
});

test('automatic marker with appended observations retains source and displays human notes', () => {
  assert.equal(inventoryCountVisibleNotes(automatic), null);
  const row = { ...automatic, notes: automatic.notes + '\nSe revisó la reserva.' };
  assert.equal(inventoryRecountAttribution(row)?.source, 'system');
  assert.equal(inventoryCountVisibleNotes(row), 'Se revisó la reserva.');
  assert.equal(inventoryCountVisibleNotes({ ...manual, notes: 'Nota manual' }), 'Nota manual');
  assert.equal(inventoryRecountAttribution({ ...automatic, notes: 'Segunda verificación ciega automática de las diferencias del conteo padre.\nRevisión.' })?.source, 'system');
});

test('admin and master readers join the actual requester and submitter without queries per row', () => {
  for (const path of [
    'src/app/app/inventory/counts/page.tsx',
    'src/app/app/inventory/counts/[countId]/page.tsx',
    'src/app/app/master/ops/inventory/page.tsx',
  ]) {
    const page = read(path);
    assert.match(page, /requested_by:profiles!inventory_counts_requested_by_user_id_fkey\(full_name\)/, path);
    assert.match(page, /submitted_by:profiles!inventory_counts_submitted_by_user_id_fkey\(full_name\)/, path);
    assert.match(page, /inventoryRecountAttribution\(/, path);
  }
});

test('kitchen reads actor names in one bounded authorized batch, not broad profile access', () => {
  const page = read('src/app/app/kitchen/inventory/counts/page.tsx');
  assert.match(page, /rpc\('inventory_recount_actor_names_v1', \{ p_count_ids: recountIds \}\)/);
  assert.match(page, /requested_by: \{ full_name: names\?\.requested_by_name \}/);
  assert.match(page, /submitted_by: \{ full_name: names\?\.submitted_by_name \}/);
  assert.match(page, /\[recountNamesResult, linesResult\] = await Promise.all/);
});

test('list, detail, child recounts, master cards and kitchen use the shared attribution', () => {
  for (const path of [
    'src/app/app/inventory/counts/page.tsx',
    'src/app/app/inventory/counts/[countId]/InventoryCountDetailClient.tsx',
    'src/app/app/master/ops/inventory/MasterInventoryClient.tsx',
    'src/app/app/kitchen/inventory/counts/KitchenInventoryCountClient.tsx',
  ]) assert.match(read(path), /<InventoryRecountAttribution attribution=/, path);
  assert.match(read('src/app/app/kitchen/inventory/counts/KitchenInventoryCountClient.tsx'), /attribution=\{selectedRequest\?\.recountAttribution\}/);
  assert.match(read('src/app/app/inventory/counts/[countId]/InventoryCountDetailClient.tsx'), /attribution=\{child.recountAttribution\}/);
});

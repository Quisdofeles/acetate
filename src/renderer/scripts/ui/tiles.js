// Tile elements (UI kit): project sheet and the Trash entry. They only draw;
// the launcher owns selection, focus and actions. Tiles carry data-key so the
// launcher can find them again after a re-render. Folders are ui/folder.js.

import { previewSize, itemDetail, itemLabel } from '../launcher/gallery-model.js';

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function shell(item, now, kindClass) {
  const tile = el('div', `tile ${kindClass}`);
  tile.dataset.key = item.key;
  tile.tabIndex = -1;
  tile.setAttribute('role', 'option');
  tile.setAttribute('aria-selected', 'false');
  tile.setAttribute('aria-label', itemLabel(item, now));
  return tile;
}

function caption(item, now, className) {
  const wrap = el('div', className);
  wrap.append(el('span', 'tile__name', item.name), el('span', 'tile__detail label', itemDetail(item, now)));
  return wrap;
}

// A loose project, a project in a folder, or a trashed one.
export function projectTile(item, now = new Date()) {
  const tile = shell(item, now, item.kind === 'trashed' ? 'tile--project tile--trashed' : 'tile--project');
  const art = el('div', 'tile__art');
  const sheet = el('div', 'sheet');
  const preview = el('div', 'sheet__preview');
  const { width, height } = previewSize(item.frame);
  // Set through the CSSOM: the page's CSP doesn't allow inline style attributes.
  preview.style.width = `${width}px`;
  preview.style.height = `${height}px`;
  sheet.append(preview);
  art.append(sheet);
  tile.append(art, caption(item, now, 'tile__caption'));
  return tile;
}

// The Trash entry at the end of the top-level gallery.
export function trashTile(count) {
  const item = { kind: 'trash', key: 'trash', name: 'Trash' };
  const tile = el('div', 'tile trash-entry');
  tile.dataset.key = item.key;
  tile.tabIndex = -1;
  tile.setAttribute('role', 'option');
  tile.setAttribute('aria-selected', 'false');
  const detail = count === 0 ? 'EMPTY' : `${count} PROJECT${count === 1 ? '' : 'S'}`;
  tile.setAttribute('aria-label', `Trash, ${detail.toLowerCase()}`);
  const art = el('div', 'tile__art');
  art.append(el('span', 'trash-entry__mark label', 'TRASH'));
  const cap = el('div', 'tile__caption');
  cap.append(el('span', 'tile__name', 'Trash'), el('span', 'tile__detail label', detail));
  tile.append(art, cap);
  return tile;
}

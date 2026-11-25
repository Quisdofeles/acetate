// Tile elements: plain boxes for a folder, a project and the Trash entry,
// each a kind line, a name and a detail line. They only draw; the launcher
// owns selection, focus and actions. Tiles carry data-key so the launcher can
// find them again after a re-render.

import { itemDetail, itemLabel } from '../launcher/gallery-model.js';

const KIND = { folder: 'Folder', project: 'Project', trashed: 'Deleted project', trash: 'Trash' };

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function tileFor(key, kind, name, detail, label) {
  const tile = el('div', `tile tile--${kind}`);
  tile.dataset.key = key;
  tile.tabIndex = -1;
  tile.setAttribute('role', 'option');
  tile.setAttribute('aria-selected', 'false');
  tile.setAttribute('aria-label', label);
  tile.append(
    el('span', 'tile__kind meta', KIND[kind]),
    el('span', 'tile__name', name),
    el('span', 'tile__detail meta', detail),
  );
  return tile;
}

// A folder, a project (loose or in a folder) or a trashed project.
export function itemTile(item, now = new Date()) {
  return tileFor(item.key, item.kind, item.name, itemDetail(item, now), itemLabel(item, now));
}

// The Trash entry at the end of the top-level gallery.
export function trashTile(count) {
  const detail = count === 0 ? 'EMPTY' : `${count} PROJECT${count === 1 ? '' : 'S'}`;
  return tileFor('trash', 'trash', 'Trash', detail, `Trash, ${detail.toLowerCase()}`);
}

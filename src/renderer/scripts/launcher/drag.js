// Dragging tiles in the launcher (prompt 07): the pointer side of drag and
// drop. The tile lifts and follows the cursor (several selected tiles go
// together, as a small stack with a count), the originals dim, and whatever
// is under the cursor shows what a drop would do (the launcher works that
// out: resolve()). Esc, or letting go over nothing, springs the tile back.
// The page's own pointer events, not HTML drag and drop: that one can't
// draw the lifted tile or the folder rising under it.
//
// hooks:
//   canStart(tile) -> bool
//   itemsFor(tile) -> the items to drag (the selection, or just this one)
//   resolve(x, y, items) -> { action, highlight(on), bar: { left, top, height } | null } | null
//   drop(items, action) -> Promise (the launcher does it)
//   onStart(), onEnd()  once each per drag (onEnd as soon as it's let go or cancelled)

import { FOLDER_MOTION as M } from '../motion-config.js';
import { overshootEase } from '../ui/folder-geometry.js';

const THRESHOLD = 6; // px the pointer moves before a press becomes a drag
const SCROLL_EDGE = 56; // px from the gallery's top/bottom that scrolls it
const SCROLL_SPEED = 14; // px per frame at the very edge
const LAND_MS = 180; // the ghost settling into where it was dropped

export class TileDrag {
  #scroll;
  #hooks;
  #press = null; // { tile, x, y, pointerId }
  #drag = null; // { items, tiles, ghost, offsetX, offsetY, current, x, y }
  #bar;
  #scrollFrame = 0;
  #reduced = false;

  constructor({ scroll, hooks }) {
    this.#scroll = scroll;
    this.#hooks = hooks;
    this.#bar = document.createElement('div');
    this.#bar.className = 'drop-bar';
    this.#bar.hidden = true;
    document.body.append(this.#bar);

    scroll.addEventListener('pointerdown', (event) => this.#onDown(event));
    scroll.addEventListener('pointermove', (event) => this.#onMove(event));
    scroll.addEventListener('pointerup', (event) => this.#onUp(event));
    scroll.addEventListener('pointercancel', () => this.cancel());
    // Esc while dragging cancels it, before anything else hears the key.
    window.addEventListener('keydown', (event) => {
      if (this.#drag && event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        this.cancel();
      }
    }, true);
  }

  get dragging() { return this.#drag !== null; }

  setReducedMotion(on) { this.#reduced = on; }

  // Springs the tile back to where it came from.
  cancel() {
    const drag = this.#drag;
    this.#press = null;
    if (!drag) return;
    this.#end();
    const home = drag.tiles[0]?.querySelector('.tile__art')?.getBoundingClientRect();
    if (!home || this.#reduced) {
      this.#finishGhost(drag);
      return;
    }
    drag.ghost.style.transition = `transform ${M.riseMs}ms ${overshootEase(M.riseOvershoot)}`;
    drag.ghost.style.transform = `translate3d(${home.left}px, ${home.top}px, 0)`;
    drag.ghost.classList.remove('drag-ghost--lifted');
    setTimeout(() => this.#finishGhost(drag), M.riseMs);
  }

  // ---- Pointer -------------------------------------------------------------------

  #onDown(event) {
    if (event.button !== 0 || this.#drag) return;
    const tile = event.target.closest('.tile');
    if (!tile || event.target.closest('input') || !this.#hooks.canStart(tile)) return;
    this.#press = { tile, x: event.clientX, y: event.clientY, pointerId: event.pointerId };
  }

  #onMove(event) {
    if (this.#drag) {
      this.#follow(event.clientX, event.clientY);
      return;
    }
    const press = this.#press;
    if (!press || event.pointerId !== press.pointerId) return;
    if (Math.hypot(event.clientX - press.x, event.clientY - press.y) < THRESHOLD) return;
    if (!(event.buttons & 1)) {
      this.#press = null;
      return;
    }
    this.#begin(press, event);
  }

  async #onUp(event) {
    this.#press = null;
    const drag = this.#drag;
    if (!drag) return;
    this.#follow(event.clientX, event.clientY);
    const action = drag.current?.action ?? null;
    if (!action) {
      this.cancel();
      return;
    }
    this.#end();
    this.#land(drag);
    await this.#hooks.drop(drag.items, action);
  }

  // ---- Drag ------------------------------------------------------------------------

  #begin(press, event) {
    const items = this.#hooks.itemsFor(press.tile);
    if (!items?.length) {
      this.#press = null;
      return;
    }
    const tiles = items.map((i) => this.#scroll.querySelector(`[data-key="${CSS.escape(i.key)}"]`)).filter(Boolean);
    const art = press.tile.querySelector('.tile__art');
    const rect = art.getBoundingClientRect();
    const ghost = document.createElement('div');
    ghost.className = 'drag-ghost';
    ghost.setAttribute('aria-hidden', 'true');
    const copy = art.cloneNode(true);
    copy.querySelectorAll('[id]').forEach((n) => n.removeAttribute('id'));
    ghost.append(copy);
    if (items.length > 1) {
      ghost.classList.add('drag-ghost--stack');
      const badge = document.createElement('span');
      badge.className = 'drag-ghost__count label';
      badge.textContent = String(items.length);
      ghost.append(badge);
    }
    ghost.style.transform = `translate3d(${rect.left}px, ${rect.top}px, 0)`;
    document.body.append(ghost);
    for (const tile of tiles) tile.classList.add('tile--drag-source');
    try { this.#scroll.setPointerCapture(event.pointerId); } catch { /* the pointer is gone */ }

    this.#drag = {
      items, tiles, ghost, current: null, x: event.clientX, y: event.clientY,
      offsetX: press.x - rect.left, offsetY: press.y - rect.top,
    };
    this.#hooks.onStart();
    void ghost.offsetWidth;
    ghost.classList.add('drag-ghost--lifted');
    this.#follow(event.clientX, event.clientY);
    this.#scrollFrame = requestAnimationFrame(() => this.#autoScroll());
  }

  #follow(x, y) {
    const drag = this.#drag;
    drag.x = x;
    drag.y = y;
    drag.ghost.style.transition = 'none';
    drag.ghost.style.transform = `translate3d(${x - drag.offsetX}px, ${y - drag.offsetY}px, 0)`;
    const next = this.#hooks.resolve(x, y, drag.items);
    if (drag.current?.highlight !== next?.highlight) {
      drag.current?.highlight?.(false);
      next?.highlight?.(true);
    }
    drag.current = next;
    const bar = next?.bar;
    this.#bar.hidden = !bar;
    if (bar) {
      this.#bar.style.transform = `translate3d(${bar.left}px, ${bar.top}px, 0)`;
      this.#bar.style.height = `${bar.height}px`;
    }
  }

  #autoScroll() {
    const drag = this.#drag;
    if (!drag) return;
    const rect = this.#scroll.getBoundingClientRect();
    let step = 0;
    if (drag.y < rect.top + SCROLL_EDGE) step = -SCROLL_SPEED * (1 - Math.max(0, drag.y - rect.top) / SCROLL_EDGE);
    else if (drag.y > rect.bottom - SCROLL_EDGE) step = SCROLL_SPEED * (1 - Math.max(0, rect.bottom - drag.y) / SCROLL_EDGE);
    if (step) {
      const before = this.#scroll.scrollTop;
      this.#scroll.scrollTop += step;
      if (this.#scroll.scrollTop !== before) this.#follow(drag.x, drag.y);
    }
    this.#scrollFrame = requestAnimationFrame(() => this.#autoScroll());
  }

  // The drag is over (dropped or cancelled): indicators off, originals back.
  #end() {
    const drag = this.#drag;
    this.#drag = null;
    cancelAnimationFrame(this.#scrollFrame);
    drag.current?.highlight?.(false);
    this.#bar.hidden = true;
    for (const tile of drag.tiles) tile.classList.remove('tile--drag-source');
    // The click that ends a drag isn't a click on whatever is under it.
    const swallow = (event) => { event.stopPropagation(); event.preventDefault(); };
    window.addEventListener('click', swallow, { capture: true, once: true });
    setTimeout(() => window.removeEventListener('click', swallow, { capture: true }), 0);
    this.#hooks.onEnd();
  }

  // Dropped: the ghost settles where it was let go and fades.
  #land(drag) {
    if (this.#reduced) {
      this.#finishGhost(drag);
      return;
    }
    drag.ghost.style.transition = `transform ${LAND_MS}ms ease-in, opacity ${LAND_MS}ms linear`;
    drag.ghost.style.transform = `translate3d(${drag.x - drag.offsetX}px, ${drag.y - drag.offsetY}px, 0) scale(0.6)`;
    drag.ghost.style.opacity = '0';
    setTimeout(() => this.#finishGhost(drag), LAND_MS);
  }

  #finishGhost(drag) {
    drag.ghost.remove();
  }
}

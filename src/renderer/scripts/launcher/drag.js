// Dragging tiles in the launcher: the pointer side of drag and drop. A copy
// of the tile follows the cursor (several selected tiles go together, with a
// count), the originals dim, and whatever is under the cursor is marked with
// what a drop would do (the launcher works that out: resolve()). Esc, or
// letting go over nothing, cancels. The page's own pointer events, not HTML
// drag and drop, so the launcher decides every drop target itself.
//
// hooks:
//   canStart(tile) -> bool
//   itemsFor(tile) -> the items to drag (the selection, or just this one)
//   resolve(x, y, items) -> { action, highlight(on), bar: { left, top, height } | null } | null
//   drop(items, action) -> Promise (the launcher does it)
//   onStart(), onEnd()  once each per drag (onEnd as soon as it's let go or cancelled)

const THRESHOLD = 6; // px the pointer moves before a press becomes a drag
const SCROLL_EDGE = 56; // px from the gallery's top/bottom that scrolls it
const SCROLL_SPEED = 14; // px per frame at the very edge

export class TileDrag {
  #scroll;
  #hooks;
  #press = null; // { tile, x, y, pointerId }
  #drag = null; // { items, tiles, ghost, offsetX, offsetY, current, x, y }
  #bar;
  #scrollFrame = 0;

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

  // Drops nothing; the tiles stay where they were.
  cancel() {
    const drag = this.#drag;
    this.#press = null;
    if (!drag) return;
    this.#end();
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
    this.#end();
    if (action) await this.#hooks.drop(drag.items, action);
  }

  // ---- Drag ------------------------------------------------------------------------

  #begin(press, event) {
    const items = this.#hooks.itemsFor(press.tile);
    if (!items?.length) {
      this.#press = null;
      return;
    }
    const tiles = items.map((i) => this.#scroll.querySelector(`[data-key="${CSS.escape(i.key)}"]`)).filter(Boolean);
    const rect = press.tile.getBoundingClientRect();
    const ghost = press.tile.cloneNode(true);
    ghost.className = `${ghost.className} drag-ghost`;
    for (const attr of ['data-key', 'role', 'tabindex', 'aria-selected', 'aria-label']) ghost.removeAttribute(attr);
    ghost.setAttribute('aria-hidden', 'true');
    ghost.style.width = `${rect.width}px`;
    if (items.length > 1) ghost.append(Object.assign(document.createElement('span'), { className: 'drag-ghost__count meta', textContent: `${items.length} items` }));
    document.body.append(ghost);
    for (const tile of tiles) tile.classList.add('tile--drag-source');
    try { this.#scroll.setPointerCapture(event.pointerId); } catch { /* the pointer is gone */ }

    this.#drag = {
      items, tiles, ghost, current: null, x: event.clientX, y: event.clientY,
      offsetX: press.x - rect.left, offsetY: press.y - rect.top,
    };
    this.#hooks.onStart();
    this.#follow(event.clientX, event.clientY);
    this.#scrollFrame = requestAnimationFrame(() => this.#autoScroll());
  }

  #follow(x, y) {
    const drag = this.#drag;
    drag.x = x;
    drag.y = y;
    drag.ghost.style.left = `${x - drag.offsetX}px`;
    drag.ghost.style.top = `${y - drag.offsetY}px`;
    const next = this.#hooks.resolve(x, y, drag.items);
    if (drag.current?.highlight !== next?.highlight) {
      drag.current?.highlight?.(false);
      next?.highlight?.(true);
    }
    drag.current = next;
    const bar = next?.bar;
    this.#bar.hidden = !bar;
    if (bar) {
      this.#bar.style.left = `${bar.left}px`;
      this.#bar.style.top = `${bar.top}px`;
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

  // The drag is over (dropped or cancelled): markers off, originals back.
  #end() {
    const drag = this.#drag;
    this.#drag = null;
    cancelAnimationFrame(this.#scrollFrame);
    drag.current?.highlight?.(false);
    this.#bar.hidden = true;
    drag.ghost.remove();
    for (const tile of drag.tiles) tile.classList.remove('tile--drag-source');
    // The click that ends a drag isn't a click on whatever is under it.
    const swallow = (event) => { event.stopPropagation(); event.preventDefault(); };
    window.addEventListener('click', swallow, { capture: true, once: true });
    setTimeout(() => window.removeEventListener('click', swallow, { capture: true }), 0);
    this.#hooks.onEnd();
  }
}

// The folder tile (UI kit, prompt 07): colourful art behind frosted glass,
// with up to three paper cards hidden between them that rise on hover.
// Back to front: back panel (pattern, blurred) → cards → front glass (tint,
// rim light, grain, edge stroke, label). Robert's recipe; the numbers are
// in motion-config.js (geometry, motion) and tokens.css (colours, blurs).
//
// The launcher keeps one FolderTile per folder across re-renders, so
// animations aren't cut short, and tells it what arrived or left (update()).
// The folder rises while the pointer is on it, while it has keyboard focus,
// while something is dragged over it, and while it plays.

import { FOLDER, FOLDER_MOTION as M } from '../motion-config.js';
import {
  folderGeometry, backPath, frontPath, cardLeft, cardTop, cardTransition, tiltTransition, overshootEase,
} from './folder-geometry.js';
import { itemDetail, itemLabel } from '../launcher/gallery-model.js';

const SVG_NS = 'http://www.w3.org/2000/svg';
const EDGE_GRADIENT_ID = 'acetate-folder-edge';
// Leave spare room past each transition before tidying up after it.
const SETTLE_SLACK_MS = 60;

let reducedMotion = false;

// Reduce motion: folders show their final state without travelling.
export function setFolderReducedMotion(on) {
  reducedMotion = Boolean(on);
}

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

const px = (n) => `${Math.round(n * 100) / 100}px`;

// The folder's sizes and shapes as CSS custom properties on `target`
// (:root for the gallery's folders; a mini folder sets its own).
export function applyFolderTokens(target, width = FOLDER.width) {
  const g = folderGeometry(width);
  const set = (name, value) => target.style.setProperty(name, value);
  set('--folder-scale', String(g.scale));
  set('--folder-w', px(g.width));
  set('--folder-h', px(g.height));
  set('--folder-front-h', px(g.frontHeight));
  set('--folder-radius', px(g.radius));
  set('--folder-perspective', `${FOLDER.perspective}px`);
  set('--folder-card-w', px(g.cardWidth));
  set('--folder-card-h', px(g.cardHeight));
  set('--folder-card-radius', px(g.cardRadius));
  set('--folder-art-inset', `${FOLDER.artInset * 100}%`);
  set('--folder-label-pad', px(width * FOLDER.labelPadRatio));
  set('--folder-name-size', px(width * FOLDER.nameSizeRatio));
  set('--folder-count-size', px(width * FOLDER.countSizeRatio));
  set('--folder-card-pad', px(FOLDER.cardPad * g.scale));
  set('--folder-card-name-size', px(FOLDER.cardNameSize * g.scale));
  set('--folder-card-detail-size', px(FOLDER.cardDetailSize * g.scale));
  set('--folder-card-line', px(FOLDER.cardLineHeight * g.scale));
  set('--folder-rim-end', px(g.tabHeight + 28 * g.scale));
  set('--folder-back-shape', `path("${backPath(g.width, g.height, g)}")`);
  set('--folder-front-shape', `path("${frontPath(g.width, g.frontHeight, g)}")`);
}

// The edge stroke's vertical gradient, defined once for the whole page.
function ensureEdgeGradient() {
  if (document.getElementById(EDGE_GRADIENT_ID)) return;
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('class', 'svg-defs');
  svg.setAttribute('aria-hidden', 'true');
  const defs = document.createElementNS(SVG_NS, 'defs');
  const gradient = document.createElementNS(SVG_NS, 'linearGradient');
  gradient.id = EDGE_GRADIENT_ID;
  gradient.setAttribute('x1', '0');
  gradient.setAttribute('y1', '0');
  gradient.setAttribute('x2', '0');
  gradient.setAttribute('y2', '1');
  for (const [offset, cls] of [['0', 'folder-edge-top'], ['1', 'folder-edge-bottom']]) {
    const stop = document.createElementNS(SVG_NS, 'stop');
    stop.setAttribute('offset', offset);
    stop.setAttribute('class', cls);
    gradient.append(stop);
  }
  defs.append(gradient);
  svg.append(defs);
  document.body.append(svg);
}

// The folder's art (no tile around it): used by FolderTile and by the
// folder view's heading. -> { root, cards, front, name, count }
export function buildFolderArt({ pattern = 'holo', name = '', count = '' } = {}) {
  ensureEdgeGradient();
  const root = el('div', 'folder');
  const back = el('div', 'folder__back');
  back.append(el('div', `folder__pattern folder__pattern--${pattern}`));
  const cards = el('div', 'folder__cards');
  const front = el('div', 'folder__front');
  const edge = document.createElementNS(SVG_NS, 'svg');
  edge.setAttribute('class', 'folder__edge');
  edge.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS(SVG_NS, 'path');
  path.setAttribute('stroke', `url(#${EDGE_GRADIENT_ID})`);
  edge.append(path);
  const label = el('div', 'folder__label');
  const nameEl = el('span', 'tile__name folder__name', name);
  const countEl = el('span', 'folder__count', count);
  label.append(nameEl, countEl);
  front.append(el('div', 'folder__rim'), edge, label);
  root.append(back, cards, front);
  return { root, cards, front, name: nameEl, count: countEl };
}

function buildCard(info) {
  const card = el('div', 'folder__card');
  const head = el('div', 'folder__card-head');
  head.append(el('span', 'folder__card-name', info.name), el('span', 'folder__card-detail', info.detail));
  card.append(head, el('div', 'folder__card-line'), el('div', 'folder__card-line folder__card-line--short'));
  return card;
}

const transitionCss = (parts) => parts.map(({ prop, duration, easing, delay = 0 }) => `${prop} ${duration}ms ${easing} ${delay}ms`).join(', ');

export class FolderTile {
  element;
  #item;
  #parts;
  #g = folderGeometry();
  #cards = []; // shown cards, front first: { id, el }
  #pointer = false;
  #focus = false;
  #drag = false;
  #holds = 0;
  #raised = false;
  #playing = 0; // sequences in flight
  #timers = new Set();
  #countText = '';
  #countTimer = null;

  // before: { cards, count } the folder showed last time it was on screen
  // (or empty, for a folder that was just made), so update() can animate
  // from there. Without it the tile starts as `item`.
  constructor(item, now = new Date(), before = null) {
    const start = before ? { ...item, cards: before.cards, count: before.count } : item;
    this.#item = start;
    const tile = el('div', 'tile tile--folder');
    tile.dataset.key = item.key;
    tile.tabIndex = -1;
    tile.setAttribute('role', 'option');
    tile.setAttribute('aria-selected', 'false');
    const art = el('div', 'tile__art');
    this.#countText = itemDetail(start, now);
    this.#parts = buildFolderArt({ pattern: item.pattern, name: item.name, count: this.#countText });
    art.append(this.#parts.root);
    tile.append(art);
    this.element = tile;
    tile.setAttribute('aria-label', itemLabel(item, now));
    this.#resync();

    tile.addEventListener('pointerenter', () => { this.#pointer = true; this.#applyRaise(); });
    tile.addEventListener('pointerleave', () => { this.#pointer = false; this.#applyRaise(); });
    // Keyboard focus raises it; a mouse click's focus doesn't (the pointer does).
    tile.addEventListener('focus', () => { this.#focus = tile.matches(':focus-visible'); this.#applyRaise(); });
    tile.addEventListener('blur', () => { this.#focus = false; this.#applyRaise(); });
  }

  get item() { return this.#item; }
  get cardIds() { return this.#cards.map((c) => c.id); }
  get raised() { return this.#raised; }

  // New data for the same folder. changes: { arrivals, departures } (cards
  // as { id, name, detail }) to play: projects that arrived (dropped in one
  // after another) and left (lifted out). Without changes the cards follow
  // at once, or once the folder is back at rest if something is playing.
  update(item, now = new Date(), changes = null) {
    this.#item = item;
    const tile = this.element;
    tile.dataset.key = item.key;
    tile.setAttribute('aria-label', itemLabel(item, now));
    if (this.#parts.name.isConnected && this.#parts.name.textContent !== item.name) this.#parts.name.textContent = item.name;
    this.#setCount(itemDetail(item, now));
    if (changes && (changes.arrivals?.length || changes.departures?.length)) this.#play(changes);
    else if (this.#playing === 0 && !this.#raised) this.#resync();
    else if (this.#playing === 0) this.#resyncRaised();
  }

  // While something is dragged over it.
  setDragOver(on) {
    this.#drag = on;
    this.#applyRaise();
  }

  #play({ arrivals = [], departures = [] }) {
    if (reducedMotion) {
      this.#resync();
      return;
    }
    this.#playing++;
    this.#holds++;
    this.#applyRaise();
    let at = 0;
    for (const info of departures) {
      this.#later(at, () => this.#liftOut(info));
      at += M.dropGapMs;
    }
    if (departures.length && arrivals.length) at += M.liftMs - M.dropGapMs;
    for (const info of arrivals) {
      this.#later(at, () => this.#dropIn(info));
      at += M.dropGapMs;
    }
    const lastEnd = arrivals.length
      ? at - M.dropGapMs + M.dropMs + M.dropRestMs
      : at - M.dropGapMs + M.liftMs + M.liftRestMs;
    this.#later(lastEnd, () => {
      this.#playing--;
      this.#holds--;
      this.#applyRaise();
    });
  }

  // Stops everything (the tile is leaving the page).
  dispose() {
    for (const t of this.#timers) clearTimeout(t);
    this.#timers.clear();
    clearTimeout(this.#countTimer);
  }

  // ---- Internals -----------------------------------------------------------------

  #later(ms, fn) {
    const t = setTimeout(() => { this.#timers.delete(t); fn(); }, ms);
    this.#timers.add(t);
  }

  #setCount(text) {
    if (text === this.#countText) return;
    this.#countText = text;
    const count = this.#parts.count;
    clearTimeout(this.#countTimer);
    count.style.transition = `opacity ${M.countFadeMs}ms linear`;
    count.style.opacity = '0';
    this.#countTimer = setTimeout(() => {
      count.textContent = this.#countText;
      count.style.opacity = '1';
    }, M.countFadeMs);
  }

  #place(card, depth, state, transition = null) {
    const { el: node } = card;
    node.style.zIndex = String(10 - depth);
    node.style.transition = transition ?? 'none';
    node.style.transform = `translate3d(${px(cardLeft(this.#g, depth))}, ${px(cardTop(this.#g, state, depth))}, 0)`;
  }

  #addCard(info, { at = 'front' } = {}) {
    const card = { id: info.id, el: buildCard(info) };
    if (at === 'front') {
      this.#cards.unshift(card);
      this.#parts.cards.append(card.el);
    } else {
      this.#cards.push(card);
      this.#parts.cards.prepend(card.el);
    }
    return card;
  }

  // Cards = the item's (its 3 most recently opened projects), placed for the
  // current state without travelling.
  #resync() {
    const wanted = this.#item.cards ?? [];
    this.#parts.cards.replaceChildren();
    this.#cards = [];
    for (const info of wanted) this.#addCard(info, { at: 'back' });
    this.#cards.forEach((card, depth) => this.#place(card, depth, this.#raised ? 'hover' : 'rest'));
  }

  // Raised and idle (e.g. a rename while hovered): only rebuild if the set changed.
  #resyncRaised() {
    const wanted = (this.#item.cards ?? []).map((c) => c.id).join();
    if (wanted !== this.cardIds.join()) this.#resync();
  }

  #applyRaise() {
    const raised = this.#pointer || this.#focus || this.#drag || this.#holds > 0;
    if (raised === this.#raised) return;
    this.#raised = raised;
    this.#parts.root.dataset.raised = String(raised);
    const count = this.#cards.length;
    const state = raised ? 'hover' : 'rest';
    this.#cards.forEach((card, depth) => {
      const t = cardTransition(raised, depth, count, { reduced: reducedMotion });
      this.#place(card, depth, state, transitionCss([{ prop: 'transform', ...t }]));
    });
    const tilt = tiltTransition(raised, { reduced: reducedMotion });
    this.#parts.front.style.transition = transitionCss([{ prop: 'transform', ...tilt }]);
    this.#parts.front.style.transform = raised ? `rotateX(${M.tiltDeg}deg)` : 'none';
    // Back at rest: catch up with the real card order (hidden behind the glass now).
    if (!raised && this.#playing === 0) {
      const settle = (count - 1) * M.leaveStaggerMs + M.leaveMs + SETTLE_SLACK_MS;
      this.#later(reducedMotion ? 0 : settle, () => {
        if (!this.#raised && this.#playing === 0) this.#resyncRaised();
      });
    }
  }

  #dropIn(info) {
    const card = this.#addCard(info, { at: 'front' });
    card.el.style.opacity = '0';
    this.#place(card, 0, 'drop');
    void card.el.offsetWidth; // start from above, not from wherever
    card.el.style.opacity = '1';
    this.#place(card, 0, 'hover', transitionCss([
      { prop: 'transform', duration: M.dropMs, easing: overshootEase(M.dropOvershoot) },
      { prop: 'opacity', duration: M.dropFadeMs, easing: 'linear' },
    ]));
    const settle = transitionCss([{
      prop: 'transform',
      duration: M.dropMs * M.settleShare,
      easing: overshootEase(M.dropOvershoot * M.settleOvershootShare),
      delay: M.dropMs * M.settleDelayShare,
    }]);
    for (let depth = 1; depth < this.#cards.length && depth < FOLDER.maxCards; depth++) {
      this.#place(this.#cards[depth], depth, 'hover', settle);
    }
    // More than three: the backmost fades out.
    while (this.#cards.length > FOLDER.maxCards) {
      const gone = this.#cards.pop();
      gone.el.style.transition = `opacity ${M.overflowFadeMs}ms linear ${M.dropMs * M.settleDelayShare}ms`;
      gone.el.style.opacity = '0';
      this.#later(M.dropMs * M.settleDelayShare + M.overflowFadeMs, () => gone.el.remove());
    }
  }

  #liftOut(info) {
    let index = this.#cards.findIndex((c) => c.id === info.id);
    let card;
    if (index === -1) {
      // Not one of the shown cards: it rises from behind the glass at the front.
      card = this.#addCard(info, { at: 'front' });
      this.#place(card, 0, 'rest');
      void card.el.offsetWidth;
      index = 0;
    } else {
      card = this.#cards[index];
    }
    this.#cards.splice(index, 1);
    card.el.style.zIndex = '20';
    card.el.style.transition = transitionCss([
      { prop: 'transform', duration: M.liftMs, easing: M.liftEase },
      { prop: 'opacity', duration: M.liftMs, easing: M.liftFadeEase },
    ]);
    card.el.style.transform = `translate3d(${px(cardLeft(this.#g, index))}, ${px(cardTop(this.#g, 'lift', index))}, 0)`;
    card.el.style.opacity = '0';
    this.#later(M.liftMs, () => card.el.remove());

    // The rest step forward; the next project slides in at the back.
    const step = cardTransition(true, 0, 0);
    this.#cards.forEach((c, depth) => this.#place(c, depth, 'hover', transitionCss([{ prop: 'transform', ...step }])));
    const next = (this.#item.cards ?? []).find((c) => !this.#cards.some((x) => x.id === c.id) && c.id !== info.id);
    if (next && this.#cards.length < FOLDER.maxCards) {
      const back = this.#addCard(next, { at: 'back' });
      const depth = this.#cards.length - 1;
      back.el.style.opacity = '0';
      this.#place(back, depth, 'rest');
      void back.el.offsetWidth;
      back.el.style.opacity = '1';
      this.#place(back, depth, 'hover', transitionCss([
        { prop: 'transform', ...cardTransition(true, depth, depth + 1) },
        { prop: 'opacity', duration: M.riseMs, easing: 'linear' },
      ]));
    }
  }
}

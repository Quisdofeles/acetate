// A glass context menu (UI kit). One open at a time. Keyboard: arrows move,
// Enter/Space choose, ArrowRight opens a submenu, ArrowLeft/Esc go back,
// Tab or a click outside closes. Focus returns where it was.
//
// items: [{ label, hint?, checked?, disabled?, action?, submenu?: items }
//         | { separator: true }]

const EDGE = 8; // keep this far from the window edges (px)

let current = null; // { close }

export function closeMenu() {
  current?.close();
}

export function isMenuOpen() {
  return current !== null;
}

// Opens a menu at (x, y) in window coordinates: its top-left corner there,
// or its bottom edge (above: true) / right edge (alignRight: true).
// focusFirst: start with the first item active (menus opened from the
// keyboard). -> close function
export function openMenu(items, {
  x, y, label = 'Menu', focusFirst = false, above = false, alignRight = false,
} = {}) {
  closeMenu();
  const returnFocus = document.activeElement;
  const levels = []; // open menus, root first
  let closed = false;

  const close = () => {
    if (closed) return;
    closed = true;
    for (const level of levels) level.el.remove();
    document.removeEventListener('pointerdown', onPointerDown, true);
    window.removeEventListener('blur', close);
    window.removeEventListener('resize', close);
    if (current?.close === close) current = null;
    if (returnFocus?.isConnected) returnFocus.focus({ preventScroll: true });
  };

  const onPointerDown = (event) => {
    if (!levels.some((level) => level.el.contains(event.target))) close();
  };

  const closeFrom = (depth) => {
    for (const level of levels.splice(depth)) level.el.remove();
  };

  const choose = (item) => {
    if (item.disabled || item.submenu) return;
    close();
    item.action?.();
  };

  function openLevel(levelItems, position, depth, focusFirst) {
    closeFrom(depth);
    const el = document.createElement('div');
    el.className = 'menu glass';
    el.setAttribute('role', 'menu');
    el.setAttribute('aria-label', label);
    el.tabIndex = -1;
    const level = { el, items: [], active: -1 };

    for (const item of levelItems) {
      if (item.separator) {
        const sep = document.createElement('div');
        sep.className = 'menu__separator';
        sep.setAttribute('role', 'separator');
        el.append(sep);
        continue;
      }
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'menu__item';
      button.tabIndex = -1;
      button.disabled = Boolean(item.disabled);
      button.setAttribute('role', item.checked === undefined ? 'menuitem' : 'menuitemradio');
      if (item.checked !== undefined) button.setAttribute('aria-checked', String(item.checked));
      if (item.submenu) button.setAttribute('aria-haspopup', 'menu');
      const check = document.createElement('span');
      check.className = 'menu__check';
      check.textContent = item.checked ? '✓' : '';
      const text = document.createElement('span');
      text.className = 'menu__label';
      text.textContent = item.label;
      const hint = document.createElement('span');
      hint.className = 'menu__hint';
      hint.textContent = item.submenu ? '›' : (item.hint ?? '');
      button.append(check, text, hint);

      const index = level.items.length;
      level.items.push({ item, button });
      button.addEventListener('pointerenter', () => {
        setActive(level, index);
        if (item.submenu && !item.disabled) openSub(level, index, depth, false);
        else closeFrom(depth + 1);
      });
      button.addEventListener('click', () => {
        if (item.submenu) openSub(level, index, depth, true);
        else choose(item);
      });
      el.append(button);
    }
    el.addEventListener('keydown', (event) => onKey(event, level, depth));
    document.body.append(el);
    levels.push(level);
    place(el, position);
    el.focus({ preventScroll: true });
    if (focusFirst) move(level, 1);
    return level;
  }

  function openSub(level, index, depth, focusFirst) {
    const { item, button } = level.items[index];
    if (levels[depth + 1]?.owner === button) {
      if (focusFirst) move(levels[depth + 1], 1);
      return;
    }
    const rect = button.getBoundingClientRect();
    const sub = openLevel(item.submenu, { x: rect.right + 2, y: rect.top - 5, flipX: rect.left - 2 }, depth + 1, focusFirst);
    sub.owner = button;
    if (!focusFirst) level.el.focus({ preventScroll: true });
  }

  function setActive(level, index) {
    level.active = index;
    level.items.forEach(({ button }, i) => {
      if (i === index) button.dataset.active = 'true';
      else delete button.dataset.active;
    });
  }

  function move(level, step) {
    const n = level.items.length;
    for (let k = 1; k <= n; k++) {
      const i = (((level.active === -1 && step < 0 ? 0 : level.active) + step * k) % n + n) % n;
      if (!level.items[i].item.disabled) {
        setActive(level, i);
        return;
      }
    }
  }

  function onKey(event, level, depth) {
    const entry = level.items[level.active];
    switch (event.key) {
      case 'ArrowDown': move(level, 1); break;
      case 'ArrowUp': move(level, -1); break;
      case 'Home': setActive(level, -1); move(level, 1); break;
      case 'End': setActive(level, 0); move(level, -1); break;
      case 'ArrowRight':
        if (entry?.item.submenu && !entry.item.disabled) openSub(level, level.active, depth, true);
        break;
      case 'ArrowLeft':
        if (depth > 0) {
          closeFrom(depth);
          levels[depth - 1].el.focus({ preventScroll: true });
        }
        break;
      case 'Enter':
      case ' ':
        if (!entry) break;
        if (entry.item.submenu) openSub(level, level.active, depth, true);
        else choose(entry.item);
        break;
      case 'Escape':
        if (depth > 0) {
          closeFrom(depth);
          levels[depth - 1].el.focus({ preventScroll: true });
        } else close();
        break;
      case 'Tab': close(); break;
      default: return;
    }
    event.preventDefault();
    event.stopPropagation();
  }

  function place(el, { x: px, y: py, flipX, above: up = false, alignRight: right = false }) {
    const { width, height } = el.getBoundingClientRect();
    let left = right ? px - width : px;
    if (left + width > window.innerWidth - EDGE) left = flipX !== undefined ? flipX - width : window.innerWidth - EDGE - width;
    const top = Math.min(up ? py - height : py, window.innerHeight - EDGE - height);
    el.style.left = `${Math.max(EDGE, left)}px`;
    el.style.top = `${Math.max(EDGE, top)}px`;
  }

  current = { close };
  openLevel(items, { x, y, above, alignRight }, 0, focusFirst);
  document.addEventListener('pointerdown', onPointerDown, true);
  window.addEventListener('blur', close);
  window.addEventListener('resize', close);
  return close;
}

// For menus opened from the keyboard (Shift+F10, the Menu key): by an
// element, with the first item active.
export function openMenuAt(element, items, options = {}) {
  const rect = element.getBoundingClientRect();
  return openMenu(items, { x: rect.left + 24, y: rect.top + 24, focusFirst: true, ...options });
}

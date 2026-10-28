// Glass dialogs (UI kit): askName (a name field) and confirm. Enter confirms,
// Esc or a click on the scrim cancels, Tab stays inside, focus returns
// where it was. Native message boxes are still used for errors and notices.

function button(label, className) {
  const el = document.createElement('button');
  el.type = 'button';
  el.className = `btn btn--small ${className}`;
  el.textContent = label;
  return el;
}

// -> Promise resolving to what `finish` is called with.
function showDialog({ title, message, body, confirmLabel, value }) {
  return new Promise((resolve) => {
    const returnFocus = document.activeElement;
    const scrim = document.createElement('div');
    scrim.className = 'dialog-scrim';
    const dialog = document.createElement('div');
    dialog.className = 'dialog glass';
    dialog.setAttribute('role', 'dialog');
    dialog.setAttribute('aria-modal', 'true');

    const heading = document.createElement('h2');
    heading.className = 'dialog__title';
    heading.id = `dialog-title-${Date.now()}`;
    heading.textContent = title;
    dialog.setAttribute('aria-labelledby', heading.id);
    dialog.append(heading);
    if (message) {
      const text = document.createElement('p');
      text.className = 'dialog__message';
      text.textContent = message;
      dialog.append(text);
    }
    if (body) {
      body.classList.add('dialog__body');
      dialog.append(body);
    }
    const buttons = document.createElement('div');
    buttons.className = 'dialog__buttons';
    const cancel = button('Cancel', 'btn--text');
    const ok = button(confirmLabel, 'btn--primary');
    buttons.append(cancel, ok);
    dialog.append(buttons);
    scrim.append(dialog);

    const finish = (result) => {
      scrim.remove();
      if (returnFocus?.isConnected) returnFocus.focus({ preventScroll: true });
      resolve(result);
    };
    cancel.addEventListener('click', () => finish(null));
    ok.addEventListener('click', () => finish(value()));
    scrim.addEventListener('pointerdown', (event) => { if (event.target === scrim) finish(null); });
    dialog.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') finish(null);
      else if (event.key === 'Enter' && event.target !== cancel) finish(value());
      else if (event.key === 'Tab') {
        const focusable = [...dialog.querySelectorAll('input, button')];
        const i = focusable.indexOf(document.activeElement);
        const next = focusable[(i + (event.shiftKey ? -1 : 1) + focusable.length) % focusable.length];
        next.focus();
      } else return;
      event.preventDefault();
      event.stopPropagation();
    });

    document.body.append(scrim);
    (body?.querySelector('input') ?? ok).focus();
    body?.querySelector('input')?.select();
  });
}

// -> the typed name (untrimmed; the caller checks it), or null if cancelled.
export function askName({ title, message, value = '', confirmLabel = 'Create', label = 'Name' }) {
  const body = document.createElement('div');
  const input = document.createElement('input');
  input.className = 'field';
  input.type = 'text';
  input.maxLength = 200;
  input.spellcheck = false;
  input.value = value;
  input.setAttribute('aria-label', label);
  body.append(input);
  return showDialog({ title, message, body, confirmLabel, value: () => input.value });
}

// -> true if confirmed.
export async function confirm({ title, message, confirmLabel = 'OK' }) {
  return (await showDialog({ title, message, confirmLabel, value: () => true })) === true;
}

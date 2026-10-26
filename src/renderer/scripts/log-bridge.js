// Sends the page's warnings, errors and uncaught failures to the log file in
// the main process (via window.acetate.log). Main rate-limits them.
// Messages are whatever code passes to console.warn/error, so never log
// document content there: file names and error messages only.

function describe(value) {
  if (value instanceof Error) return value.message;
  if (typeof value === 'string') return value;
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

export function installLogBridge(api) {
  const report = (level, args) => {
    const error = args.find((a) => a instanceof Error);
    api.log.report(level, args.map(describe).join(' '), error?.stack ?? null);
  };

  for (const level of ['warn', 'error']) {
    const original = console[level].bind(console);
    console[level] = (...args) => {
      original(...args);
      try {
        report(level, args);
      } catch {
        // never let logging break the page
      }
    };
  }

  window.addEventListener('error', (event) => {
    api.log.report('error', `Uncaught: ${event.message} (${event.filename}:${event.lineno})`, event.error?.stack ?? null);
  });
  window.addEventListener('unhandledrejection', (event) => {
    const reason = event.reason;
    api.log.report('error', `Unhandled rejection: ${describe(reason)}`, reason instanceof Error ? reason.stack : null);
  });
}

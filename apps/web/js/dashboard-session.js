// Session custody and SSE connection lifecycle for the Dashboard host.
// Kept free of DOM access so the lock, origin-switch, and reconnect rules
// are unit-testable under node:test; arahkan-host.js owns rendering.

export const SESSION_KEY = "arahkan.session";

// A remembered token is stored bound to the Gateway origin that issued
// it. Restoring it for any other origin discards it, so a token can
// never be replayed against a different Gateway after an origin switch
// or a reload. Legacy unbound values are discarded the same way.
export class SessionCustody {
  constructor(storage) {
    this.storage = storage;
    this.token = null;
    this.origin = "";
    this.generation = 0;
  }

  ticket() {
    return { generation: this.generation, origin: this.origin, token: this.token };
  }

  isCurrent(ticket) {
    return (
      ticket.generation === this.generation &&
      ticket.origin === this.origin &&
      ticket.token === this.token
    );
  }

  adopt(token, origin, remember) {
    this.token = token;
    this.origin = origin;
    if (remember) {
      this.storage.setItem(SESSION_KEY, JSON.stringify({ token, origin }));
    } else {
      this.storage.removeItem(SESSION_KEY);
    }
  }

  restore(origin) {
    this.origin = origin;
    const raw = this.storage.getItem(SESSION_KEY);
    if (!raw) return null;
    let bound = null;
    try {
      bound = JSON.parse(raw);
    } catch {
      bound = null;
    }
    if (!bound || typeof bound.token !== "string" || bound.origin !== origin) {
      this.storage.removeItem(SESSION_KEY);
      return null;
    }
    this.token = bound.token;
    return this.token;
  }

  // Lock always clears storage, even when no token is held in memory
  // (a pairing fragment can supersede the restore path while a
  // remembered token still sits in sessionStorage).
  lock() {
    this.storage.removeItem(SESSION_KEY);
    this.token = null;
    this.generation += 1;
  }

  // Returns true when the origin actually changed. Switching locks the
  // previous session first, so its token is never sent to the new
  // origin, and bumps the generation so in-flight work from the old
  // Gateway is discarded when it lands.
  switchOrigin(origin) {
    if (origin === this.origin) return false;
    this.lock();
    this.origin = origin;
    return true;
  }
}

// One live SSE stream at a time. restart() aborts the current stream
// and starts its replacement immediately; the aborted run clearing its
// own slot must not cancel or block the replacement.
export class SseConnection {
  constructor() {
    this.controller = null;
    this.timer = null;
  }

  get active() {
    return this.controller !== null;
  }

  start(run) {
    if (this.controller) return false;
    const controller = new AbortController();
    this.controller = controller;
    let outcome;
    try {
      outcome = run(controller.signal);
    } catch {
      outcome = null;
    }
    Promise.resolve(outcome).catch(() => {})
      .finally(() => {
        if (this.controller === controller) this.controller = null;
      });
    return true;
  }

  restart(run) {
    this.#clearTimer();
    const previous = this.controller;
    this.controller = null;
    previous?.abort();
    return this.start(run);
  }

  schedule(run, delayMs) {
    if (this.timer) return false;
    this.timer = setTimeout(() => {
      this.timer = null;
      this.start(run);
    }, delayMs);
    return true;
  }

  stop() {
    this.#clearTimer();
    const previous = this.controller;
    this.controller = null;
    previous?.abort();
  }

  #clearTimer() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }
}

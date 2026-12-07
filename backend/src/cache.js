// A value read from Google that is kept in memory and re-read when it gets
// old. Used by the tracker (Store) and the public site (PublicTree).
//   - refresh(): concurrent callers share one in-flight read;
//   - get(): re-reads first if the value is older than maxAgeMs (0 = never),
//     falling back to the last good value if that read fails. A timer alone
//     isn't enough on hosts that pause idle instances (Cloud Run): after a
//     quiet spell the first request would otherwise get stale data.
// Subclasses implement _read() and keep the result in this.value.

import { EventEmitter } from "node:events";

export class Refreshing extends EventEmitter {
  constructor({ maxAgeMs = 0, now = () => new Date() } = {}) {
    super();
    this.maxAgeMs = maxAgeMs;
    this.now = now; // → Date
    this.value = null;
    this.readAt = 0;
    this.lastError = null;
    this._inflight = null;
  }

  async _read() { throw new Error("not implemented"); }

  refresh() {
    this._inflight ??= (async () => {
      try {
        this.value = await this._read();
        this.readAt = this.now().getTime();
        this.lastError = null;
        return this.value;
      } catch (err) {
        this.lastError = { message: err.message, at: this.now().toISOString() };
        throw err;
      } finally {
        this._inflight = null;
      }
    })();
    return this._inflight;
  }

  async get() {
    if (!this.value) return this.refresh();
    if (this.maxAgeMs && this.now().getTime() - this.readAt > this.maxAgeMs) {
      try { return await this.refresh(); } catch { return this.value; }
    }
    return this.value;
  }
}

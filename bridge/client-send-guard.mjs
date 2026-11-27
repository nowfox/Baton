// A send held on the phone (suspended network, frozen WebView) must not run hours later.
export const SEND_EXPIRY_MS = 10 * 60 * 1000;

export function isExpiredSend(msg, now = Date.now()) {
  const sentAt = Number(msg?.sentAt);
  if (!Number.isFinite(sentAt) || sentAt <= 0) return false;
  return now - sentAt > SEND_EXPIRY_MS;
}

// One new-Session view owns one requestId; later sends from it join the Session
// the first one created instead of creating another.
export class NewSessionRequests {
  constructor(options = {}) {
    this.ttlMs = options.ttlMs || 24 * 60 * 60 * 1000;
    this.limit = options.limit || 1000;
    this.entries = new Map();
  }

  get(requestId, now = Date.now()) {
    if (!requestId) return '';
    const entry = this.entries.get(requestId);
    if (!entry) return '';
    if (now - entry.at > this.ttlMs) {
      this.entries.delete(requestId);
      return '';
    }
    return entry.sessionId;
  }

  delete(requestId, sessionId) {
    if (this.entries.get(requestId)?.sessionId === sessionId) this.entries.delete(requestId);
  }

  set(requestId, sessionId, now = Date.now()) {
    if (!requestId || !sessionId) return;
    this.entries.delete(requestId);
    this.entries.set(requestId, { sessionId, at: now });
    while (this.entries.size > this.limit) {
      this.entries.delete(this.entries.keys().next().value);
    }
  }
}

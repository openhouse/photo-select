import { isBillingLimitError } from './providerErrors.js';

// One episode covers all in-flight failures until the lane drains.
// A recovery check always uses an eligible, unsent group.
const delays = [30000, 60000, 120000];

// Only a confirmed Flex capacity code may open a Flex recovery window.
// Return fixed labels, never provider messages, unknown codes or headers.
export function classify429(body, flex, shouldRetry) {
  const { code, type } = body?.error ?? {};
  if ([code, type].some(value => value != null && typeof value !== 'string')) return 'unknown_429';
  if (isBillingLimitError(body) || [code, type].includes('credit_balance_exhausted')) return 'billing';
  if (shouldRetry?.split(',').some(value => value.trim().toLowerCase() === 'false')) return 'retry_veto';
  if (flex && code === 'flex_unavailable') return 'flex_unavailable';
  if (['rate_limit_exceeded', 'rate_limit_error', 'rate_limited'].includes(code ?? type)) return 'rate_limit';
  return 'unknown_429';
}

export function transientFailure(error, stage) {
  if (error.safe || stage === 'preflight') return false;
  if (error.status) return error.throttle || error.status === 408 || (error.status >= 500 && error.status <= 599);
  // Never reopen on a local check, redirect or TLS trust error. A response
  // with unreadable bytes is held at full exposure, without a parse retry.
  const cause = error.cause ?? error;
  if (/CERT|TLS|SSL|VERIFY|SELF_SIGNED|REDIRECT|UNABLE_TO_GET/i.test(cause.code ?? '') ||
      /certificate|redirect|self.signed|\btls\b|\bssl\b/i.test(cause.message ?? '')) return false;
  if (stage === 'body' || stage === 'envelope') return true;
  if (stage === 'request' && error.name === 'TypeError' && error.message === 'fetch failed') return true;
  return ['TimeoutError', 'AbortError'].includes(error.name) ||
    ['ECONNRESET', 'ETIMEDOUT', 'UND_ERR_SOCKET', 'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_HEADERS_TIMEOUT', 'UND_ERR_BODY_TIMEOUT',
      'ENOTFOUND', 'EAI_AGAIN', 'ECONNREFUSED', 'ENETUNREACH'].includes(error.cause?.code ?? error.code) ||
    (!error.cause && !error.code && error.name === 'TypeError' && error.message === 'fetch failed');
}

function providerDeadline(time, secondsOrDate, milliseconds) {
  const ms = String(milliseconds ?? '').trim();
  const raw = String(secondsOrDate ?? '').trim();
  if (/^\d+(?:\.\d+)?$/.test(ms)) return Math.min(Number.MAX_SAFE_INTEGER, time + Math.ceil(Number(ms)));
  if (/^\d+$/.test(raw)) return Math.min(Number.MAX_SAFE_INTEGER, time + Number(raw) * 1000);
  // Avoid loose numeric strings that Date.parse interprets as calendar years.
  if (/^[a-z]{3}/i.test(raw)) {
    const date = Date.parse(raw);
    if (Number.isFinite(date)) return date;
  }
  return null;
}

export function cooldown(previous, time, retryAfter, retryAfterMs, jitter = 0, flex = false) {
  const draining = previous?.phase === 'cooldown';
  const count = draining ? previous.count : (previous?.count ?? 0) + 1;
  const requested = providerDeadline(time, retryAfter, retryAfterMs);
  // Only an uninterrupted series of confirmed Flex refusals can extend
  // the ordinary three checks. A server delay is always a lower bound.
  const flexSince = flex ? (previous ? previous.flexSince : time) : undefined;
  const extended = Number.isSafeInteger(flexSince);
  const delay = delays[count - 1] ?? Math.min(900000, 30000 * 2 ** (count - 1));
  const extra = requested === null ? Math.ceil(delay * jitter / 4) : 0;
  const until = Math.max(draining ? previous.until : 0, time + delay + extra, requested ?? 0);
  if (previous?.phase === 'stopped' || (!extended && count > delays.length) ||
      requested - time > 3600000 || (extended && until > flexSince + 86400000)) {
    const blockedUntil = Math.max(previous?.blockedUntil ?? previous?.until ?? 0,
      Number.isSafeInteger(requested) ? requested : 0);
    return { phase: 'stopped', count: previous?.phase === 'stopped' ? previous.count : count,
      until: null, ...(blockedUntil > time && { blockedUntil }) };
  }
  return { phase: 'cooldown', count, until, ...(extended && { flexSince }) };
}

// Per provider, per live queue. A successful cache seed alone is not a
// successful read. Never count an adopted vote or a queued preparation here.
export class ReaderHealth {
  recent = [];
  lastFault = -Infinity;
  peak = 0;
  peakAt = -Infinity;
  limit;
  wave = 0;

  isolate(time, phase, error) {
    const sparse = time - this.lastFault >= 60000;
    this.lastFault = time;
    const proven = this.recent.length === 2 && this.recent[1] <= time && time - this.recent[0] <= 300000;
    this.recent = [];
    return sparse && proven && this.limit !== 1 && (phase === 'reader' || phase === 'cold') &&
      error.status !== 429 && !error.throttle && error.retryAfter == null;
  }

  probe() {
    this.limit = 1;
    this.recent = [];
    this.wave = 0;
  }

  verified(time, inflight, ceiling = Infinity) {
    if (time < this.peakAt || time - this.peakAt > 900000) this.peak = 0;
    if (inflight >= this.peak) {
      this.peak = inflight;
      this.peakAt = time;
    }
    this.recent.push(time);
    if (this.recent.length > 2) this.recent.shift();
    if (!this.limit || ++this.wave < Math.min(8, this.limit)) return;
    this.wave = 0;
    this.limit = this.limit === 1 ? Math.max(2, Math.min(16, Math.floor(this.peak / 2))) : this.limit * 2;
    if (this.limit >= ceiling) this.limit = undefined;
  }
}

// Reader deadlines also apply when no successor was funded. An isolated
// replacement only waits for its own timer and cannot delay other groups.
export function retryWindow(slot, time) {
  const a = slot?.attempts.at(-1);
  if (!a) return {};
  if (a.blockedUntil > time) return { stop: a.blockedUntil };
  const pending = slot.routineFor && slot.left && slot.attempts.length === 1;
  const until = a.retryAt ?? (pending && !a.rawHash ? a.time + 30000 : 0);
  if (!(until > time)) return {};
  if (!a.isolated) return { pause: until };
  return pending ? { defer: until } : {};
}

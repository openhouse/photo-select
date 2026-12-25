// One episode covers all in-flight failures until the lane drains.
// A recovery check always uses an eligible, unsent group.
const delays = [30000, 60000, 120000];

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

export function cooldown(previous, time, retryAfter) {
  if (previous?.phase === 'stopped') return previous;
  const draining = previous?.phase === 'cooldown';
  const count = draining ? previous.count : (previous?.count ?? 0) + 1;
  const requested = !retryAfter ? 0 : /^\d+$/.test(retryAfter)
    ? time + Number(retryAfter) * 1000 : Date.parse(retryAfter) || 0;
  if (count > delays.length || requested - time > 3600000)
    return { phase: 'stopped', count, until: null };
  return { phase: 'cooldown', count,
    until: Math.max(draining ? previous.until : 0, time + delays[count - 1], requested) };
}

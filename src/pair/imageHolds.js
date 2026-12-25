// A recovery receipt changes the active view of the first scan only. Keep
// its original hold and the failure it documents in the immutable journal.
import { check, digest } from '../core/anthropic.js';
import { readReviewCopy } from './reviewCopy.js';

export function resolveImageHold(root, planId, revision, holds) {
  check(revision.plan === planId, 'Wrong plan for reviewed photograph.');
  const copy = readReviewCopy(root, planId, revision.reviewCopy);
  const hold = holds.get(copy.index);
  check(hold?.group === copy.index + 1 &&
    digest(hold.ids) === digest(copy.ids) &&
    hold.errors?.length === 1 && hold.errors[0].id === copy.id,
    'Review copy does not resolve this exact image hold.');
  holds.delete(copy.index);
  return copy;
}

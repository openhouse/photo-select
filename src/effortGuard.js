export const RANK = { minimal: 0, low: 1, medium: 2, high: 3, xhigh: 4, max: 5 };

export function enforceEffortGuard(requestEffort) {
  const user = process.env.PHOTO_SELECT_USER_EFFORT || "minimal";
  if (user === "auto" || requestEffort === "auto") return;
  if (RANK[requestEffort] < RANK[user]) {
    throw new Error(`EffortGuard: requested ${requestEffort} < user ${user}`);
  }
}

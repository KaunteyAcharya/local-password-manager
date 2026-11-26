/** 4 free attempts, then 2s, 4s, 8s ... capped at 15 minutes. */
export const delayMs = (fails: number) => (fails < 5 ? 0 : Math.min(900, 2 ** (fails - 4)) * 1000);

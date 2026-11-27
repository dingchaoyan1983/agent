export const revealStep = (shown: number, total: number) =>
  Math.min(total, shown + Math.max(1, Math.ceil((total - shown) / 40)));

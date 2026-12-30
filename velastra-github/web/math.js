// Price and ladder maths, kept free of UI and network code.
export const SHAPES = {
  even: { label: "Even", weight: () => 1 },
  curve: { label: "Curve", weight: (x) => 0.12 + Math.exp(-(((x - 0.5) / 0.22) ** 2)) },
  near: { label: "Near price", weight: (x) => 1.15 - x },
  far: { label: "Far from price", weight: (x) => 0.15 + x },
};
export const sqrtAt = (tick) => Math.pow(1.0001, tick / 2);
/** token1 per token0, in whole tokens */
export const priceAt = (tick, pool) => Math.pow(1.0001, tick) * 10 ** (pool.token0.decimals - pool.token1.decimals);

/** Split `amount` of one coin into bins on the side of the price where only that coin is needed. */
export function buildBins({ pool, tick, side, percent, count, shape, amount }) {
  const s = pool.tickSpacing, dir = side === 0 ? 1 : -1;
  const width = Math.max(1, Math.round(Math.log(1 + percent / 100) / Math.log(1.0001) / count / s)) * s;
  const start = side === 0 ? (Math.floor(tick / s) + 1) * s : Math.floor(tick / s) * s;
  const w = Array.from({ length: count }, (_, i) => SHAPES[shape].weight(count === 1 ? 0.5 : i / (count - 1)));
  const units = w.map((x) => BigInt(Math.round((x / w.reduce((a, b) => a + b, 0)) * 1e9)));
  const sum = units.reduce((a, b) => a + b, 0n);
  const amounts = units.map((u) => (amount * u) / sum);
  amounts[Math.floor(count / 2)] += amount - amounts.reduce((a, b) => a + b, 0n);
  return amounts.map((a, i) => {
    const near = start + dir * i * width, far = near + dir * width;
    return { tickLower: Math.min(near, far), tickUpper: Math.max(near, far), amount0: side === 0 ? a : 0n, amount1: side === 1 ? a : 0n };
  });
}

/** Coins held by a position, as whole tokens. */
export function holdings(liquidity, tickLower, tickUpper, sqrtPriceX96, pool) {
  const p = Number(sqrtPriceX96) / 2 ** 96, a = sqrtAt(tickLower), b = sqrtAt(tickUpper), L = Number(liquidity), c = Math.min(Math.max(p, a), b);
  return [(L * (1 / c - 1 / b)) / 10 ** pool.token0.decimals, (L * (c - a)) / 10 ** pool.token1.decimals];
}

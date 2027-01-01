import { CREATOR_FEE_RIGHT_PERCENT, DAMM_FEE_DENOMINATOR, DAMM_PROTOCOL_FEE_PERCENT, DAMM_TRADING_FEE_NUMERATOR, ZKFUN_FEE_RIGHT_PERCENT } from '../graduation/constants';

function pct(ppm: bigint): string {
  return `${(Number(ppm) / 10_000).toFixed(2)}%`;
}

const postTotalPpm = (DAMM_TRADING_FEE_NUMERATOR * 1_000_000n) / DAMM_FEE_DENOMINATOR;
const postMeteoraPpm = (postTotalPpm * DAMM_PROTOCOL_FEE_PERCENT) / 100n;
const postLpPpm = postTotalPpm - postMeteoraPpm;

export const FEES = Object.freeze({
  launch: '0.001 ZEC',
  preGrad: Object.freeze({ total: '1.25%', zkfun: '0.70%', creator: '0.30%', meteora: '0.25%' }),
  postGrad: Object.freeze({
    total: pct(postTotalPpm),
    meteora: pct(postMeteoraPpm),
    creator: pct((postLpPpm * CREATOR_FEE_RIGHT_PERCENT) / 100n),
    zkfun: pct((postLpPpm * ZKFUN_FEE_RIGHT_PERCENT) / 100n),
    feeRights: `creator ${CREATOR_FEE_RIGHT_PERCENT}% / zkfun ${ZKFUN_FEE_RIGHT_PERCENT}%`,
    meteoraShareOfFee: `${DAMM_PROTOCOL_FEE_PERCENT}%`,
  }),
});

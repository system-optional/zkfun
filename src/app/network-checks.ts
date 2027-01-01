import { useEffect, useMemo, useState } from 'react';

import { readOfficialDammV2Config } from '../chain/official';
import { readOracleSelection, readWrappedZecMint } from '../chain/reads';
import { formatZecAtoms } from '../policy/selector';
import type { AppEnvironment } from './environment';
import { createRoutedLaunchChain, createRoutedReadChain } from './environment';

async function settle<T>(promise: Promise<T>): Promise<T | { error: string }> {
  try {
    return await promise;
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) };
  }
}

export type NetworkCheck = Readonly<{
  zecMintOk: boolean;
  oracleStatus: string;
  thresholdZec: string | null;
  dammConfigOk: boolean;
  checkedAt: number;
  raw: Readonly<{ zecMint: unknown; oracle: unknown; dammConfig: unknown }>;
}>;

export function useNetworkChecks(environment: AppEnvironment): Readonly<{ check: NetworkCheck | null; rerun: () => void }> {
  const chain = useMemo(() => createRoutedReadChain(environment), [environment]);
  const historyChain = useMemo(() => createRoutedLaunchChain(environment), [environment]);
  const [check, setCheck] = useState<NetworkCheck | null>(null);
  const [nonce, setNonce] = useState(0);
  useEffect(() => {
    let cancelled = false;
    document.body.dataset.networkStatus = 'running';
    void Promise.all([settle(readWrappedZecMint(chain)), settle(readOracleSelection(historyChain)), settle(readOfficialDammV2Config(chain))]).then(([zec, oracle, damm]) => {
      if (cancelled) return;
      const thresholdAtoms = (oracle as { thresholdAtoms?: unknown }).thresholdAtoms;
      const next: NetworkCheck = {
        zecMintOk: (zec as { ok?: boolean }).ok === true,
        oracleStatus: (oracle as { status?: string }).status ?? 'error',
        thresholdZec: typeof thresholdAtoms === 'bigint' ? formatZecAtoms(thresholdAtoms) : null,
        dammConfigOk: (damm as { official?: boolean }).official === true,
        checkedAt: Date.now(),
        raw: { zecMint: zec, oracle, dammConfig: damm },
      };
      setCheck(next);
      document.body.dataset.networkSummary = JSON.stringify({ zecMintOk: next.zecMintOk, oracleStatus: next.oracleStatus, dammConfigOk: next.dammConfigOk });
      document.body.dataset.networkStatus = 'done';
    });
    return () => {
      cancelled = true;
    };
  }, [chain, historyChain, nonce]);
  return { check, rerun: () => setNonce((n) => n + 1) };
}

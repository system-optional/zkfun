import type { Address } from '@solana/kit';
import type { ComponentType, ReactNode } from 'react';

import type { RpcEndpoint } from '../chain/rpc';
import type { LaunchDevToolsProps } from './LaunchPanel';

export type DeveloperTools = Readonly<{
  diagnosticsTitle: string;
  DiagnosticsPage: ComponentType<{ endpoints: readonly RpcEndpoint[] }>;
  NetworkTools: ComponentType;
  LaunchTools: ComponentType<LaunchDevToolsProps>;
  TestNetworkBadge: ComponentType<{ label: string }>;
  PostGradTestTrading: ComponentType<{ pool: Address; copyButton: ReactNode }>;
  usdFallbackTestNote: string;
  operatorSectionTestLabel?: string;
}>;

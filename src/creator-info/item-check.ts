import { getAddressEncoder } from '@solana/kit';

import type { DataItemTag, ParsedDataItem } from '../arweave/ans104';
import { bytesEqual } from '../chain/bytes';
import { CREATOR_INFO_ITEM_TYPE } from './chain';
import type { CreatorInfoAnchor, SignedCreatorInfoRevision } from './revision';

export function creatorInfoRevisionTags(signed: SignedCreatorInfoRevision): DataItemTag[] {
  const r = signed.revision;
  return [
    { name: 'Content-Type', value: 'application/json' },
    { name: 'App-Name', value: 'zkfun' },
    { name: 'Type', value: CREATOR_INFO_ITEM_TYPE },
    { name: 'Base-Mint', value: r.baseMint },
    { name: 'Creator', value: r.creator },
    { name: 'Launch-Record-Sha256', value: r.launch.recordSha256 },
    { name: 'Revision-Sequence', value: String(r.sequence) },
    { name: 'Previous-Revision-Sha256', value: r.previousRevisionSha256 ?? 'none' },
  ];
}

export function itemIsCreatorsRevision(anchor: CreatorInfoAnchor, item: Pick<ParsedDataItem, 'owner' | 'tags'>, signed: SignedCreatorInfoRevision): boolean {
  if (!bytesEqual(item.owner, new Uint8Array(getAddressEncoder().encode(anchor.creator)))) return false;
  const want = creatorInfoRevisionTags(signed);
  return item.tags.length === want.length && want.every((t, i) => item.tags[i]!.name === t.name && item.tags[i]!.value === t.value);
}

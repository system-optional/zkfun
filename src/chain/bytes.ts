import { getAddressDecoder, type Address } from '@solana/kit';

export function readU8(data: Uint8Array, offset: number): number {
  return view(data).getUint8(offset);
}

export function readU32(data: Uint8Array, offset: number): number {
  return view(data).getUint32(offset, true);
}

export function readI32(data: Uint8Array, offset: number): number {
  return view(data).getInt32(offset, true);
}

export function readU64(data: Uint8Array, offset: number): bigint {
  return view(data).getBigUint64(offset, true);
}

export function readI64(data: Uint8Array, offset: number): bigint {
  return view(data).getBigInt64(offset, true);
}

export function readAddress(data: Uint8Array, offset: number): Address {
  return getAddressDecoder().decode(data.subarray(offset, offset + 32));
}

export function toHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

export function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && a.every((value, i) => value === b[i]);
}

function view(data: Uint8Array): DataView {
  return new DataView(data.buffer, data.byteOffset, data.byteLength);
}

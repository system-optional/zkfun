export type ZipEntry = { name: string; method: number; crc: number; compressedSize: number; size: number; data: Uint8Array };
export function readZip(buf: Buffer): ZipEntry[];
export function storedEntry(name: string, bytes: Uint8Array): ZipEntry;
export function writeZip(entries: readonly ZipEntry[]): Buffer;

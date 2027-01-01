import { isSignature, type Signature } from '@solana/kit';

export function isSignatureText(value: unknown): value is Signature {
  if (typeof value !== 'string') return false;
  try {
    return isSignature(value);
  } catch {
    return false;
  }
}

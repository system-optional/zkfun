import { ALLOWED_IMAGE_INPUT_TYPES, MAX_IMAGE_BYTES, MAX_IMAGE_INPUT_BYTES, validateImageBytes, type ImageMime } from './metadata';

export type PreparedImage = Readonly<{ bytes: Uint8Array; mime: ImageMime; width: number; height: number; sourceBytes: number }>;

const MAX_SIDES = [512, 384, 256, 192];
const QUALITIES = [0.9, 0.8, 0.7, 0.6, 0.5, 0.4];
const OUTPUT_TYPES: readonly ImageMime[] = ['image/webp', 'image/jpeg'];
const MIN_SOURCE_SIDE = 32;
const MAX_SOURCE_SIDE = 8192;

export async function prepareLaunchImage(file: Blob): Promise<PreparedImage> {
  if (!(ALLOWED_IMAGE_INPUT_TYPES as readonly string[]).includes(file.type)) throw new Error(`Image type ${file.type || 'unknown'} is not supported (PNG, JPEG, WebP, GIF).`);
  if (file.size > MAX_IMAGE_INPUT_BYTES) throw new Error(`Image file is ${file.size} bytes; the maximum source size is ${MAX_IMAGE_INPUT_BYTES} bytes.`);
  const bitmap = await createImageBitmap(file);
  try {
    const { width: sourceWidth, height: sourceHeight } = bitmap;
    if (Math.min(sourceWidth, sourceHeight) < MIN_SOURCE_SIDE || Math.max(sourceWidth, sourceHeight) > MAX_SOURCE_SIDE) {
      throw new Error(`Image must be between ${MIN_SOURCE_SIDE} and ${MAX_SOURCE_SIDE} pixels per side.`);
    }
    for (const maxSide of MAX_SIDES) {
      const scale = Math.min(1, maxSide / Math.max(sourceWidth, sourceHeight));
      const width = Math.max(1, Math.round(sourceWidth * scale));
      const height = Math.max(1, Math.round(sourceHeight * scale));
      for (const type of OUTPUT_TYPES) {
        const canvas = drawScaled(bitmap, width, height, type === 'image/jpeg');
        for (const quality of QUALITIES) {
          const blob = await encode(canvas, type, quality);
          if (blob === null || blob.type !== type) break;
          if (blob.size > MAX_IMAGE_BYTES) continue;
          const bytes = new Uint8Array(await blob.arrayBuffer());
          if (validateImageBytes(bytes, type).ok) return { bytes, mime: type, width, height, sourceBytes: file.size };
        }
      }
    }
    throw new Error(`Image could not be compressed under ${MAX_IMAGE_BYTES} bytes.`);
  } finally {
    bitmap.close();
  }
}

type AnyCanvas = OffscreenCanvas | HTMLCanvasElement;

function drawScaled(bitmap: ImageBitmap, width: number, height: number, opaque: boolean): AnyCanvas {
  const canvas: AnyCanvas = typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(width, height) : Object.assign(document.createElement('canvas'), { width, height });
  const context = canvas.getContext('2d') as CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null;
  if (context === null) throw new Error('Canvas 2D is unavailable in this browser.');
  if (opaque) {
    context.fillStyle = '#ffffff';
    context.fillRect(0, 0, width, height);
  }
  context.imageSmoothingQuality = 'high';
  context.drawImage(bitmap, 0, 0, width, height);
  return canvas;
}

function encode(canvas: AnyCanvas, type: string, quality: number): Promise<Blob | null> {
  if ('convertToBlob' in canvas) return canvas.convertToBlob({ type, quality }).catch(() => null);
  return new Promise((resolve) => canvas.toBlob(resolve, type, quality));
}

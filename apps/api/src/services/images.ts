/**
 * Fotos aufbereiten: Inhalt wird als Bild dekodiert (keine Dateiendungs-Gläubigkeit),
 * automatisch gedreht, verkleinert und als WebP neu kodiert. Dabei fallen sämtliche
 * Metadaten weg – insbesondere GPS-Koordinaten und Gerätedaten aus dem EXIF (Datenschutz).
 */
import sharp, { type Metadata } from 'sharp';
import { badRequest } from '../lib/errors.js';

export const MAX_UPLOAD_BYTES = 15 * 1024 * 1024;
const ACCEPTED = new Set(['jpeg', 'png', 'webp', 'gif', 'heif', 'avif', 'tiff']);

export interface ProcessedImage {
  full: Buffer;
  thumb: Buffer;
  width: number;
  height: number;
}

export async function processImage(input: Buffer): Promise<ProcessedImage> {
  let meta: Metadata;
  try {
    meta = await sharp(input, { limitInputPixels: 60_000_000 }).metadata();
  } catch {
    throw badRequest('invalid_image', 'Die Datei ist kein lesbares Bild.');
  }
  if (!meta.format || !ACCEPTED.has(meta.format)) throw badRequest('invalid_image', 'Bildformat wird nicht unterstützt.');
  const base = () => sharp(input, { limitInputPixels: 60_000_000, failOn: 'error' }).rotate();
  try {
    const { data: full, info } = await base()
      .resize({ width: 2000, height: 2000, fit: 'inside', withoutEnlargement: true })
      .webp({ quality: 80 })
      .toBuffer({ resolveWithObject: true });
    const thumb = await base().resize({ width: 480, height: 480, fit: 'cover' }).webp({ quality: 70 }).toBuffer();
    return { full, thumb, width: info.width, height: info.height };
  } catch {
    throw badRequest('invalid_image', 'Das Bild konnte nicht verarbeitet werden.');
  }
}

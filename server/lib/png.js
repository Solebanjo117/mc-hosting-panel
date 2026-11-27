// @ts-check
import { HttpError } from './util.js';

/**
 * Ícono de la lista de servidores que manda el navegador ya recortado: PNG de 64×64 en base64.
 * Devuelve los bytes o lanza 400 si no es eso.
 * @param {unknown} png
 */
export function iconFromBase64(png) {
  const buf = Buffer.from(String(png || '').replace(/^data:image\/png;base64,/, ''), 'base64');
  const isPng = buf.length > 24 && buf.readUInt32BE(0) === 0x89504e47 && buf.toString('ascii', 12, 16) === 'IHDR';
  if (!isPng) throw new HttpError(400, 'El ícono debe ser una imagen PNG');
  if (buf.readUInt32BE(16) !== 64 || buf.readUInt32BE(20) !== 64) throw new HttpError(400, 'El ícono debe medir 64×64 píxeles');
  if (buf.length > 256 * 1024) throw new HttpError(400, 'El ícono es demasiado grande');
  return buf;
}

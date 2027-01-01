import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import sharp from 'sharp';

function numEnv(name, fallback) {
  const v = Number(process.env[name]);
  return Number.isFinite(v) ? v : fallback;
}

const CACHE_DIR = path.join(process.cwd(), '.cache', 'images');
const inflight = new Map();

async function readValidCache(cachePath) {
  try {
    const buf = await fs.readFile(cachePath);
    if (buf.length > 0) return buf;
    await fs.rm(cachePath, { force: true });
  } catch {}
  return null;
}

function render(file,maxEdge,quality){
  return sharp(file)
          .rotate()
          .resize({ width: maxEdge, height: maxEdge, fit: 'inside', withoutEnlargement: true })
          .jpeg({ quality, mozjpeg: true, chromaSubsampling: '4:2:0' })
          .toBuffer();
}

export function surrogateSettings() {
  return {maxEdge:numEnv('PHOTO_SELECT_IMAGE_MAX_EDGE',1600), quality:numEnv('PHOTO_SELECT_JPEG_QUALITY',75)};
}

// Paired reads supply the exact bytes hashed on a pinned file descriptor.
export function renderSurrogate(input, {maxEdge,quality}=surrogateSettings()) {
  return render(input,maxEdge,quality);
}

export async function getSurrogateImage(file,{isolated=false}={}) {
  const info = await fs.stat(file);
  const {maxEdge,quality} = surrogateSettings();
  if(isolated)return render(file,maxEdge,quality);
  const hash = crypto
    .createHash('sha1')
    .update(file)
    .update(String(info.mtimeMs))
    .update(String(info.size))
    .update(String(maxEdge))
    .update(String(quality))
    .digest('hex');
  const cachePath = path.join(CACHE_DIR, `${hash}.jpg`);
  const cached = await readValidCache(cachePath);
  if (cached) return cached;

  if (!inflight.has(cachePath)) {
    inflight.set(
      cachePath,
      (async () => {
        await fs.mkdir(CACHE_DIR, { recursive: true });
        const buf = await render(file,maxEdge,quality);
        if (!buf?.length) {
          throw new Error(`Generated empty surrogate for ${file}`);
        }
        const tempPath = `${cachePath}.${process.pid}.${Date.now()}.tmp`;
        await fs.writeFile(tempPath, buf);
        await fs.rename(tempPath, cachePath);
        return buf;
      })().finally(() => inflight.delete(cachePath))
    );
  }

  return inflight.get(cachePath);
}

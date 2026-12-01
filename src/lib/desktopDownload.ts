import type { DesktopArtifactInfo } from './api';

export interface DesktopDownloadProgress {
  loadedBytes: number;
  totalBytes: number;
  percent: number;
}

const CHUNK_SIZE_BYTES = 6 * 1024 * 1024; // 6 MiB per chunk (safely below Cloud Run 32 MiB HTTP cap)
const MAX_CHUNK_RETRIES = 3;

async function fetchChunkWithRetry(url: string, expectedLen: number): Promise<Uint8Array> {
  let lastError: Error | null = null;
  for (let attempt = 1; attempt <= MAX_CHUNK_RETRIES; attempt += 1) {
    try {
      const res = await fetch(url, { cache: 'no-store' });
      if (!res.ok) {
        const errText = await res.text().catch(() => '');
        throw new Error(`Chunk request failed (${res.status}): ${errText.slice(0, 120) || res.statusText}`);
      }
      const buf = new Uint8Array(await res.arrayBuffer());
      if (buf.byteLength !== expectedLen) {
        throw new Error(`Incomplete chunk: expected ${expectedLen} bytes, received ${buf.byteLength} bytes.`);
      }
      return buf;
    } catch (err) {
      lastError = err instanceof Error ? err : new Error(String(err));
      if (attempt < MAX_CHUNK_RETRIES) {
        await new Promise((r) => setTimeout(r, 350 * attempt));
      }
    }
  }
  throw lastError ?? new Error('Download failed.');
}

export async function downloadDesktopArtifact(
  artifact: DesktopArtifactInfo,
  onProgress?: (progress: DesktopDownloadProgress) => void
): Promise<void> {
  const totalBytes = artifact.sizeBytes;
  if (!Number.isFinite(totalBytes) || totalBytes <= 0) {
    throw new Error('Desktop package size is invalid or empty.');
  }

  const parts: BlobPart[] = [];
  let offset = 0;

  onProgress?.({ loadedBytes: 0, totalBytes, percent: 0 });

  while (offset < totalBytes) {
    const end = Math.min(totalBytes - 1, offset + CHUNK_SIZE_BYTES - 1);
    const expectedLen = end - offset + 1;
    const chunkUrl = `${artifact.downloadUrl}/chunk?start=${offset}&end=${end}&v=${encodeURIComponent(artifact.updatedAt)}`;
    const chunk = await fetchChunkWithRetry(chunkUrl, expectedLen);

    if (offset === 0) {
      if (artifact.kind === 'zip') {
        if (chunk.byteLength < 4 || chunk[0] !== 0x50 || chunk[1] !== 0x4b || chunk[2] !== 0x03 || chunk[3] !== 0x04) {
          throw new Error('Downloaded archive header is not a valid ZIP file.');
        }
      } else if (chunk.byteLength < 2 || chunk[0] !== 0x4d || chunk[1] !== 0x5a) {
        throw new Error('Downloaded installer header is not a valid Windows executable.');
      }
    }

    parts.push(chunk as unknown as BlobPart);
    offset = end + 1;
    onProgress?.({
      loadedBytes: offset,
      totalBytes,
      percent: Math.min(100, Math.round((offset / totalBytes) * 100)),
    });
  }

  const mime = artifact.kind === 'zip' ? 'application/zip' : 'application/octet-stream';
  const blob = new Blob(parts, { type: mime });
  if (blob.size !== totalBytes) {
    throw new Error(`Assembled file size mismatch (${blob.size} vs ${totalBytes} bytes).`);
  }

  const blobUrl = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = blobUrl;
  link.download = artifact.filename;
  link.style.display = 'none';
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(() => URL.revokeObjectURL(blobUrl), 60_000);
}

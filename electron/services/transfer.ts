import * as fs from 'fs';
import * as path from 'path';

interface TransferProgress {
  totalFiles: number;
  completedFiles: number;
  currentFile: string;
  percentage: number;
  status: 'transferring' | 'completed' | 'error';
  error?: string;
}

export async function copyTracks(
  sourcePaths: string[],
  destinationDir: string,
  onProgress: (progress: TransferProgress) => void
): Promise<{ success: boolean; copiedCount: number; errors: string[] }> {
  const errors: string[] = [];
  let copiedCount = 0;

  // Ensure destination directory exists
  await fs.promises.mkdir(destinationDir, { recursive: true });

  for (let i = 0; i < sourcePaths.length; i++) {
    const sourcePath = sourcePaths[i];
    const fileName = path.basename(sourcePath);
    let destPath = path.join(destinationDir, fileName);

    onProgress({
      totalFiles: sourcePaths.length,
      completedFiles: i,
      currentFile: fileName,
      percentage: Math.round((i / sourcePaths.length) * 100),
      status: 'transferring',
    });

    try {
      // Handle duplicate file names
      if (await fileExists(destPath)) {
        const ext = path.extname(fileName);
        const base = path.basename(fileName, ext);
        let counter = 1;
        while (await fileExists(destPath)) {
          destPath = path.join(destinationDir, `${base} (${counter})${ext}`);
          counter++;
        }
      }

      await copyFileWithStream(sourcePath, destPath);
      copiedCount++;
    } catch (err: any) {
      errors.push(`${fileName}: ${err.message}`);
    }
  }

  onProgress({
    totalFiles: sourcePaths.length,
    completedFiles: sourcePaths.length,
    currentFile: '',
    percentage: 100,
    status: errors.length > 0 ? 'error' : 'completed',
    error: errors.length > 0 ? errors.join('\n') : undefined,
  });

  return { success: errors.length === 0, copiedCount, errors };
}

async function copyFileWithStream(
  source: string,
  destination: string
): Promise<void> {
  const readStream = fs.createReadStream(source);
  const writeStream = fs.createWriteStream(destination);

  try {
    await new Promise<void>((resolve, reject) => {
      let settled = false;

      const fail = (err: Error) => {
        if (settled) return;
        settled = true;
        reject(err);
      };

      readStream.on('error', fail);
      writeStream.on('error', fail);
      writeStream.on('finish', () => {
        if (settled) return;
        settled = true;
        resolve();
      });

      readStream.pipe(writeStream);
    });
  } catch (err) {
    // Transfer failed partway through (USB unplugged, disk full, read error...).
    // Tear down the streams and remove the half-written destination file so the
    // device is never left with an unplayable track that later scans would
    // mistake for a healthy one.
    readStream.destroy();
    await closeStream(writeStream);
    await unlinkQuietly(destination);
    throw err;
  }
}

/** Destroy a write stream and wait until its file descriptor is closed. */
function closeStream(writeStream: fs.WriteStream): Promise<void> {
  return new Promise((resolve) => {
    if (writeStream.closed || writeStream.destroyed) {
      resolve();
      return;
    }
    writeStream.once('close', () => resolve());
    writeStream.once('error', () => resolve());
    writeStream.destroy();
  });
}

/** Best-effort delete; a missing or undeletable file must not mask the real error. */
async function unlinkQuietly(filePath: string): Promise<void> {
  try {
    await fs.promises.unlink(filePath);
  } catch {
    /* ignore - nothing to clean up, or the device is already gone */
  }
}

async function fileExists(filePath: string): Promise<boolean> {
  try {
    await fs.promises.access(filePath);
    return true;
  } catch {
    return false;
  }
}

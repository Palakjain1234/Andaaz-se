import fsp from 'node:fs/promises';
import path from 'node:path';

/**
 * Local disk storage adapter for uploaded cooking videos.
 * Writes atomically via a `.part` file before renaming into place.
 */
export function createLocalVideoStorageAdapter() {
  return {
    provider: 'local',

    async saveVideo({ sessionDir, filename, buffer }) {
      await fsp.mkdir(sessionDir, { recursive: true });
      const targetPath = path.join(sessionDir, filename);
      const tmpPath = `${targetPath}.part`;

      await fsp.writeFile(tmpPath, buffer);
      await fsp.rename(tmpPath, targetPath);

      return {
        provider: 'local',
        localPath: targetPath,
        uri: targetPath,
        key: path.basename(targetPath),
        sizeBytes: buffer.length,
      };
    },
  };
}

/**
 * S3 storage adapter contract.
 * Keeps a local staging copy only when requested for ffmpeg/OpenCV processing,
 * and uploads the canonical object to S3 using an injected S3 client or PutObject sender.
 */
export function createS3VideoStorageAdapter({
  bucket,
  region,
  keyPrefix = 'uploads',
  putObjectFn,
  localFallbackAdapter = createLocalVideoStorageAdapter(),
  keepLocalCopy = true,
} = {}) {
  if (!bucket) {
    throw new Error('S3 video storage requires a bucket name (S3_VIDEO_BUCKET).');
  }
  if (typeof putObjectFn !== 'function') {
    throw new Error(
      'S3 video storage requires putObjectFn (e.g., wrapping @aws-sdk/client-s3 PutObjectCommand).'
    );
  }

  return {
    provider: 's3',

    async saveVideo({ sessionDir, sessionId, filename, mimeType, buffer }) {
      const key = `${keyPrefix.replace(/\/+$/, '')}/${sessionId}/${filename}`;
      await putObjectFn({
        Bucket: bucket,
        Key: key,
        Body: buffer,
        ContentType: mimeType || 'video/mp4',
        Region: region,
      });

      let localPath = null;
      if (keepLocalCopy && sessionDir) {
        const staged = await localFallbackAdapter.saveVideo({
          sessionDir,
          filename,
          buffer,
        });
        localPath = staged.localPath;
      }

      return {
        provider: 's3',
        bucket,
        region: region || null,
        key,
        uri: `s3://${bucket}/${key}`,
        localPath,
        sizeBytes: buffer.length,
      };
    },
  };
}

/**
 * Factory selecting local disk or S3 video storage without changing callers.
 */
export function createVideoStorageAdapter({
  provider = process.env.VIDEO_STORAGE_PROVIDER?.trim().toLowerCase() || 'local',
  ...options
} = {}) {
  if (provider === 's3') {
    return createS3VideoStorageAdapter(options);
  }
  return createLocalVideoStorageAdapter();
}

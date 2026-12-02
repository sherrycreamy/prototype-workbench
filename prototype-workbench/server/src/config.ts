import os from 'node:os';
import path from 'node:path';

export function resolveDataDir(): string {
  const override = process.env.SD_DATA_DIR;
  if (override && override.trim()) return path.resolve(override);
  return path.join(os.homedir(), 'SpaceDesignLocal');
}

export const config = {
  host: '127.0.0.1',
  port: Number(process.env.SD_PORT || 4321),
  dataDir: resolveDataDir(),
};

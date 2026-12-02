import { getDb } from '../db/index.js';

/**
 * 键值型设置，落在 settings 表。
 * 只在「服务已经初始化」之后调用；读失败一律回退默认值，不让设置拖垮业务。
 */

export function getSetting(key: string, fallback = ''): string {
  try {
    const row = getDb().prepare('SELECT value FROM settings WHERE key = ?').get(key) as
      | { value: string }
      | undefined;
    return row?.value ?? fallback;
  } catch {
    return fallback;
  }
}

export function getNumberSetting(key: string, fallback: number): number {
  const n = Number(getSetting(key, String(fallback)));
  return Number.isFinite(n) ? n : fallback;
}

/** 布尔设置：'1' / 'true' / 'yes' 都算开 */
export function getBoolSetting(key: string, fallback: boolean): boolean {
  const raw = getSetting(key, fallback ? '1' : '0').trim().toLowerCase();
  if (['1', 'true', 'yes', 'on'].includes(raw)) return true;
  if (['0', 'false', 'no', 'off', ''].includes(raw)) return false;
  return fallback;
}

export function setSetting(key: string, value: string): void {
  getDb()
    .prepare(
      `INSERT INTO settings (key, value) VALUES (?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
    )
    .run(key, value);
}

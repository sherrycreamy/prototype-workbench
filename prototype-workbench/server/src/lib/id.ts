import { randomUUID } from 'node:crypto';

/** 生成路径安全的短 ID（12 位十六进制） */
export function newId(): string {
  return randomUUID().replace(/-/g, '').slice(0, 12);
}

export function now(): string {
  return new Date().toISOString();
}

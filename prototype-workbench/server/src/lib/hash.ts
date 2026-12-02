import crypto from 'node:crypto';

/** 内容哈希：sha1 前 12 位，用于资源文件命名 */
export function hashBuffer(buf: Buffer, len = 12): string {
  return crypto.createHash('sha1').update(buf).digest('hex').slice(0, len);
}

export function hashText(text: string, len = 12): string {
  return hashBuffer(Buffer.from(text, 'utf8'), len);
}

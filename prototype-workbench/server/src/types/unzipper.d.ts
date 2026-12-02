declare module 'unzipper' {
  import type { Readable, Writable } from 'node:stream';

  export interface ZipEntry {
    path: string;
    type: 'File' | 'Directory';
    stream(): Readable;
  }

  export interface ZipDirectory {
    files: ZipEntry[];
  }

  export function Extract(options: { path: string }): Writable & { on(event: string, cb: () => void): unknown };
  export function Open(source: string | Buffer): Promise<ZipDirectory>;
  export namespace Open {
    function file(filePath: string): Promise<ZipDirectory>;
  }
  export function Parse(): Readable;
}

import { EventEmitter } from 'node:events';

/**
 * 进程内事件总线。只给本机界面用（SSE），不落盘、不跨进程。
 * 事件丢了也不要紧：界面靠查询兜底，事件只负责「立刻知道」。
 */

export type EventType =
  | 'version.created'
  | 'comment.created'
  | 'comment.updated'
  | 'comment.deleted'
  | 'project.created'
  | 'project.deleted'
  | 'mcp.call'
  | 'migrate.progress'
  | 'style.updated'
  | 'file.changed';

export interface WorkbenchEvent {
  /** 自增序号，前端可用来判断是否断档 */
  seq: number;
  type: EventType;
  at: string;
  projectId?: string;
  pageId?: string;
  /** 事件附带的简要信息，前端提示用 */
  message?: string;
  data?: Record<string, unknown>;
}

type Listener = (event: WorkbenchEvent) => void;

const bus = new EventEmitter();
bus.setMaxListeners(50);

let seq = 0;
/** 保留最近 50 条，SSE 重连时补发，避免刷新瞬间漏事件 */
const recent: WorkbenchEvent[] = [];

export function emitEvent(type: EventType, payload: Omit<WorkbenchEvent, 'seq' | 'type' | 'at'> = {}): WorkbenchEvent {
  const event: WorkbenchEvent = {
    seq: ++seq,
    type,
    at: new Date().toISOString(),
    ...payload,
  };
  recent.push(event);
  if (recent.length > 50) recent.shift();
  bus.emit('event', event);
  return event;
}

export function subscribe(listener: Listener): () => void {
  bus.on('event', listener);
  return () => bus.off('event', listener);
}

/** 取 seq 之后的事件，用于 SSE 重连补齐 */
export function eventsSince(lastSeq: number): WorkbenchEvent[] {
  return recent.filter((e) => e.seq > lastSeq);
}

export function currentSeq(): number {
  return seq;
}

/** 测试用：清空历史，避免用例之间互相影响 */
export function resetEvents(): void {
  recent.length = 0;
  seq = 0;
}

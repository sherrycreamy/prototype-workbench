import { useEffect, useRef, useState } from 'react';

export interface WorkbenchEvent {
  seq: number;
  type: string;
  at: string;
  projectId?: string;
  pageId?: string;
  message?: string;
  data?: Record<string, unknown>;
}

/**
 * 全局只建一条 SSE 连接，多处订阅共用。
 * 断线由 EventSource 自己重连，重连会带 Last-Event-ID，服务端补发漏掉的事件。
 */

type Listener = (event: WorkbenchEvent) => void;

const listeners = new Set<Listener>();
const connectionListeners = new Set<(connected: boolean) => void>();
let source: EventSource | null = null;
let connected = false;

const EVENT_TYPES = [
  'version.created',
  'comment.created',
  'comment.updated',
  'comment.deleted',
  'mcp.call',
  'migrate.progress',
  'project.created',
  'project.deleted',
  'style.updated',
  'file.changed',
];

function setConnected(next: boolean) {
  connected = next;
  connectionListeners.forEach((fn) => fn(next));
}

function dispatch(raw: string) {
  try {
    const event = JSON.parse(raw) as WorkbenchEvent;
    listeners.forEach((fn) => fn(event));
  } catch {
    /* 心跳等非 JSON 负载，忽略 */
  }
}

function ensureSource() {
  if (source || listeners.size === 0) return;
  source = new EventSource('/api/events');
  source.onopen = () => setConnected(true);
  source.onerror = () => setConnected(false);
  source.onmessage = (ev) => dispatch(ev.data);
  EVENT_TYPES.forEach((type) => {
    source!.addEventListener(type, (ev) => dispatch((ev as MessageEvent).data));
  });
}

function releaseIfIdle() {
  if (listeners.size > 0 || !source) return;
  source.close();
  source = null;
  setConnected(false);
}

export function useWorkbenchEvents(onEvent: Listener): { connected: boolean } {
  const handler = useRef(onEvent);
  handler.current = onEvent;
  const [isConnected, setIsConnected] = useState(connected);

  useEffect(() => {
    const listener: Listener = (event) => handler.current(event);
    listeners.add(listener);
    const onConn = (v: boolean) => setIsConnected(v);
    connectionListeners.add(onConn);
    ensureSource();
    setIsConnected(connected);
    return () => {
      listeners.delete(listener);
      connectionListeners.delete(onConn);
      releaseIfIdle();
    };
  }, []);

  return { connected: isConnected };
}

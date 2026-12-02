import type { FastifyInstance } from 'fastify';
import { eventsSince, subscribe, currentSeq, type WorkbenchEvent } from '../services/events.js';

/**
 * SSE 事件通道。只给本机界面用，沿用 v1 的边界（仅监听 127.0.0.1、无鉴权）。
 * 断线重连带 Last-Event-ID，服务端补发最近 50 条里缺的部分。
 */
export async function eventRoutes(app: FastifyInstance) {
  app.get<{ Querystring: { since?: string } }>('/api/events', async (req, reply) => {
    const raw = req.headers['last-event-id'] || req.query.since;
    const since = Number(raw || 0) || currentSeq();

    reply.raw.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-cache, no-transform',
      connection: 'keep-alive',
      'x-accel-buffering': 'no',
    });
    reply.raw.write('retry: 2000\n\n');

    const send = (event: WorkbenchEvent) => {
      reply.raw.write(`id: ${event.seq}\nevent: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
    };

    for (const event of eventsSince(since)) send(event);

    const unsubscribe = subscribe(send);
    // 心跳让中间层别掐断连接
    const timer = setInterval(() => reply.raw.write(': ping\n\n'), 25_000);

    const cleanup = () => {
      clearInterval(timer);
      unsubscribe();
    };
    req.raw.on('close', cleanup);
    req.raw.on('error', cleanup);

    // 永不 resolve：连接由客户端关闭
    await new Promise<void>((resolve) => {
      req.raw.on('close', resolve);
    });
    return reply;
  });
}

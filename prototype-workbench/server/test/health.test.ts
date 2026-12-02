import { describe, it, expect } from 'vitest';
import { buildApp } from '../src/app.js';

describe('M0 脚手架', () => {
  it('GET /api/health 返回 ok', async () => {
    const app = await buildApp();
    const res = await app.inject({ method: 'GET', url: '/api/health' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ ok: true, service: 'prototype-workbench' });
    await app.close();
  });

  it('未注册静态目录时 SPA 路由返回 404（不误吞 API）', async () => {
    const app = await buildApp();
    const res = await app.inject({ method: 'GET', url: '/api/does-not-exist' });
    expect(res.statusCode).toBe(404);
    await app.close();
  });
});

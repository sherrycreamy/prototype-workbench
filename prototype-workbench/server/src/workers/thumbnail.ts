/// <reference lib="dom" />
import fs from 'node:fs';
import path from 'node:path';
import { atomicWrite } from '../lib/fs.js';

/** 用 Playwright 给 HTML 截图；失败时写占位 SVG，绝不阻塞主流程 */
export async function generateThumbnail(html: string, outputPath: string): Promise<boolean> {
  // 测试环境或通过环境变量关闭时跳过截图，避免并发浏览器实例竞争资源
  if (process.env.SD_SKIP_THUMBNAIL === '1' || process.env.NODE_ENV === 'test') return false;
  let browser;
  try {
    // playwright 体积大、加载慢，只在真要截图时才加载，别拖慢启动
    const { chromium } = await import('playwright');
    browser = await chromium.launch({ headless: true, args: ['--no-sandbox'] });
    const page = await browser.newPage({ viewport: { width: 1200, height: 800 }, deviceScaleFactor: 1 });
    await page.setContent(html, { waitUntil: 'domcontentloaded', timeout: 10000 });
    await page.screenshot({ path: `${outputPath}.png`, type: 'png', clip: { x: 0, y: 0, width: 1200, height: 800 } });
    return true;
  } catch {
    const placeholder = `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="800"><rect width="1200" height="800" fill="#eeeeee"/><text x="600" y="410" text-anchor="middle" font-family="sans-serif" font-size="24" fill="#6b6b6b">预览不可用</text></svg>`;
    try {
      atomicWrite(`${outputPath}.png`, placeholder);
    } catch {
      /* 目录不存在时忽略 */
    }
    return false;
  } finally {
    await browser?.close().catch(() => {});
  }
}

export function thumbnailPath(pageDir: string): string {
  return path.join(pageDir, 'thumbnail');
}

/** 文档「截取画面」时的取景框：预览 iframe 实际可视区 + 当前滚动位置 */
export interface CaptureViewport {
  width: number;
  height: number;
  scrollX: number;
  scrollY: number;
  /** 页面用了内部滚动容器（body overflow:hidden）时，该容器的 CSS 选择器 */
  scrollTarget: string | null;
  /** 整页长图；此时忽略滚动位置 */
  fullPage: boolean;
}

export interface CaptureResult {
  png: Buffer | null;
  viewport: CaptureViewport;
  /** 浏览器实际生效的滚动量（超出文档高度时会被夹住） */
  applied?: { scrollX: number; scrollY: number };
  error?: string;
}

export const CAPTURE_LIMITS = {
  minWidth: 320,
  maxWidth: 2560,
  minHeight: 200,
  maxHeight: 1600,
  maxScroll: 1_000_000,
  /** Chromium 单张位图高度上限约 16384px，超了直接给可读提示而不是崩溃 */
  maxFullPageHeight: 16_000,
} as const;

function numeric(value: unknown, min: number, max: number, fallback: number): number {
  if (value === null || value === undefined || value === '') return fallback;
  if (typeof value === 'object' || typeof value === 'boolean') return fallback;
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.round(n)));
}

/**
 * 请求体来自本机界面 / MCP，仍按不可信输入处理：尺寸与滚动量夹到合理区间，
 * 选择器只放行常规 CSS 字符，避免一张超大截图把内存吃满。
 */
export function normalizeCaptureOptions(input: unknown): CaptureViewport {
  const raw = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
  const v = (raw.viewport && typeof raw.viewport === 'object' ? raw.viewport : raw) as Record<string, unknown>;
  const target = v.scrollTarget;
  return {
    width: numeric(v.width, CAPTURE_LIMITS.minWidth, CAPTURE_LIMITS.maxWidth, 1200),
    height: numeric(v.height, CAPTURE_LIMITS.minHeight, CAPTURE_LIMITS.maxHeight, 800),
    scrollX: numeric(v.scrollX, 0, CAPTURE_LIMITS.maxScroll, 0),
    scrollY: numeric(v.scrollY, 0, CAPTURE_LIMITS.maxScroll, 0),
    scrollTarget:
      typeof target === 'string' && target.length <= 400 && /^[A-Za-z0-9_.\-[\]#:> ,="'()*+~]+$/.test(target)
        ? target
        : null,
    fullPage: raw.fullPage === true || raw.fullPage === 'true',
  };
}

/**
 * 给文档「截取画面」用：按预览当前视口尺寸渲染，再把页面滚到同一位置截当前视野。
 * 失败返回 null（由调用方给提示，不写占位图）。
 */
export async function capturePng(html: string, options?: unknown): Promise<CaptureResult> {
  const viewport = normalizeCaptureOptions(options);
  if (process.env.SD_SKIP_THUMBNAIL === '1' || process.env.NODE_ENV === 'test') return { png: null, viewport };
  let browser;
  try {
    const { chromium } = await import('playwright');
    browser = await chromium.launch({ headless: true, args: ['--no-sandbox'] });
    const page = await browser.newPage({
      viewport: { width: viewport.width, height: viewport.height },
      deviceScaleFactor: 1,
    });
    await page.setContent(html, { waitUntil: 'load', timeout: 15000 });

    if (viewport.fullPage) {
      const docHeight = await page.evaluate(() =>
        Math.max(document.documentElement.scrollHeight, document.body?.scrollHeight ?? 0),
      );
      if (docHeight > CAPTURE_LIMITS.maxFullPageHeight) {
        return {
          png: null,
          viewport,
          error: `整页高度 ${docHeight}px 超过浏览器上限 ${CAPTURE_LIMITS.maxFullPageHeight}px，请改用「截取画面」按滚轮位置分段截`,
        };
      }
      return { png: await page.screenshot({ type: 'png', fullPage: true }), viewport };
    }

    const applied = await page.evaluate(
      ({ scrollX, scrollY, scrollTarget }) => {
        let el: Element | null = null;
        if (scrollTarget) {
          try {
            el = document.querySelector(scrollTarget);
          } catch {
            el = null;
          }
        }
        if (el && (el.scrollHeight > el.clientHeight + 1 || el.scrollWidth > el.clientWidth + 1)) {
          el.scrollLeft = scrollX;
          el.scrollTop = scrollY;
          return { scrollX: el.scrollLeft, scrollY: el.scrollTop };
        }
        window.scrollTo(scrollX, scrollY);
        return { scrollX: window.scrollX, scrollY: window.scrollY };
      },
      viewport,
    );
    // 等两帧，确保滚动后的重绘完成再截，避免拿到上一屏
    await page.evaluate(
      () => new Promise<boolean>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true)))),
    );
    // 不带 clip：截的就是当前视口里出现的画面，而不是永远从 (0,0) 开始
    return { png: await page.screenshot({ type: 'png' }), viewport, applied };
  } catch (err) {
    return { png: null, viewport, error: `浏览器截图失败：${(err as Error).message}` };
  } finally {
    await browser?.close().catch(() => {});
  }
}

export function hasThumbnail(pageDir: string): boolean {
  return fs.existsSync(path.join(pageDir, 'thumbnail.png'));
}

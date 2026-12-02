import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import sharp from 'sharp';
import { CAPTURE_LIMITS, capturePng, normalizeCaptureOptions } from '../src/workers/thumbnail.js';

const BANDS = `<!doctype html><html><head><meta charset="utf-8"><style>
html,body{margin:0;padding:0}
.band{height:600px}
#a{background:#ff0000}#b{background:#00ff00}#c{background:#0000ff}
</style></head><body>
<div id="a" class="band"></div><div id="b" class="band"></div><div id="c" class="band"></div>
</body></html>`;

/** 内部滚动容器：window.scrollY 恒 0，只有 #scroller 真的在滚 */
const SCROLLER = `<!doctype html><html><head><meta charset="utf-8"><style>
html,body{margin:0;padding:0;height:300px;overflow:hidden}
#scroller{height:300px;width:100%;overflow:auto}
.band{height:600px}
#a{background:#ff0000}#b{background:#00ff00}#c{background:#0000ff}
</style></head><body>
<div id="scroller"><div id="a" class="band"></div><div id="b" class="band"></div><div id="c" class="band"></div></div>
</body></html>`;

async function pngInfo(png: Buffer) {
  return sharp(png).metadata();
}

async function pixelAt(png: Buffer, x: number, y: number) {
  const { data, info } = await sharp(png).raw().toBuffer({ resolveWithObject: true });
  const i = (y * info.width + x) * info.channels;
  return { r: data[i], g: data[i + 1], b: data[i + 2] };
}

function expectGreen(c: { r: number; g: number; b: number }) {
  expect(c.g).toBeGreaterThan(200);
  expect(c.r).toBeLessThan(50);
  expect(c.b).toBeLessThan(50);
}

function expectRed(c: { r: number; g: number; b: number }) {
  expect(c.r).toBeGreaterThan(200);
  expect(c.g).toBeLessThan(50);
  expect(c.b).toBeLessThan(50);
}

describe('M10 截图取景参数归一化', () => {
  it('不传参数时沿用旧默认（1200×800 顶部），不把非法值带进浏览器', () => {
    const defaults = normalizeCaptureOptions(undefined);
    expect(defaults).toEqual({
      width: 1200, height: 800, scrollX: 0, scrollY: 0, scrollTarget: null, fullPage: false,
    });
    expect(normalizeCaptureOptions({ viewport: null, fullPage: 'true' })).toMatchObject({
      width: 1200, height: 800, fullPage: true,
    });
    expect(normalizeCaptureOptions({ fullPage: 'yes' }).fullPage).toBe(false);
  });

  it('视口与滚动量来自界面，合法值保留、越界值夹到安全区间', () => {
    const v = normalizeCaptureOptions({
      viewport: {
        width: 640, height: 480, scrollX: '12', scrollY: 900,
        scrollTarget: 'body > div.card:nth-of-type(2)',
      },
      fullPage: false,
    });
    expect(v).toMatchObject({ width: 640, height: 480, scrollX: 12, scrollY: 900 });
    expect(v.scrollTarget).toBe('body > div.card:nth-of-type(2)');

    const clamped = normalizeCaptureOptions({
      viewport: { width: 99999, height: -5, scrollX: -20, scrollY: 'abc', scrollTarget: '<script>' },
      fullPage: true,
    });
    expect(clamped.width).toBe(CAPTURE_LIMITS.maxWidth);
    expect(clamped.height).toBe(CAPTURE_LIMITS.minHeight);
    expect(clamped.scrollX).toBe(0);
    expect(clamped.scrollY).toBe(0);
    expect(clamped.scrollTarget).toBeNull();
    expect(clamped.fullPage).toBe(true);
  });

  it('选择器只放行常规 CSS 字符，超长的直接忽略', () => {
    expect(normalizeCaptureOptions({ viewport: { scrollTarget: '[data-testid="screen"]' } }).scrollTarget)
      .toBe('[data-testid="screen"]');
    expect(normalizeCaptureOptions({ viewport: { scrollTarget: 'x'.repeat(401) } }).scrollTarget).toBeNull();
    expect(normalizeCaptureOptions({ viewport: { scrollTarget: 'body{}' } }).scrollTarget).toBeNull();
  });
});

describe('M10 真实浏览器按滚轮位置截图', () => {
  // 截图服务在 NODE_ENV=test 下默认跳过，这里要真跑浏览器，临时改环境变量
  beforeAll(() => {
    vi.stubEnv('NODE_ENV', 'development');
    vi.stubEnv('SD_SKIP_THUMBNAIL', '');
  });
  afterAll(() => vi.unstubAllEnvs());

  it('滚动到 y=700 时截到第二段绿色，而不是永远顶部的红色', async () => {
    const result = await capturePng(BANDS, { viewport: { width: 400, height: 300, scrollY: 700 } });
    expect(result.error).toBeUndefined();
    expect(result.png).not.toBeNull();
    expect(result.viewport).toMatchObject({ width: 400, height: 300, scrollY: 700 });
    expect(result.applied).toMatchObject({ scrollX: 0, scrollY: 700 });
    const meta = await pngInfo(result.png!);
    expect(meta.width).toBe(400);
    expect(meta.height).toBe(300);
    expectGreen(await pixelAt(result.png!, 200, 150));

    const top = await capturePng(BANDS, { viewport: { width: 400, height: 300, scrollY: 0 } });
    expectRed(await pixelAt(top.png!, 200, 150));
  }, 60_000);

  it('整页模式输出覆盖全长的长图，不再只有一屏', async () => {
    const result = await capturePng(BANDS, { viewport: { width: 400, height: 300 }, fullPage: true });
    expect(result.png).not.toBeNull();
    const meta = await pngInfo(result.png!);
    expect(meta.width).toBe(400);
    expect(meta.height).toBeGreaterThanOrEqual(1800);
    expectRed(await pixelAt(result.png!, 200, 100));
    expectGreen(await pixelAt(result.png!, 200, 900));
  }, 60_000);

  it('内部滚动容器按选择器复现滚动；选择器无效时安全退回 window 滚动', async () => {
    const withTarget = await capturePng(SCROLLER, {
      viewport: { width: 400, height: 300, scrollY: 700, scrollTarget: '#scroller' },
    });
    expectGreen(await pixelAt(withTarget.png!, 200, 150));
    expect(withTarget.applied).toMatchObject({ scrollY: 700 });

    const withoutTarget = await capturePng(SCROLLER, { viewport: { width: 400, height: 300, scrollY: 700 } });
    expectRed(await pixelAt(withoutTarget.png!, 200, 150));

    const badSelector = await capturePng(SCROLLER, {
      viewport: { width: 400, height: 300, scrollY: 700, scrollTarget: '<script>' },
    });
    expect(badSelector.viewport.scrollTarget).toBeNull();
    expectRed(await pixelAt(badSelector.png!, 200, 150));
  }, 60_000);

  it('整页超过浏览器位图上限时给可读提示，不返回损坏图片', async () => {
    const tooTall = `<!doctype html><html><body style="margin:0"><div style="height:${CAPTURE_LIMITS.maxFullPageHeight + 500}px;background:#fff"></div></body></html>`;
    const result = await capturePng(tooTall, { viewport: { width: 400, height: 300 }, fullPage: true });
    expect(result.png).toBeNull();
    expect(result.error).toContain('整页高度');
    expect(result.error).toContain('截取画面');
  }, 60_000);
});

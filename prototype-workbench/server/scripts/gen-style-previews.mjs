/**
 * 生成内置风格卡的预览图，产物落在 src/assets/builtin-preview/<key>.png。
 * 只在改动 token 后手动执行一次：node scripts/gen-style-previews.mjs
 * 运行时不再光栅化，冷启动无需等 sharp。
 */
import fs from 'node:fs';
import path from 'node:path';
import { Buffer } from 'node:buffer';
import sharp from 'sharp';
import { BUILTIN_STYLES } from '../dist/services/builtinStyles.js';
import { stylePreviewSvg } from '../dist/services/stylePreview.js';

const outDir = path.resolve('src/assets/builtin-preview');
fs.mkdirSync(outDir, { recursive: true });

for (const item of BUILTIN_STYLES) {
  const svg = Buffer.from(stylePreviewSvg(item.tokens));
  const png = await sharp(svg).png({ compressionLevel: 9, palette: true }).toBuffer();
  const file = path.join(outDir, `${item.key}.png`);
  fs.writeFileSync(file, png);
  process.stdout.write(`${item.key}.png  ${(png.length / 1024).toFixed(1)} KB\n`);
}

process.stdout.write(`共 ${BUILTIN_STYLES.length} 张，输出目录：${outDir}\n`);

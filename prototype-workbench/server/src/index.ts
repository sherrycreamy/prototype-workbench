import { buildApp } from './app.js';
import { config } from './config.js';

async function main() {
  const app = await buildApp({ serveFrontend: true, logger: true, dataDir: config.dataDir, host: config.host, port: config.port });
  try {
    await app.listen({ host: config.host, port: config.port });
    app.log.info(`原型工作台已启动：http://${config.host}:${config.port}`);
    app.log.info(`数据目录：${config.dataDir}`);
    if (!process.env.SD_NO_OPEN) {
      try {
        const { default: open } = await import('open');
        await open(`http://${config.host}:${config.port}`);
      } catch {
        app.log.info(`请手动打开 http://${config.host}:${config.port}`);
      }
    }
  } catch (err) {
    app.log.error(err);
    process.exit(1);
  }
}

void main();

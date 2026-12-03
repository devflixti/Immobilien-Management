import { buildApp } from './server.js';
import { config } from './config.js';

const app = await buildApp();
try {
  await app.listen({ port: config.PORT, host: config.HOST });
} catch (e) {
  app.log.error(e);
  process.exit(1);
}
for (const sig of ['SIGINT', 'SIGTERM'] as const) {
  process.on(sig, () => {
    void app.close().then(() => process.exit(0));
  });
}

import { buildServer } from "./app.js";

const port = Number(process.env.PORT ?? 6001);
const host = process.env.HOST ?? "127.0.0.1";

async function main(): Promise<void> {
  const app = await buildServer({ port, host });
  await app.listen({ port, host });
  app.log.info({ host, port }, "Toolflow server started");
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});

import { ensureDataDir, loadConfig } from "./config.js";
import { runBot } from "./engine.js";
import { log, setLogFile } from "./log.js";

async function main(): Promise<void> {
  const cfg = loadConfig({ requireRpc: true });
  ensureDataDir(cfg.paths);
  setLogFile(cfg.paths.log);
  log("Starting the week-long Pump.fun simulation.");
  log("Ctrl+C flattens simulated positions and writes the report. Nothing is sent to the network.");
  const bot = runBot(cfg);
  const shutdown = () => {
    void bot.stop("signal");
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
  await bot.stopped;
  process.exit(0);
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});

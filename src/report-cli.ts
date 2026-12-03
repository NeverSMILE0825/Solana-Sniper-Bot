import fs from "node:fs";
import { dataPaths, ensureDataDir, loadConfig } from "./config.js";
import { replayJournal } from "./journal/store.js";
import { buildReport, formatReport, writeReport } from "./journal/report.js";

const cfg = loadConfig({ requireRpc: false });
ensureDataDir(cfg.paths);
const paths = dataPaths();
if (!fs.existsSync(paths.journal)) {
  console.log("No journal yet. Start the simulation with npm run sim.");
  process.exit(0);
}
const replay = replayJournal(fs.readFileSync(paths.journal, "utf8"));
const report = buildReport({
  generatedAt: Date.now(),
  uptimeMs: replay.uptimeMs,
  sessionOpen: replay.sessionOpen,
  positions: [...replay.positions.values()],
  skipCounts: replay.skipCounts,
  stats: replay.stats,
  priorityFeeLamports: cfg.priorityFeeLamports,
});
writeReport(paths, report);
console.log(formatReport(report));
if (replay.badLines > 0) console.log(`Skipped ${replay.badLines} unreadable journal lines.`);

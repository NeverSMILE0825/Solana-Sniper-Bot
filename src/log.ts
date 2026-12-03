import fs from "node:fs";

let logFile = "";

export function setLogFile(file: string): void {
  logFile = file;
}

export function log(message: string): void {
  const line = `${new Date().toISOString()} ${message}`;
  console.log(line);
  if (logFile) fs.appendFile(logFile, `${line}\n`, () => undefined);
}

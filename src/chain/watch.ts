import { Connection } from "@solana/web3.js";
import { PUMP_PROGRAM_ID } from "../pump/constants.js";
import { log } from "../log.js";

export type LogHandler = (logs: string[], slot: number, signature: string) => void;

export class PumpWatcher {
  private connection: Connection | null = null;
  private subscription: number | null = null;
  private stopped = false;
  private timer: NodeJS.Timeout | null = null;
  private lastLogAt = Date.now();
  private reconnecting = false;

  constructor(
    private readonly rpcUrl: string,
    private readonly wsUrl: string | undefined,
    private readonly silenceMs: number,
    private readonly onLogs: LogHandler,
  ) {}

  start(): void {
    this.connect();
    this.timer = setInterval(() => {
      if (this.stopped) return;
      if (Date.now() - this.lastLogAt > this.silenceMs) {
        log("No Pump.fun logs for a while. Reconnecting the websocket.");
        this.reconnect();
      }
    }, 15_000);
  }

  private connect(): void {
    if (this.stopped) return;
    try {
      this.connection = new Connection(this.rpcUrl, {
        commitment: "confirmed",
        wsEndpoint: this.wsUrl,
      });
      this.subscription = this.connection.onLogs(
        PUMP_PROGRAM_ID,
        (logs, ctx) => {
          this.lastLogAt = Date.now();
          if (logs.err) return;
          try {
            this.onLogs(logs.logs, ctx.slot, logs.signature);
          } catch (error) {
            log(`Log handler error: ${error instanceof Error ? error.message : String(error)}`);
          }
        },
        "confirmed",
      );
      log("Subscribed to Pump.fun program logs.");
    } catch (error) {
      log(`Subscribe failed: ${error instanceof Error ? error.message : String(error)}`);
      setTimeout(() => this.connect(), 5_000);
    }
  }

  private reconnect(): void {
    if (this.stopped || this.reconnecting) return;
    this.reconnecting = true;
    const previous = this.connection;
    const subscription = this.subscription;
    this.subscription = null;
    this.lastLogAt = Date.now();
    this.connect();
    this.reconnecting = false;
    if (previous && subscription != null) {
      previous.removeOnLogsListener(subscription).catch(() => undefined);
    }
  }

  async stop(): Promise<void> {
    this.stopped = true;
    if (this.timer) clearInterval(this.timer);
    if (this.connection && this.subscription != null) {
      await this.connection.removeOnLogsListener(this.subscription).catch(() => undefined);
    }
  }
}

import { displayActionSchema, displaysStatusSchema, type DisplayAction, type DisplaysStatus } from "../../../shared/show-schema.js";
import type { ShowManagerConfig } from "../config.js";
import { runCommand, type CommandRunner } from "./run-command.js";

export class DisplayController {
  constructor(
    private readonly config: Pick<ShowManagerConfig, "raspSshTarget">,
    private readonly run: CommandRunner = runCommand,
  ) {}

  status() {
    return this.request("status");
  }

  control(action: DisplayAction) {
    return this.request(displayActionSchema.parse(action));
  }

  private async request(action: DisplayAction | "status"): Promise<DisplaysStatus> {
    try {
      // A versioned entrypoint cannot accidentally execute the legacy schedule
      // helper, which ignores arguments and mutates even when given "status".
      // The Pi owns serialization and its 45-second ADB budget after SSH loss.
      const result = await this.run("ssh", [
        "-o", "BatchMode=yes", "-o", "ConnectTimeout=5", "--", this.config.raspSshTarget,
        `/usr/bin/python3 -B /opt/photoframe-schedule/display-controls-v1.py ${action}`,
      ], { timeoutMs: 55_000 });
      const parsed = displaysStatusSchema.safeParse(JSON.parse(result.stdout));
      if (!parsed.success) throw new Error("Invalid display helper response.");
      return parsed.data;
    } catch (error) {
      const detail = error instanceof Error ? error.message : "Unknown SSH/helper failure.";
      const message = `Display ${action} failed; device outcomes unknown. No automatic retry. ${detail}`;
      const device = { desired: "unknown", observed: "unknown", error: message } as const;
      return displaysStatusSchema.parse({
        version: 1, desired: "unknown", frameSchedule: "unknown",
        daytime: null, checkedAt: new Date().toISOString(),
        pi: { ...device, brightness: null, actualBrightness: null, restoreBrightness: null },
        frame: device, error: message,
      });
    }
  }
}

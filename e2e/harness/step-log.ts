import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

export type StepResult = {
  step: number;
  name: string;
  status: "pass" | "fail" | "skip";
  detail?: string;
  durationMs: number;
};

export class AcceptanceStepLog {
  private readonly results: StepResult[] = [];
  private readonly logPath: string;
  private readonly expectedTotal: number;

  constructor(
    logPath: string,
    options?: {
      title?: string;
      expectedTotal?: number;
    },
  ) {
    this.logPath = logPath;
    this.expectedTotal = options?.expectedTotal ?? 15;
    mkdirSync(dirname(logPath), { recursive: true });
    writeFileSync(
      logPath,
      `# ${options?.title ?? "0xMem Wave 3 — 15-step MVP acceptance E2E"}\n\nStarted: ${new Date().toISOString()}\n\n`,
    );
  }

  async run(
    step: number,
    name: string,
    fn: () => Promise<void>,
  ): Promise<void> {
    const started = Date.now();
    this.write(`## Step ${step}: ${name}\n\n`);
    try {
      await fn();
      const durationMs = Date.now() - started;
      this.results.push({ step, name, status: "pass", durationMs });
      this.write(`**PASS** (${durationMs}ms)\n\n`);
    } catch (error) {
      const durationMs = Date.now() - started;
      const detail = error instanceof Error ? error.message : String(error);
      this.results.push({ step, name, status: "fail", detail, durationMs });
      this.write(`**FAIL** (${durationMs}ms)\n\n\`\`\`\n${detail}\n\`\`\`\n\n`);
      throw error;
    }
  }

  finish(): StepResult[] {
    const passed = this.results.filter((r) => r.status === "pass").length;
    const failed = this.results.filter((r) => r.status === "fail").length;
    this.write(
      `\n---\n\nSummary: ${passed} passed, ${failed} failed, ${this.results.length}/${this.expectedTotal} executed.\nFinished: ${new Date().toISOString()}\n`,
    );
    return this.results;
  }

  private write(chunk: string) {
    appendFileSync(this.logPath, chunk);
  }
}

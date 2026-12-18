export class Sandbox {
  constructor({ executor, limits = {} } = {}) {
    if (typeof executor !== "function") throw new Error("Sandbox executor is required");
    const timeoutMs = limits.timeoutMs ?? 30_000;
    const maxOutputBytes = limits.maxOutputBytes ?? 1_000_000;
    if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) throw new Error("Sandbox timeoutMs must be a positive finite number");
    if (!Number.isSafeInteger(maxOutputBytes) || maxOutputBytes <= 0) throw new Error("Sandbox maxOutputBytes must be a positive safe integer");
    this.executor = executor;
    this.limits = { timeoutMs, maxOutputBytes };
  }

  async run(command, options = {}) {
    if (typeof command !== "string" || !command.trim()) throw new Error("Command is required");
    const requestedTimeout = options.timeoutMs ?? this.limits.timeoutMs;
    if (!Number.isFinite(requestedTimeout) || requestedTimeout <= 0) throw new Error("Sandbox timeout must be a positive finite number");
    const timeoutMs = Math.min(requestedTimeout, this.limits.timeoutMs);
    const started = Date.now();
    let timer;
    try {
      const timeout = new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error("Sandbox timeout")), timeoutMs);
      });
      const result = await Promise.race([Promise.resolve().then(() => this.executor(command, options)), timeout]);
      let output;
      try {
        output = JSON.stringify(result ?? "");
      } catch {
        throw new Error("Sandbox output is not serializable");
      }
      if (typeof output !== "string") throw new Error("Sandbox output is not serializable");
      if (Buffer.byteLength(output) > this.limits.maxOutputBytes) throw new Error("Sandbox output limit exceeded");
      return { result, durationMs: Date.now() - started };
    } finally {
      if (timer) clearTimeout(timer);
    }
  }
}

export class ModelGateway {
  constructor({ providers = new Map(), defaultModel = "default" } = {}) {
    if (!(providers instanceof Map)) throw new Error("providers must be a Map");
    if (typeof defaultModel !== "string" || !defaultModel.trim()) throw new Error("defaultModel is required");
    this.providers = new Map(providers);
    this.defaultModel = defaultModel;
  }

  register(name, provider, { replace = false } = {}) {
    if (typeof name !== "string" || !name.trim() || typeof provider?.complete !== "function") {
      throw new Error("Valid provider is required");
    }
    if (this.providers.has(name) && !replace) throw new Error(`Model provider already registered: ${name}`);
    this.providers.set(name, provider);
  }

  async complete(request = {}) {
    if (!request || typeof request !== "object" || Array.isArray(request)) throw new Error("Model request must be an object");
    const model = request.model ?? this.defaultModel;
    const provider = this.providers.get(model);
    if (!provider) throw new Error(`No model provider registered: ${model}`);
    const started = Date.now();
    const result = await provider.complete(request);
    if (!result || typeof result !== "object" || Array.isArray(result)) {
      throw new Error(`Model provider returned an invalid response: ${model}`);
    }
    return { ...result, model, latencyMs: Date.now() - started };
  }
}

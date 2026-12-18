export class AgentRuntime {
  constructor({ toolRegistry, modelGateway, memory = null, retriever = null } = {}) {
    if (!toolRegistry) throw new Error("Tool registry is required");
    if (!modelGateway) throw new Error("Model gateway is required");
    this.toolRegistry = toolRegistry;
    this.modelGateway = modelGateway;
    this.memory = memory;
    this.retriever = retriever;
  }

  async run(agent, input, { maxSteps = 10, sessionId = null } = {}) {
    if (!agent?.id) throw new Error("Agent id is required");
    if (typeof input !== "string" || !input.trim()) throw new Error("Input is required");
    if (!Number.isSafeInteger(maxSteps) || maxSteps < 1 || maxSteps > 100) {
      throw new Error("maxSteps must be an integer between 1 and 100");
    }
    const permissions = Array.isArray(agent.permissions) ? agent.permissions : [];
    const trace = [];
    let current = { role: "user", content: input.trim() };
    const retrieval = this.retriever ? await this.retriever.retrieve({ query: input, agentId: agent.id }) : null;
    const memoryContext = this.retriever?.context?.({ retrieval }) ?? "";
    if (memoryContext) current.content = `${current.content}\n\nRelevant memory and knowledge:\n${memoryContext}`;

    for (let step = 0; step < maxSteps; step++) {
      const response = await this.modelGateway.complete({
        agent,
        messages: [current],
        tools: this.toolRegistry.schemas(permissions)
      });
      trace.push({ step, response });
      if (!response?.toolCall) {
        const output = response?.content ?? "";
        if (typeof output !== "string") throw new Error("Model response content must be a string");
        await this.memory?.remember?.({
          agentId: agent.id,
          sessionId,
          type: "interaction",
          content: `User: ${input.trim()}\nAssistant: ${output}`
        });
        return { agentId: agent.id, output, trace, status: "COMPLETED" };
      }
      const { name, arguments: args } = response.toolCall;
      if (typeof name !== "string" || !name.trim()) throw new Error("Model returned an invalid tool call");
      const result = await this.toolRegistry.execute(name, args, permissions);
      current = { role: "tool", name, content: JSON.stringify(result ?? "") };
    }
    return { agentId: agent.id, trace, status: "MAX_STEPS_REACHED" };
  }

  async runTeam(team, input, { maxSteps = 10, sessionId = null, sharedMemory = null } = {}) {
    if (!team?.members?.length) throw new Error("team members are required");
    if (typeof input !== "string" || !input.trim()) throw new Error("Input is required");
    const results = [];
    for (const member of team.members) {
      const agent = member.agent ?? member;
      const result = await this.run(agent, input, { maxSteps, sessionId });
      results.push(result);
      if (sharedMemory && result.output) {
        await sharedMemory.publish({ teamId: team.teamId, agentId: agent.id, content: result.output, type: "team-result" });
      }
    }
    return {
      teamId: team.teamId ?? null,
      results,
      status: results.every(result => result.status === "COMPLETED") ? "COMPLETED" : "PARTIAL"
    };
  }
}

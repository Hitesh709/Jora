function priorityRank(priority) {
  if (typeof priority === "number" && Number.isFinite(priority)) return priority;
  const match = /^P(\d+)$/i.exec(String(priority ?? ""));
  return match ? Number(match[1]) : Number.MAX_SAFE_INTEGER;
}

export class Orchestrator {
  constructor({ registry, agents = new Map() } = {}) {
    if (!registry) throw new Error("Task registry is required");
    this.registry = registry;
    this.agents = agents;
  }

  plan(objective) {
    if (typeof objective !== "string" || !objective.trim()) throw new Error("Objective is required");
    return {
      objective: objective.trim(),
      stages: ["requirements", "architecture", "implementation", "validation", "evaluation"],
      governance: "controlled"
    };
  }

  readyTasks(limit = 10) {
    if (!Number.isInteger(limit) || limit < 0) throw new Error("limit must be a non-negative integer");
    return this.registry.all()
      .filter(task => (task.status === "READY" || task.status === "BACKLOG") && this.registry.canStart(task.id))
      .sort((a,b) => priorityRank(a.priority) - priorityRank(b.priority) || a.id.localeCompare(b.id))
      .slice(0, limit);
  }
}

function validateSchema(schema, value, path = "arguments") {
  if (!schema || typeof schema !== "object") return;
  const type = schema.type;
  const actual = Array.isArray(value) ? "array" : value === null ? "null" : typeof value;
  if (type && type !== actual) throw new Error(`Invalid tool arguments: ${path} must be ${type}`);
  if (schema.enum && !schema.enum.some(item => Object.is(item, value))) {
    throw new Error(`Invalid tool arguments: ${path} is not an allowed value`);
  }
  if (type === "object" && value && !Array.isArray(value)) {
    for (const key of schema.required ?? []) {
      if (!Object.hasOwn(value, key)) throw new Error(`Invalid tool arguments: ${path}.${key} is required`);
    }
    for (const [key, propertySchema] of Object.entries(schema.properties ?? {})) {
      if (Object.hasOwn(value, key)) validateSchema(propertySchema, value[key], `${path}.${key}`);
    }
    if (schema.additionalProperties === false) {
      for (const key of Object.keys(value)) {
        if (!Object.hasOwn(schema.properties ?? {}, key)) throw new Error(`Invalid tool arguments: ${path}.${key} is not allowed`);
      }
    }
  }
  if (type === "string") {
    if (schema.minLength !== undefined && value.length < schema.minLength) throw new Error(`Invalid tool arguments: ${path} is too short`);
    if (schema.maxLength !== undefined && value.length > schema.maxLength) throw new Error(`Invalid tool arguments: ${path} is too long`);
  }
  if (type === "number" || type === "integer") {
    if (type === "integer" && !Number.isInteger(value)) throw new Error(`Invalid tool arguments: ${path} must be an integer`);
    if (schema.minimum !== undefined && value < schema.minimum) throw new Error(`Invalid tool arguments: ${path} is below minimum`);
    if (schema.maximum !== undefined && value > schema.maximum) throw new Error(`Invalid tool arguments: ${path} is above maximum`);
  }
  if (type === "array") {
    if (schema.minItems !== undefined && value.length < schema.minItems) throw new Error(`Invalid tool arguments: ${path} has too few items`);
    if (schema.maxItems !== undefined && value.length > schema.maxItems) throw new Error(`Invalid tool arguments: ${path} has too many items`);
    if (schema.items) value.forEach((item, index) => validateSchema(schema.items, item, `${path}[${index}]`));
  }
}

export class ToolRegistry {
  constructor() {
    this.tools = new Map();
  }

  register({ name, description = "", inputSchema = {}, handler, permissions = [] }) {
    if (!name || typeof handler !== "function") throw new Error("Tool name and handler are required");
    if (this.tools.has(name)) throw new Error(`Tool already registered: ${name}`);
    if (!Array.isArray(permissions) || permissions.some(p => typeof p !== "string" || !p.trim())) {
      throw new Error("Tool permissions must be an array of non-empty strings");
    }
    this.tools.set(name, { name, description, inputSchema, handler, permissions: [...new Set(permissions)] });
  }

  schemas(grantedPermissions = []) {
    return [...this.tools.values()]
      .filter(tool => tool.permissions.every(p => grantedPermissions.includes(p)))
      .map(({ name, description, inputSchema }) => ({ name, description, inputSchema }));
  }

  async execute(name, args = {}, grantedPermissions = []) {
    const tool = this.tools.get(name);
    if (!tool) throw new Error(`Unknown tool: ${name}`);
    if (!tool.permissions.every(p => grantedPermissions.includes(p))) {
      throw new Error(`Permission denied for tool: ${name}`);
    }
    validateSchema(tool.inputSchema, args);
    return tool.handler(args);
  }
}

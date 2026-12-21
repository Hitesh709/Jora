// Explicit Vercel route for autonomous task launch. Keep the catch-all API
// handler as the single source of backend initialization and route logic.
import handler from "../../../[...path].js";

export const maxDuration = 60;

export default async function executeAsync(req, res) {
  return handler(req, res);
}

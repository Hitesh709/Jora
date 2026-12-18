export default function handler(req, res) {
  res.setHeader("content-type", "application/json; charset=utf-8");
  res.setHeader("cache-control", "no-store");
  res.setHeader("access-control-allow-origin", "*");
  res.setHeader("access-control-allow-methods", "GET, OPTIONS");
  if (req.method === "OPTIONS") {
    res.statusCode = 204;
    return res.end();
  }
  if (req.method !== "GET") {
    res.statusCode = 405;
    res.setHeader("allow", "GET, OPTIONS");
    return res.end(JSON.stringify({ error: "method_not_allowed" }));
  }
  res.statusCode = 200;
  return res.end(JSON.stringify({
    status: "ok",
    service: "jora",
    platform: "vercel",
    timestamp: new Date().toISOString()
  }));
}

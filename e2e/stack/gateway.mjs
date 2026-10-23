// Language: JavaScript (Node)
// Minimal API gateway for the local test stack (stands in for Supabase's Kong):
//   /auth/v1/*    -> Supabase Auth (GoTrue)
//   /rest/v1/*    -> PostgREST
//   /storage/v1/* -> Supabase Storage API
import http from "node:http";

const routes = [
  ["/auth/v1", Number(process.env.AUTH_PORT ?? 9999)],
  ["/rest/v1", Number(process.env.REST_PORT ?? 3001)],
  ["/storage/v1", Number(process.env.STORAGE_PORT ?? 5000)],
  ["/verify", Number(process.env.AUTH_PORT ?? 9999)],
];

http.createServer((req, res) => {
  const route = routes.find(([p]) => req.url === p || req.url.startsWith(`${p}/`) || req.url.startsWith(`${p}?`));
  if (req.method === "OPTIONS") {
    res.writeHead(204, {
      "access-control-allow-origin": req.headers.origin ?? "*",
      "access-control-allow-headers": req.headers["access-control-request-headers"] ?? "*",
      "access-control-allow-methods": "GET,POST,PUT,PATCH,DELETE,OPTIONS",
      "access-control-allow-credentials": "true",
    });
    return res.end();
  }
  if (!route) { res.writeHead(404); return res.end("no route"); }
  const [prefix, port] = route;
  // GoTrue builds email links as <host>/verify (without /auth/v1) in this local setup.
  const path = prefix === "/verify" ? req.url : req.url.slice(prefix.length) || "/";
  const headers = { ...req.headers, host: `127.0.0.1:${port}` };
  // Kong forwards the apikey as a bearer token when no user token is present
  if (!headers.authorization && headers.apikey) headers.authorization = `Bearer ${headers.apikey}`;
  const upstream = http.request({ host: "127.0.0.1", port, method: req.method, path, headers }, (up) => {
    res.writeHead(up.statusCode ?? 502, { ...up.headers, "access-control-allow-origin": req.headers.origin ?? "*", "access-control-allow-credentials": "true", "access-control-expose-headers": "*" });
    up.pipe(res);
  });
  upstream.on("error", (e) => { res.writeHead(502); res.end(String(e)); });
  req.pipe(upstream);
}).listen(Number(process.env.GATEWAY_PORT ?? 54321), "127.0.0.1", () => console.log("gateway listening"));

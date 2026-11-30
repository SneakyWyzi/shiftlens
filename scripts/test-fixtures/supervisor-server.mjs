import { createServer } from "node:http";

const [port, mode] = process.argv.slice(2);
const server = createServer((request, response) => {
  response.setHeader("Content-Security-Policy", "default-src 'self'");
  if (mode === "ollama" || mode === "no-model") {
    response.setHeader("Content-Type", "application/json");
    response.end(JSON.stringify({ models: mode === "ollama" ? [{ name: "qwen3.5:9b" }] : [] }));
  } else if (mode === "tunnel") {
    response.writeHead(401, { "Strict-Transport-Security": "max-age=31536000" });
    response.end('{"ok":false,"error":"unauthorized"}');
  } else if (mode === "unrelated") {
    response.writeHead(503).end("Unmanaged process");
  } else {
    response.writeHead(403).end('{"ok":false,"error":"forbidden"}');
  }
});
server.listen(Number(port), "127.0.0.1");

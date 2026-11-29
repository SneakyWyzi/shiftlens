import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";

const runtime = ".runtime";
const policyPath = `${runtime}/remote-jury-ngrok-policy.json`;
const agentPath = `${runtime}/remote-jury-ngrok-agent.json`;
const agent = { version: 3, agent: { web_addr: "false" } };
const ingressHeader = "x-shiftlens-ingress";

function policyFor(host, proof) {
  return {
    on_http_request: [
      {
        expressions: [`req.url.scheme != 'https' || req.url.host != '${host}'`],
        actions: [{ type: "custom-response", config: { status_code: 403, body: "Forbidden" } }],
      },
      {
        actions: [
          { type: "remove-headers", config: { headers: [ingressHeader, "forwarded", "x-forwarded-host", "x-forwarded-proto", "x-forwarded-port"] } },
          { type: "add-headers", config: { headers: {
            host, "x-forwarded-host": host, "x-forwarded-proto": "https", "x-forwarded-port": "443", [ingressHeader]: proof,
          } } },
        ],
      },
    ],
    on_http_response: [{ actions: [{ type: "remove-headers", config: { headers: [ingressHeader] } }] }],
  };
}

function saveOrVerify(path, expected) {
  if (existsSync(path)) {
    if (JSON.stringify(JSON.parse(readFileSync(path, "utf8"))) !== JSON.stringify(expected)) {
      throw new Error("Найдена несовместимая конфигурация ngrok. Проверьте каталог и домен запуска.");
    }
    return;
  }
  writeFileSync(path, `${JSON.stringify(expected, null, 2)}\n`, { flag: "wx", mode: 0o600 });
}

try {
  if (existsSync(".git") || !existsSync("package.json") || !existsSync("scripts/users.mjs")) {
    throw new Error("Выполните команду из отдельной копии ShiftLens, подготовленной по docs/remote-jury.md.");
  }
  const origin = process.argv[2] ?? "";
  if (!/^https:\/\/[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.(?:ngrok-free\.(?:app|dev)|ngrok\.app)$/.test(origin)) {
    throw new Error("Передайте точный назначенный HTTPS-адрес ngrok без завершающего слеша.");
  }
  const host = new URL(origin).hostname;
  mkdirSync(runtime, { recursive: true, mode: 0o700 });
  const proof = existsSync(policyPath)
    ? JSON.parse(readFileSync(policyPath, "utf8"))?.on_http_request?.[1]?.actions?.[1]?.config?.headers?.[ingressHeader]
    : randomBytes(32).toString("hex");
  if (typeof proof !== "string" || !/^[0-9a-f]{64}$/.test(proof)) throw new Error("Проверка закрытой конфигурации ngrok не пройдена.");
  saveOrVerify(policyPath, policyFor(host, proof));
  saveOrVerify(agentPath, agent);
  console.log(`Конфигурация ngrok подготовлена для ${origin}. Туннель ещё не запущен.`);
} catch (error) {
  // Never print parsed configuration, the ingress proof, or unexpected parser diagnostics.
  console.error(error?.constructor === Error ? error.message : "Не удалось подготовить конфигурацию ngrok. Проверьте доступ к каталогу .runtime и его файлам.");
  process.exitCode = 1;
}

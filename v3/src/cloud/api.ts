import { readFileSync } from "node:fs";
import { createServer, type ServerResponse } from "node:http";
import path from "node:path";
import { API } from "../config/topology";
import { log, logError } from "../shared/wire";
import { cloudStoreFile, CloudReader, openCloudDatabase, type Filters } from "./cloud-store";

const TAG = "API";
const MINUTE = 60_000;
const WINDOWS = new Map([
  ["15m", { duration: 15 * MINUTE, step: 15_000 }],
  ["1h", { duration: 60 * MINUTE, step: MINUTE }],
  ["24h", { duration: 24 * 60 * MINUTE, step: 15 * MINUTE }],
]);

// o painel sai do mesmo servidor, entao nao precisa de cors
function asset(file: string, type: string) {
  return { type, bytes: readFileSync(path.resolve(__dirname, "../../web", file)) };
}

const ASSETS = new Map([
  ["/", asset("index.html", "text/html")],
  ["/app.js", asset("app.js", "text/javascript")],
  ["/styles.css", asset("styles.css", "text/css")],
]);

const reader = new CloudReader(openCloudDatabase(cloudStoreFile()));

function json(response: ServerResponse, status: number, body: unknown): void {
  response.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
  response.end(JSON.stringify(body));
}

function readQuery(query: URLSearchParams): { filters: Filters; step: number; limit: number } | null {
  const window = WINDOWS.get(query.get("window") ?? "15m");
  const gateway = query.get("gateway");
  const node = query.get("node");
  const limit = Number(query.get("limit") ?? "50");
  const validName = (name: string | null): boolean => name === null || /^[A-Za-z0-9_-]{1,40}$/.test(name);

  if (!window || !validName(gateway) || !validName(node) || !Number.isInteger(limit) || limit < 1 || limit > 200) {
    return null;
  }
  const to = Date.now();
  return { filters: { gateway, node, from: to - window.duration, to }, step: window.step, limit };
}

// so leitura: tudo aqui e GET
const server = createServer((request, response) => {
  if (request.method !== "GET") {
    response.setHeader("Allow", "GET");
    return json(response, 405, { error: "Método não permitido." });
  }

  try {
    const url = new URL(request.url ?? "/", "http://localhost");
    const file = ASSETS.get(url.pathname);
    if (file) {
      response.writeHead(200, { "Content-Type": `${file.type}; charset=utf-8`, "Cache-Control": "no-cache" });
      return response.end(file.bytes);
    }
    if (url.pathname === "/api/health") {
      return json(response, 200, { status: "ok", latestIngestion: reader.latestIngestion() });
    }

    const query = readQuery(url.searchParams);
    if (!query) return json(response, 400, { error: "Janela, filtro ou limite inválido." });
    const { filters, step, limit } = query;

    if (url.pathname === "/api/dashboard") return json(response, 200, reader.dashboard(filters, step));
    if (url.pathname === "/api/averages") return json(response, 200, { averages: reader.averages(filters, limit) });
    if (url.pathname === "/api/alerts") return json(response, 200, { alerts: reader.alerts(filters, limit) });
    return json(response, 404, { error: "Rota não encontrada." });
  } catch (err) {
    logError(TAG, (err as Error).message);
    return json(response, 500, { error: "Falha ao consultar os dados da Cloud." });
  }
});

server.on("error", (err) => {
  logError(TAG, `servidor HTTP: ${err.message}`);
  process.exit(1);
});

server.listen(API.port, () => log(TAG, `painel em http://127.0.0.1:${API.port}`));

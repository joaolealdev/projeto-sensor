import { GATEWAYS, NODE_READ_MS, NODE_TIMEOUT_MS, NODES } from "../config/topology";
import { isReading, METRICS, UNITS, type MetricValues, type ReadMessage, type ReadingMessage } from "../shared/messages";
import { RequestLink } from "../shared/request-link";
import { log, logError } from "../shared/wire";
import { requestMeans } from "./calc-client";
import { startFogServer } from "./fog-server";
import { EdgeStore, storeFileFor } from "./store";

const gatewayId = process.argv[2] || process.env.GATEWAY_ID || "G1";
const spec = GATEWAYS[gatewayId];

if (!spec) {
  console.error(
    `[gateway] "${gatewayId}" nao existe em src/config/topology.ts. Opcoes: ${Object.keys(GATEWAYS).join(", ")}`,
  );
  process.exit(1);
}

const missingNodes = spec.nodeIds.filter((id) => !NODES[id]);
if (missingNodes.length > 0) {
  console.error(`[gateway] ${gatewayId} aponta para nos inexistentes: ${missingNodes.join(", ")}`);
  process.exit(1);
}

const store = new EdgeStore(storeFileFor(gatewayId));

// leituras esperando o lote fechar, uma lista por no
const pending = new Map<string, ReadingMessage[]>();

function collect(reading: ReadingMessage): void {
  const batch = pending.get(reading.node) ?? [];
  batch.push(reading);

  if (batch.length < spec.readingsPerBatch) {
    pending.set(reading.node, batch);
    return;
  }

  pending.set(reading.node, []);
  void summarize(reading.node, batch);
}

async function summarize(nodeId: string, batch: ReadingMessage[]): Promise<void> {
  const first = batch[0];
  const last = batch[batch.length - 1];
  if (!first || !last) return;

  try {
    const series = Object.fromEntries(METRICS.map((metric) => [metric, batch.map((r) => r[metric])]));
    const means = (await requestMeans(series)) as MetricValues;

    store.saveBatch({
      gateway: gatewayId,
      node: nodeId,
      periodStart: first.at,
      periodEnd: last.at,
      samples: batch.length,
      means,
    });
    log(gatewayId, `${nodeId}: ${batch.length} leituras -> ${METRICS.map((m) => `${means[m]} ${UNITS[m]}`).join(" | ")}`);
  } catch (err) {
    logError(gatewayId, `lote de ${nodeId} descartado: ${(err as Error).message}`);
  }
}

log(
  gatewayId,
  `iniciado: nos ${spec.nodeIds.join(", ")}, lote de ${spec.readingsPerBatch} leituras, banco em ${store.file}`,
);
startFogServer(spec, store);

for (const id of spec.nodeIds) {
  const node = NODES[id]!;
  new RequestLink({
    tag: gatewayId,
    peer: `no ${id}`,
    host: node.host,
    port: node.port,
    everyMs: NODE_READ_MS,
    timeoutMs: NODE_TIMEOUT_MS,
    request: (): ReadMessage => ({ type: "READ" }),
    onReply: (message) => {
      if (!isReading(message) || message.node !== id) {
        logError(gatewayId, `no ${id}: resposta fora do contrato READING`);
        return;
      }
      collect(message);
    },
  }).start();
}

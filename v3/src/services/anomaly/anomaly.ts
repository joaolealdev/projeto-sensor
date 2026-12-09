import * as grpc from "@grpc/grpc-js";
import { ANOMALY_SERVICE } from "../../config/topology";
import { METRICS, UNITS, type AlertEvent } from "../../shared/messages";
import { AnomalyDetector, type AnalyzeReply, type AnalyzeRequest, type Measurement } from "../../shared/rpc";
import { log, logError } from "../../shared/wire";
import { sendIrrigation } from "./actuator-client";
import { isTriggered, RULES } from "./rules";

const TAG = "Anomalias";

// regras disparadas agora, no formato "N1/low_humidity"
const triggered = new Set<string>();

const wantsIrrigation = (node: string): boolean =>
  RULES.some((rule) => rule.irrigates && triggered.has(`${node}/${rule.name}`));

function applyRules(measurement: Measurement): AlertEvent[] {
  const alerts: AlertEvent[] = [];
  const { gateway, node, at } = measurement;

  for (const rule of RULES) {
    const key = `${node}/${rule.name}`;
    const value = measurement[rule.metric];
    const before = triggered.has(key);
    const now = isTriggered(rule, value, before);
    if (now === before) continue;

    if (now) triggered.add(key);
    else triggered.delete(key);

    const limit = now ? rule.trigger : rule.release;
    log(TAG, `${node}: ${rule.name} ${now ? "disparou" : "voltou ao normal"} (${value} ${UNITS[rule.metric]})`);
    alerts.push({
      gateway,
      node,
      rule: rule.name,
      status: now ? "raised" : "cleared",
      value,
      limit,
      action: rule.irrigates ? (now ? "irrigation_on" : "irrigation_off") : "",
      delivered: false,
      at,
    });
  }
  return alerts;
}

// o comando vai a cada analise, e nao so quando a regra muda: se o atuador reiniciar,
// ele volta sozinho para o estado certo
async function commandActuator(nodes: string[]): Promise<Set<string>> {
  const delivered = new Set<string>();
  const failures: string[] = [];

  await Promise.all(
    nodes.map(async (node) => {
      try {
        await sendIrrigation(node, wantsIrrigation(node));
        delivered.add(node);
      } catch (err) {
        failures.push((err as Error).message);
      }
    }),
  );

  if (failures.length > 0) logError(TAG, `atuador nao confirmou ${failures.length} comando(s): ${failures[0]}`);
  return delivered;
}

async function analyze(measurements: Measurement[]): Promise<AlertEvent[]> {
  const alerts = measurements.flatMap(applyRules);
  const delivered = await commandActuator([...new Set(measurements.map((m) => m.node))]);
  return alerts.map((alert) => ({ ...alert, delivered: alert.action !== "" && delivered.has(alert.node) }));
}

function handle(
  call: grpc.ServerUnaryCall<AnalyzeRequest, AnalyzeReply>,
  callback: grpc.sendUnaryData<AnalyzeReply>,
): void {
  const { measurements } = call.request;
  const valid = measurements.every((m) => m.node && METRICS.every((metric) => Number.isFinite(m[metric])));
  if (measurements.length === 0 || !valid) {
    callback({ code: grpc.status.INVALID_ARGUMENT, details: "medicoes ausentes ou incompletas" });
    return;
  }

  analyze(measurements).then(
    (alerts) => callback(null, { alerts }),
    (err: Error) => callback({ code: grpc.status.INTERNAL, details: err.message }),
  );
}

const server = new grpc.Server();
server.addService(AnomalyDetector.service, { Analyze: handle });

server.bindAsync(`0.0.0.0:${ANOMALY_SERVICE.port}`, grpc.ServerCredentials.createInsecure(), (error, port) => {
  if (error) {
    logError(TAG, `servidor gRPC: ${error.message}`);
    process.exit(1);
  }
  log(TAG, `analise de anomalias (gRPC) escutando na porta ${port}`);
});

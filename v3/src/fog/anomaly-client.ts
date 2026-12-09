import { ANOMALY_SERVICE, ANOMALY_TIMEOUT_MS } from "../config/topology";
import { isAlertEvent, type AlertEvent, type AverageEvent } from "../shared/messages";
import { AnomalyDetector, createClient, describeError, type Measurement } from "../shared/rpc";

const client = createClient(AnomalyDetector, ANOMALY_SERVICE);

export function requestAnalysis(averages: AverageEvent[]): Promise<AlertEvent[]> {
  const measurements: Measurement[] = averages.map((average) => ({
    gateway: average.gateway,
    node: average.node,
    at: average.periodEnd,
    temperature: average.temperature,
    humidity: average.humidity,
    solarRadiation: average.solarRadiation,
  }));

  return new Promise((resolve, reject) => {
    client.Analyze({ measurements }, { deadline: Date.now() + ANOMALY_TIMEOUT_MS }, (error, reply) => {
      if (error) {
        reject(new Error(describeError(error, "servico de anomalias")));
        return;
      }
      if (!reply || !reply.alerts.every(isAlertEvent)) {
        reject(new Error("resposta fora do contrato do servico de anomalias"));
        return;
      }
      resolve(reply.alerts);
    });
  });
}

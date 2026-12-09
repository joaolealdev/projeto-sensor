import { FOG_POLL_MS, FOG_TIMEOUT_MS, GATEWAYS, type GatewaySpec } from "../config/topology";
import { isAverages, type AskMessage, type AverageEvent } from "../shared/messages";
import { RequestLink } from "../shared/request-link";
import { log, logError } from "../shared/wire";
import { requestAnalysis } from "./anomaly-client";
import { FogStore, fogStoreFile } from "./fog-store";
import { publishOutbox } from "./publisher";

const TAG = "Fog";
const store = new FogStore(fogStoreFile());

// uma analise de cada vez, na ordem em que as medias chegaram
let analysis = Promise.resolve();

function analyzeLater(averages: AverageEvent[]): void {
  analysis = analysis.then(async () => {
    try {
      const alerts = await requestAnalysis(averages);
      if (alerts.length === 0) return;
      store.saveAlerts(alerts);
      for (const alert of alerts) {
        log(TAG, `alerta ${alert.node}: ${alert.rule} ${alert.status === "raised" ? "disparou" : "voltou ao normal"}`);
      }
    } catch (err) {
      // as medias ja estao salvas; a analise volta a valer nas proximas
      logError(TAG, `sem analise de ${averages.length} medias: ${(err as Error).message}`);
    }
  });
}

// a fog pergunta e o gateway responde, como na seta continua do desenho
function watchGateway(gateway: GatewaySpec): void {
  const { id } = gateway;
  let since = store.lastSourceId(id);

  new RequestLink({
    tag: TAG,
    peer: `gateway ${id}`,
    host: gateway.host,
    port: gateway.fogPort,
    everyMs: FOG_POLL_MS,
    timeoutMs: FOG_TIMEOUT_MS,
    request: (): AskMessage => ({ type: "ASK", since }),
    onReply: (message) => {
      if (!isAverages(message) || message.gateway !== id) {
        logError(TAG, `gateway ${id}: resposta fora do contrato AVERAGES`);
        return false;
      }
      if (message.latest < since) {
        log(TAG, `banco do gateway ${id} foi refeito, pedindo tudo de novo`);
        since = 0;
        return true;
      }

      let added: AverageEvent[];
      try {
        added = store.saveAverages(id, message.rows);
      } catch (err) {
        logError(TAG, `nao consegui gravar as medias do ${id}: ${(err as Error).message}`);
        return false;
      }

      const last = message.rows[message.rows.length - 1];
      if (last) since = last.id;
      if (added.length > 0) {
        log(TAG, `${id}: ${added.length} medias novas (${[...new Set(added.map((a) => a.node))].join(", ")})`);
        analyzeLater(added);
      }
      return since < message.latest;
    },
  }).start();
}

log(
  TAG,
  `iniciada: gateways ${Object.keys(GATEWAYS).join(", ")}, pergunta a cada ${FOG_POLL_MS / 1000} s, banco em ${store.file}`,
);
Object.values(GATEWAYS).forEach(watchGateway);
void publishOutbox(TAG, store);

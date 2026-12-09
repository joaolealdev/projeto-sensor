import { KAFKA } from "../config/topology";
import { runWithKafka } from "../shared/kafka";
import { isAlertEvent, isAverageEvent, type AlertEvent, type AverageEvent } from "../shared/messages";
import { log, logError } from "../shared/wire";
import { cloudStoreFile, CloudWriter, openCloudDatabase } from "./cloud-store";

const TAG = "Ingestao";

// no ctrl+c o consumidor sai do grupo antes de o processo acabar
const shutdown = new AbortController();
process.once("SIGINT", () => shutdown.abort());
process.once("SIGTERM", () => shutdown.abort());

const db = openCloudDatabase(cloudStoreFile());
const writer = new CloudWriter(db);

function parse(value: Buffer | null): unknown {
  try {
    return JSON.parse(value?.toString("utf8") ?? "");
  } catch {
    return null;
  }
}

async function main(): Promise<void> {
  log(TAG, `banco da cloud em ${cloudStoreFile()}`);

  await runWithKafka(TAG, "farm-ingest", shutdown.signal, async (client) => {
    // com o prazo padrao de 30 s a volta depois de uma queda demora demais na demonstracao
    const consumer = client.consumer({
      groupId: KAFKA.group,
      autoOffsetReset: "earliest",
      sessionTimeoutMs: 10_000,
      rebalanceTimeoutMs: 15_000,
    });
    consumer.on("error", (err) => {
      if (shutdown.signal.aborted) return;
      logError(TAG, err.message);
      consumer.stop();
    });

    // o offset so e confirmado quando esta funcao termina sem erro
    await consumer.runBatch(
      Object.values(KAFKA.topics),
      async (messages) => {
        const averages: AverageEvent[] = [];
        const alerts: AlertEvent[] = [];

        for (const message of messages) {
          const event = parse(message.value);
          if (message.topic === KAFKA.topics.averages && isAverageEvent(event)) averages.push(event);
          else if (message.topic === KAFKA.topics.alerts && isAlertEvent(event)) alerts.push(event);
          else logError(TAG, `evento fora do contrato ignorado (${message.topic} ${message.partition}/${message.offset})`);
        }

        const added = writer.save(averages, alerts);
        if (added.averages || added.alerts) log(TAG, `gravados: ${added.averages} medias e ${added.alerts} alertas`);
      },
      { signal: shutdown.signal },
    );
  });

  db.close();
}

void main();

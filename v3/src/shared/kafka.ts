import { setTimeout as delay } from "node:timers/promises";
import { KafkaClient } from "@kafkats/client";
import { KAFKA, KAFKA_RETRY_MS } from "../config/topology";
import { log, logError } from "./wire";

// conecta, garante os topicos e roda o trabalho. se o broker cair, comeca tudo de novo
export async function runWithKafka(
  tag: string,
  clientId: string,
  signal: AbortSignal,
  work: (client: KafkaClient) => Promise<void>,
): Promise<void> {
  // com o broker fora avisamos so uma vez, senao o log vira uma linha a cada tentativa
  let warned = false;

  while (!signal.aborted) {
    const client = new KafkaClient({ clientId, brokers: [KAFKA.broker] });
    try {
      await client.connect();
      await client.createTopics(
        Object.values(KAFKA.topics).map((name) => ({ name, numPartitions: KAFKA.partitions, replicationFactor: 1 })),
      );
      log(tag, `conectado ao kafka (${KAFKA.broker})`);
      warned = false;
      await work(client);
    } catch (error) {
      if (!signal.aborted && !warned) {
        logError(tag, `kafka: ${(error as Error).message} (tentando de novo a cada ${KAFKA_RETRY_MS / 1000} s)`);
        warned = true;
      }
    } finally {
      await client.disconnect().catch(() => {});
    }
    if (!signal.aborted) await delay(KAFKA_RETRY_MS, undefined, { signal }).catch(() => {});
  }
}

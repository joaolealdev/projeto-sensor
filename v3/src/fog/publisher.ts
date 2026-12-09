import { setTimeout as delay } from "node:timers/promises";
import { PUBLISH_IDLE_MS } from "../config/topology";
import { runWithKafka } from "../shared/kafka";
import { log } from "../shared/wire";
import type { FogStore } from "./fog-store";

const BATCH = 100;

// publica o que esta na outbox e so apaga depois da confirmacao do broker. com o kafka fora
// a fila cresce no banco e sai inteira quando ele volta
export function publishOutbox(tag: string, store: FogStore): Promise<void> {
  const forever = new AbortController().signal;

  return runWithKafka(tag, "farm-fog", forever, async (client) => {
    const producer = client.producer({ partitioner: "murmur2", acks: "all", requestTimeoutMs: 5000 });
    try {
      for (;;) {
        const events = store.pendingEvents(BATCH);
        const last = events[events.length - 1];
        if (!last) {
          await delay(PUBLISH_IDLE_MS);
          continue;
        }

        for (const topic of new Set(events.map((event) => event.topic))) {
          const messages = events
            .filter((event) => event.topic === topic)
            .map((event) => ({ key: event.key, value: Buffer.from(event.payload) }));
          await producer.send(topic, messages);
        }
        store.removeEventsUpTo(last.id);
        log(tag, `${events.length} eventos publicados no kafka`);
      }
    } finally {
      await producer.disconnect().catch(() => {});
    }
  });
}

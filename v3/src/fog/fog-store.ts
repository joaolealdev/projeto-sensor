import { mkdirSync } from "node:fs";
import path from "node:path";
import { DatabaseSync, type StatementSync } from "node:sqlite";
import { KAFKA } from "../config/topology";
import type { AlertEvent, AverageEvent, AverageRow } from "../shared/messages";
import { nowIso } from "../shared/wire";

export function fogStoreFile(): string {
  return path.resolve(__dirname, "../../data", "fog.sqlite");
}

export interface PendingEvent {
  id: number;
  topic: string;
  key: string;
  payload: string;
}

// as medias de todos os gateways e os alertas num lugar so. tudo que precisa ir para a cloud
// entra tambem na outbox, na mesma transacao, e so sai de la depois que o kafka confirma
export class FogStore {
  private readonly conn: DatabaseSync;
  private readonly insertAverage: StatementSync;
  private readonly insertAlert: StatementSync;
  private readonly insertOutbox: StatementSync;
  private readonly selectOutbox: StatementSync;
  private readonly deleteOutbox: StatementSync;
  private readonly lastId: StatementSync;

  constructor(readonly file: string) {
    mkdirSync(path.dirname(file), { recursive: true });
    this.conn = new DatabaseSync(file);
    this.conn.exec("PRAGMA busy_timeout = 2000");
    this.conn.exec(`
      CREATE TABLE IF NOT EXISTS gateway_averages (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        gateway TEXT NOT NULL,
        node TEXT NOT NULL,
        source_id INTEGER NOT NULL,
        period_start TEXT NOT NULL,
        period_end TEXT NOT NULL,
        samples INTEGER NOT NULL,
        temperature REAL NOT NULL,
        humidity REAL NOT NULL,
        solar_radiation REAL NOT NULL,
        received_at TEXT NOT NULL,
        UNIQUE (gateway, node, period_start)
      );
      CREATE TABLE IF NOT EXISTS alerts (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        gateway TEXT NOT NULL,
        node TEXT NOT NULL,
        rule TEXT NOT NULL,
        status TEXT NOT NULL,
        value REAL NOT NULL,
        limit_value REAL NOT NULL,
        action TEXT NOT NULL,
        delivered INTEGER NOT NULL,
        at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS outbox (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        topic TEXT NOT NULL,
        key TEXT NOT NULL,
        payload TEXT NOT NULL
      )
    `);
    this.insertAverage = this.conn.prepare(`
      INSERT OR IGNORE INTO gateway_averages
        (gateway, node, source_id, period_start, period_end, samples, temperature, humidity, solar_radiation, received_at)
      VALUES
        ($gateway, $node, $source_id, $period_start, $period_end, $samples, $temperature, $humidity, $solar_radiation, $received_at)
    `);
    this.insertAlert = this.conn.prepare(`
      INSERT INTO alerts (gateway, node, rule, status, value, limit_value, action, delivered, at)
      VALUES ($gateway, $node, $rule, $status, $value, $limit_value, $action, $delivered, $at)
    `);
    this.insertOutbox = this.conn.prepare("INSERT INTO outbox (topic, key, payload) VALUES (?, ?, ?)");
    this.selectOutbox = this.conn.prepare("SELECT id, topic, key, payload FROM outbox ORDER BY id LIMIT ?");
    this.deleteOutbox = this.conn.prepare("DELETE FROM outbox WHERE id <= ?");
    this.lastId = this.conn.prepare(
      "SELECT COALESCE(MAX(source_id), 0) AS id FROM gateway_averages WHERE gateway = ?",
    );
  }

  lastSourceId(gateway: string): number {
    return Number(this.lastId.get(gateway)?.id ?? 0);
  }

  // devolve so as medias que ainda nao estavam no banco
  saveAverages(gateway: string, rows: AverageRow[]): AverageEvent[] {
    const receivedAt = nowIso();

    return this.transaction(() => {
      const added: AverageEvent[] = [];
      for (const { id, ...row } of rows) {
        const result = this.insertAverage.run({
          gateway,
          node: row.node,
          source_id: id,
          period_start: row.periodStart,
          period_end: row.periodEnd,
          samples: row.samples,
          temperature: row.temperature,
          humidity: row.humidity,
          solar_radiation: row.solarRadiation,
          received_at: receivedAt,
        });
        if (!result.changes) continue;

        const event: AverageEvent = { gateway, ...row };
        this.queue(KAFKA.topics.averages, event.node, event);
        added.push(event);
      }
      return added;
    });
  }

  saveAlerts(alerts: AlertEvent[]): void {
    this.transaction(() => {
      for (const alert of alerts) {
        this.insertAlert.run({
          gateway: alert.gateway,
          node: alert.node,
          rule: alert.rule,
          status: alert.status,
          value: alert.value,
          limit_value: alert.limit,
          action: alert.action,
          delivered: alert.delivered ? 1 : 0,
          at: alert.at,
        });
        this.queue(KAFKA.topics.alerts, alert.node, alert);
      }
    });
  }

  pendingEvents(limit: number): PendingEvent[] {
    return this.selectOutbox.all(limit).map((row) => ({
      id: Number(row.id),
      topic: String(row.topic),
      key: String(row.key),
      payload: String(row.payload),
    }));
  }

  removeEventsUpTo(id: number): void {
    this.deleteOutbox.run(id);
  }

  private queue(topic: string, key: string, event: unknown): void {
    this.insertOutbox.run(topic, key, JSON.stringify(event));
  }

  private transaction<T>(work: () => T): T {
    this.conn.exec("BEGIN");
    try {
      const result = work();
      this.conn.exec("COMMIT");
      return result;
    } catch (err) {
      this.conn.exec("ROLLBACK");
      throw err;
    }
  }
}

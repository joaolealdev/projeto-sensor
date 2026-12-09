import { mkdirSync } from "node:fs";
import path from "node:path";
import { DatabaseSync, type StatementSync } from "node:sqlite";
import type { AlertEvent, AverageEvent } from "../shared/messages";
import { nowIso } from "../shared/wire";

export function cloudStoreFile(): string {
  return path.resolve(__dirname, "../../data", "cloud.sqlite");
}

export interface Filters {
  gateway: string | null;
  node: string | null;
  from: number;
  to: number;
}

const BY_SOURCE = `($gateway IS NULL OR gateway = $gateway)
  AND ($node IS NULL OR node = $node)`;
const AVERAGES_FILTER = `end_ms BETWEEN $from AND $to AND ${BY_SOURCE}`;
const ALERTS_FILTER = `at_ms BETWEEN $from AND $to AND ${BY_SOURCE}`;

// os lotes tem quantidades diferentes de amostras, entao a media e ponderada
const WEIGHTED_MEANS = `
  SUM(temperature * samples) / SUM(samples) AS temperature,
  SUM(humidity * samples) / SUM(samples) AS humidity,
  SUM(solar_radiation * samples) / SUM(samples) AS solarRadiation
`;

export function openCloudDatabase(file: string): DatabaseSync {
  mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  // WAL deixa a api ler enquanto a ingestao grava
  db.exec(`
    PRAGMA busy_timeout = 5000;
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS averages (
      gateway TEXT NOT NULL,
      node TEXT NOT NULL,
      period_start TEXT NOT NULL,
      period_end TEXT NOT NULL,
      end_ms INTEGER NOT NULL,
      samples INTEGER NOT NULL,
      temperature REAL NOT NULL,
      humidity REAL NOT NULL,
      solar_radiation REAL NOT NULL,
      ingested_at TEXT NOT NULL,
      PRIMARY KEY (gateway, node, period_start)
    );
    CREATE INDEX IF NOT EXISTS averages_by_time ON averages (end_ms DESC);
    CREATE INDEX IF NOT EXISTS averages_by_node ON averages (gateway, node, end_ms DESC);
    CREATE TABLE IF NOT EXISTS alerts (
      gateway TEXT NOT NULL,
      node TEXT NOT NULL,
      rule TEXT NOT NULL,
      status TEXT NOT NULL,
      value REAL NOT NULL,
      limit_value REAL NOT NULL,
      action TEXT NOT NULL,
      delivered INTEGER NOT NULL,
      at TEXT NOT NULL,
      at_ms INTEGER NOT NULL,
      ingested_at TEXT NOT NULL,
      PRIMARY KEY (gateway, node, rule, status, at)
    );
    CREATE INDEX IF NOT EXISTS alerts_by_time ON alerts (at_ms DESC)
  `);
  return db;
}

// o kafka entrega pelo menos uma vez, entao o que ja esta no banco e ignorado
export class CloudWriter {
  private readonly insertAverage: StatementSync;
  private readonly insertAlert: StatementSync;

  constructor(private readonly db: DatabaseSync) {
    this.insertAverage = db.prepare(`
      INSERT OR IGNORE INTO averages
        (gateway, node, period_start, period_end, end_ms, samples, temperature, humidity, solar_radiation, ingested_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    this.insertAlert = db.prepare(`
      INSERT OR IGNORE INTO alerts
        (gateway, node, rule, status, value, limit_value, action, delivered, at, at_ms, ingested_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
  }

  save(averages: AverageEvent[], alerts: AlertEvent[]): { averages: number; alerts: number } {
    const ingestedAt = nowIso();
    const added = { averages: 0, alerts: 0 };

    this.db.exec("BEGIN");
    try {
      for (const item of averages) {
        added.averages += Number(
          this.insertAverage.run(
            item.gateway, item.node, item.periodStart, item.periodEnd, Date.parse(item.periodEnd),
            item.samples, item.temperature, item.humidity, item.solarRadiation, ingestedAt,
          ).changes,
        );
      }
      for (const item of alerts) {
        added.alerts += Number(
          this.insertAlert.run(
            item.gateway, item.node, item.rule, item.status, item.value, item.limit,
            item.action, item.delivered ? 1 : 0, item.at, Date.parse(item.at), ingestedAt,
          ).changes,
        );
      }
      this.db.exec("COMMIT");
    } catch (err) {
      this.db.exec("ROLLBACK");
      throw err;
    }
    return added;
  }
}

export class CloudReader {
  private readonly ingestion: StatementSync;
  private readonly nodes: StatementSync;
  private readonly summary: StatementSync;
  private readonly series: StatementSync;
  private readonly averagesList: StatementSync;
  private readonly alertsList: StatementSync;

  constructor(db: DatabaseSync) {
    this.ingestion = db.prepare("SELECT MAX(ingested_at) AS latest FROM averages");
    this.nodes = db.prepare(`
      SELECT gateway, node, MAX(period_end) AS periodEnd
      FROM averages GROUP BY gateway, node ORDER BY gateway, node
    `);
    this.summary = db.prepare(`
      SELECT COUNT(*) AS batches, COALESCE(SUM(samples), 0) AS samples, ${WEIGHTED_MEANS}
      FROM averages WHERE ${AVERAGES_FILTER}
    `);
    this.series = db.prepare(`
      SELECT (end_ms / CAST($step AS INTEGER)) * CAST($step AS INTEGER) AS time, ${WEIGHTED_MEANS}
      FROM averages WHERE ${AVERAGES_FILTER}
      GROUP BY time ORDER BY time
    `);
    this.averagesList = db.prepare(`
      SELECT gateway, node, period_start AS periodStart, period_end AS periodEnd, samples,
             temperature, humidity, solar_radiation AS solarRadiation
      FROM averages WHERE ${AVERAGES_FILTER}
      ORDER BY end_ms DESC, node LIMIT $limit
    `);
    this.alertsList = db.prepare(`
      SELECT gateway, node, rule, status, value, limit_value AS "limit", action, delivered, at
      FROM alerts WHERE ${ALERTS_FILTER}
      ORDER BY at_ms DESC, node LIMIT $limit
    `);
  }

  latestIngestion(): string | null {
    const latest = this.ingestion.get()?.latest;
    return latest ? String(latest) : null;
  }

  averages(filters: Filters, limit: number) {
    return this.averagesList.all({ ...filters, limit });
  }

  alerts(filters: Filters, limit: number) {
    return this.alertsList.all({ ...filters, limit }).map((row) => ({ ...row, delivered: Boolean(row.delivered) }));
  }

  dashboard(filters: Filters, step: number) {
    return {
      from: filters.from,
      to: filters.to,
      step,
      latestIngestion: this.latestIngestion(),
      nodes: this.nodes.all(),
      summary: this.summary.get({ ...filters }),
      series: this.series.all({ ...filters, step }),
      averages: this.averages(filters, 12),
      alerts: this.alerts(filters, 12),
    };
  }
}

import { DatabaseSync } from "node:sqlite";
import { GATEWAYS } from "../config/topology";
import { cloudStoreFile } from "../cloud/cloud-store";
import { storeFileFor } from "../gateway/store";
import { fogStoreFile } from "../fog/fog-store";

const target = process.argv[2] || "G1";
const limit = Number(process.argv[3]) || 10;

const SOURCES: Record<string, { file: string; table: string }> = {
  ...Object.fromEntries(
    Object.keys(GATEWAYS).map((id) => [id, { file: storeFileFor(id), table: "batch_averages" }]),
  ),
  fog: { file: fogStoreFile(), table: "gateway_averages" },
  alertas: { file: fogStoreFile(), table: "alerts" },
  cloud: { file: cloudStoreFile(), table: "averages" },
};

const source = SOURCES[target];
if (!source) {
  console.error(`Uso: dev:report -- <${Object.keys(SOURCES).join(" | ")}> [quantas linhas]`);
  process.exit(1);
}

try {
  const db = new DatabaseSync(source.file, { readOnly: true });
  const rows = db.prepare(`SELECT * FROM ${source.table} ORDER BY rowid DESC LIMIT ?`).all(limit);
  console.log(`${source.file}: ultimas ${rows.length} linhas de ${source.table}`);
  console.table(rows.reverse());
  db.close();
} catch (err) {
  console.error(`Ainda nao da para ler ${source.table} em ${source.file}: ${(err as Error).message}`);
  process.exit(1);
}

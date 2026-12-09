export const METRICS = ["temperature", "humidity", "solarRadiation"] as const;
export type MetricName = (typeof METRICS)[number];
export type MetricValues = Record<MetricName, number>;

export const UNITS: Record<MetricName, string> = {
  temperature: "°C",
  humidity: "%",
  solarRadiation: "W/m²",
};

// gateway -> no: pede uma leitura
export interface ReadMessage {
  type: "READ";
}

// no -> gateway: a leitura pedida
export interface ReadingMessage extends MetricValues {
  type: "READING";
  node: string;
  at: string;
}

// resposta para um pedido fora do contrato
export interface ErrorMessage {
  type: "ERROR";
  message: string;
}

// fog -> gateway: pede as medias gravadas depois da linha `since` do banco do gateway
export interface AskMessage {
  type: "ASK";
  since: number;
}

export interface AverageData extends MetricValues {
  node: string;
  periodStart: string;
  periodEnd: string;
  samples: number;
}

export interface AverageRow extends AverageData {
  id: number;
}

// gateway -> fog. `latest` e a ultima linha do banco, e a fog compara com a ultima que recebeu
export interface AveragesMessage {
  type: "AVERAGES";
  gateway: string;
  latest: number;
  rows: AverageRow[];
}

// anomalias -> atuador: como a irrigacao do talhao tem que ficar
export interface IrrigateMessage {
  type: "IRRIGATE";
  node: string;
  on: boolean;
}

// atuador -> anomalias: confirma o estado aplicado
export interface AckMessage {
  type: "ACK";
  node: string;
  on: boolean;
}

// fog -> kafka, topico das medias
export interface AverageEvent extends AverageData {
  gateway: string;
}

// regra que disparou ou voltou ao normal. sai do servico de anomalias e vai pro kafka
export interface AlertEvent {
  gateway: string;
  node: string;
  rule: string;
  status: "raised" | "cleared";
  value: number;
  limit: number;
  // vazio quando a regra so avisa
  action: "" | "irrigation_on" | "irrigation_off";
  // true quando o atuador confirmou o comando
  delivered: boolean;
  at: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function isCount(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0;
}

function isName(value: unknown): value is string {
  return typeof value === "string" && value.length > 0;
}

function isTime(value: unknown): value is string {
  return typeof value === "string" && !Number.isNaN(Date.parse(value));
}

function hasMetrics(value: Record<string, unknown>): boolean {
  return METRICS.every((metric) => isFiniteNumber(value[metric]));
}

export function isRead(value: unknown): value is ReadMessage {
  return isRecord(value) && value.type === "READ";
}

export function isReading(value: unknown): value is ReadingMessage {
  return isRecord(value) && value.type === "READING" && isName(value.node) && isTime(value.at) && hasMetrics(value);
}

export function isErrorMessage(value: unknown): value is ErrorMessage {
  return isRecord(value) && value.type === "ERROR" && typeof value.message === "string";
}

export function isAsk(value: unknown): value is AskMessage {
  return isRecord(value) && value.type === "ASK" && isCount(value.since);
}

function isAverageData(value: Record<string, unknown>): boolean {
  return (
    isName(value.node) &&
    isTime(value.periodStart) &&
    isTime(value.periodEnd) &&
    isCount(value.samples) &&
    hasMetrics(value)
  );
}

function isAverageRow(value: unknown): value is AverageRow {
  return isRecord(value) && isCount(value.id) && isAverageData(value);
}

export function isAverages(value: unknown): value is AveragesMessage {
  return (
    isRecord(value) &&
    value.type === "AVERAGES" &&
    isName(value.gateway) &&
    isCount(value.latest) &&
    Array.isArray(value.rows) &&
    value.rows.every(isAverageRow)
  );
}

function isCommand(value: unknown, type: "IRRIGATE" | "ACK"): boolean {
  return isRecord(value) && value.type === type && isName(value.node) && typeof value.on === "boolean";
}

export function isIrrigate(value: unknown): value is IrrigateMessage {
  return isCommand(value, "IRRIGATE");
}

export function isAck(value: unknown): value is AckMessage {
  return isCommand(value, "ACK");
}

export function isAverageEvent(value: unknown): value is AverageEvent {
  return isRecord(value) && isName(value.gateway) && isAverageData(value);
}

export function isAlertEvent(value: unknown): value is AlertEvent {
  return (
    isRecord(value) &&
    isName(value.gateway) &&
    isName(value.node) &&
    isName(value.rule) &&
    (value.status === "raised" || value.status === "cleared") &&
    isFiniteNumber(value.value) &&
    isFiniteNumber(value.limit) &&
    (value.action === "" || value.action === "irrigation_on" || value.action === "irrigation_off") &&
    typeof value.delivered === "boolean" &&
    isTime(value.at)
  );
}

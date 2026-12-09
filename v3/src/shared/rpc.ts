import path from "node:path";
import * as grpc from "@grpc/grpc-js";
import { loadSync } from "@grpc/proto-loader";
import { RECONNECT_MS } from "../config/topology";
import type { AlertEvent, MetricValues } from "./messages";

// le os .proto na hora de rodar (sem gerar codigo); servidor e cliente usam o mesmo arquivo.
// os tipos abaixo repetem os .proto, so para o TypeScript

export interface NamedSeries {
  name: string;
  values: number[];
}

export interface AverageRequest {
  series: NamedSeries[];
}

export interface AverageReply {
  means: { name: string; mean: number }[];
}

export interface Measurement extends MetricValues {
  gateway: string;
  node: string;
  at: string;
}

export interface AnalyzeRequest {
  measurements: Measurement[];
}

export interface AnalyzeReply {
  alerts: AlertEvent[];
}

type Unary<Request, Reply> = (
  request: Request,
  options: grpc.CallOptions,
  callback: grpc.requestCallback<Reply>,
) => grpc.ClientUnaryCall;

export interface MeanCalculatorClient extends grpc.Client {
  Average: Unary<AverageRequest, AverageReply>;
}

export interface AnomalyDetectorClient extends grpc.Client {
  Analyze: Unary<AnalyzeRequest, AnalyzeReply>;
}

// .service e usado pelo servidor (addService) e o new cria o cliente
interface Service<Client> {
  new (address: string, credentials: grpc.ChannelCredentials, options?: Partial<grpc.ChannelOptions>): Client;
  service: grpc.ServiceDefinition;
}

function loadService<Client>(file: string, name: string): Service<Client> {
  // arrays: lista vazia continua lista; defaults: texto vazio e 0 aparecem
  const definition = loadSync(path.resolve(__dirname, "../../proto", file), { arrays: true, defaults: true });
  const loaded = grpc.loadPackageDefinition(definition);
  return (loaded.smartfarm as unknown as Record<string, Service<Client>>)[name]!;
}

export const MeanCalculator = loadService<MeanCalculatorClient>("calc.proto", "MeanCalculator");
export const AnomalyDetector = loadService<AnomalyDetectorClient>("anomaly.proto", "AnomalyDetector");

// um cliente por processo: o gRPC reaproveita a conexao e religa sozinho se o servico cair
export function createClient<Client>(service: Service<Client>, target: { host: string; port: number }): Client {
  return new service(`${target.host}:${target.port}`, grpc.credentials.createInsecure(), {
    "grpc.initial_reconnect_backoff_ms": RECONNECT_MS.first,
    "grpc.max_reconnect_backoff_ms": RECONNECT_MS.max,
  });
}

export function describeError(error: grpc.ServiceError, service: string): string {
  switch (error.code) {
    case grpc.status.DEADLINE_EXCEEDED:
      return `${service}: tempo esgotado`;
    case grpc.status.UNAVAILABLE:
      return `${service} fora do ar`;
    case grpc.status.INVALID_ARGUMENT:
      return `${service} recusou o pedido: ${error.details}`;
    default:
      return `${service}: ${grpc.status[error.code]} ${error.details}`;
  }
}

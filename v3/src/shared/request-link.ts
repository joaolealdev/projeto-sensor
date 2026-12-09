import net from "node:net";
import { RECONNECT_MS } from "../config/topology";
import { isErrorMessage } from "./messages";
import { createLineReader, log, logError, sendMessage } from "./wire";

export interface LinkOptions {
  tag: string;
  peer: string;
  host: string;
  port: number;
  everyMs: number;
  timeoutMs: number;
  request: () => unknown;
  // devolve true quando precisa perguntar de novo na hora
  onReply: (message: unknown) => boolean | void;
}

// o lado que pergunta (gateway com o no, fog com o gateway). um pedido por vez; sem resposta
// no prazo a ligacao cai. se cair ou ainda nao existir, tenta de novo esperando o dobro a cada
// vez (1 s, 2 s, 4 s ate 15 s)
export class RequestLink {
  private socket: net.Socket | null = null;
  private askedAt = 0;
  private waitMs = RECONNECT_MS.first;

  constructor(private readonly options: LinkOptions) {}

  start(): void {
    this.connect();
    setInterval(() => this.tick(), this.options.everyMs);
  }

  private connect(): void {
    const { tag, peer, host, port } = this.options;
    const socket = net.createConnection({ host, port });
    this.socket = socket;

    socket.on("connect", () => {
      log(tag, `conectado ao ${peer} (${host}:${port})`);
      this.ask();
    });
    socket.on("error", (err) => logError(tag, `${peer}: ${err.message}`));
    socket.on("close", () => {
      this.socket = null;
      this.askedAt = 0;
      log(tag, `${peer} indisponivel, nova tentativa em ${this.waitMs / 1000} s`);
      setTimeout(() => this.connect(), this.waitMs);
      this.waitMs = Math.min(this.waitMs * 2, RECONNECT_MS.max);
    });

    createLineReader(socket, (line) => this.handle(line));
  }

  private tick(): void {
    if (!this.socket || this.socket.connecting) return;

    if (this.askedAt === 0) {
      this.ask();
    } else if (Date.now() - this.askedAt > this.options.timeoutMs) {
      logError(this.options.tag, `${this.options.peer} nao respondeu em ${this.options.timeoutMs / 1000} s`);
      this.socket.destroy();
    }
  }

  private ask(): void {
    if (!this.socket || this.socket.destroyed) return;
    this.askedAt = Date.now();
    sendMessage(this.socket, this.options.request());
  }

  private handle(line: string): void {
    const { tag, peer, onReply } = this.options;
    this.askedAt = 0;

    let message: unknown;
    try {
      message = JSON.parse(line);
    } catch {
      logError(tag, `${peer}: linha que nao e JSON`);
      return;
    }
    if (isErrorMessage(message)) {
      logError(tag, `${peer} recusou o pedido: ${message.message}`);
      return;
    }

    this.waitMs = RECONNECT_MS.first;
    if (onReply(message)) this.ask();
  }
}

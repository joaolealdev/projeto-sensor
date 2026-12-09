import net from "node:net";
import { ACTUATOR, ACTUATOR_TIMEOUT_MS } from "../../config/topology";
import { isAck, type IrrigateMessage } from "../../shared/messages";
import { createLineReader, sendMessage } from "../../shared/wire";

// uma conexao curta por comando: manda, espera a confirmacao e fecha
export function sendIrrigation(node: string, on: boolean): Promise<void> {
  return new Promise((resolve, reject) => {
    const socket = net.createConnection({ host: ACTUATOR.host, port: ACTUATOR.port });
    let done = false;

    const finish = (problem?: string): void => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      socket.destroy();
      if (problem) reject(new Error(problem));
      else resolve();
    };
    const timer = setTimeout(() => finish("tempo esgotado"), ACTUATOR_TIMEOUT_MS);

    socket.on("connect", () => {
      const command: IrrigateMessage = { type: "IRRIGATE", node, on };
      sendMessage(socket, command);
    });
    socket.on("error", (err) => finish(err.message));
    socket.on("close", () => finish("fechou sem confirmar"));

    createLineReader(socket, (line) => {
      let reply: unknown;
      try {
        reply = JSON.parse(line);
      } catch {
        reply = null;
      }
      finish(isAck(reply) && reply.node === node && reply.on === on ? undefined : "resposta fora do contrato ACK");
    });
  });
}

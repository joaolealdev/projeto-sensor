import net from "node:net";
import { ACTUATOR, NODES } from "../../config/topology";
import { isIrrigate, type AckMessage, type ErrorMessage } from "../../shared/messages";
import { createLineReader, log, logError, sendMessage } from "../../shared/wire";

const TAG = "Atuadores";

// estado da valvula de cada talhao. aqui so simulamos o acionamento
const irrigating = new Set<string>();

const server = net.createServer((socket) => {
  socket.on("error", (err) => logError(TAG, `conexao: ${err.message}`));

  createLineReader(socket, (line) => {
    let message: unknown;
    try {
      message = JSON.parse(line);
    } catch {
      message = null;
    }

    if (!isIrrigate(message) || !NODES[message.node]) {
      const refused: ErrorMessage = { type: "ERROR", message: "pedido fora do contrato IRRIGATE" };
      sendMessage(socket, refused);
      return;
    }

    const { node, on } = message;
    if (irrigating.has(node) !== on) {
      if (on) irrigating.add(node);
      else irrigating.delete(node);
      log(TAG, `${node}: irrigacao ${on ? "LIGADA" : "desligada"}`);
    }
    const ack: AckMessage = { type: "ACK", node, on };
    sendMessage(socket, ack);
  });
});

server.on("error", (err) => {
  logError(TAG, `servidor TCP: ${err.message}`);
  process.exit(1);
});

server.listen(ACTUATOR.port, () => log(TAG, `escutando comandos na porta ${ACTUATOR.port}`));

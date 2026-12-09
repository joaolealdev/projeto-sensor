import net from "node:net";
import { NODES } from "../config/topology";
import { isRead, type ErrorMessage, type ReadingMessage } from "../shared/messages";
import { createLineReader, log, logError, nowIso, sendMessage } from "../shared/wire";
import { sampleClimate } from "./climate";

const nodeId = process.argv[2] || process.env.FIELD_NODE_ID || "N1";
const spec = NODES[nodeId];

if (!spec) {
  console.error(
    `[field] no "${nodeId}" nao existe em src/config/topology.ts. Opcoes: ${Object.keys(NODES).join(", ")}`,
  );
  process.exit(1);
}

// so mede quando alguem pede, e nao guarda nada entre os pedidos
const server = net.createServer((socket) => {
  const peer = `${socket.remoteAddress}:${socket.remotePort}`;
  log(nodeId, `gateway conectado (${peer})`);
  socket.on("error", (err) => logError(nodeId, `conexao com ${peer}: ${err.message}`));
  socket.on("close", () => log(nodeId, `gateway desconectado (${peer})`));

  createLineReader(socket, (line) => {
    let message: unknown;
    try {
      message = JSON.parse(line);
    } catch {
      message = null;
    }

    if (!isRead(message)) {
      const refused: ErrorMessage = { type: "ERROR", message: "pedido fora do contrato READ" };
      sendMessage(socket, refused);
      return;
    }

    const reading: ReadingMessage = { type: "READING", node: nodeId, at: nowIso(), ...sampleClimate(spec.profile) };
    sendMessage(socket, reading);
  });
});

server.on("error", (err) => {
  logError(nodeId, `servidor TCP: ${err.message}`);
  process.exit(1);
});

server.listen(spec.port, () => log(nodeId, `escutando na porta ${spec.port}`));

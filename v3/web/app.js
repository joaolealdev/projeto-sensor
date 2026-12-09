const byId = (id) => document.getElementById(id);
const gateway = byId("gateway");
const node = byId("node");
const metric = byId("metric");
const canvas = byId("chart");

const metrics = {
  temperature: { label: "Temperatura", unit: "°C", color: "#b35727", minimumSpan: 4 },
  humidity: { label: "Umidade", unit: "%", color: "#287567", minimumSpan: 10 },
  solarRadiation: { label: "Incidência solar", unit: "W/m²", color: "#957316", minimumSpan: 100 },
};
const rules = {
  low_humidity: { label: "Umidade baixa", metric: "humidity" },
  high_temperature: { label: "Temperatura alta", metric: "temperature" },
};
const commands = { irrigation_on: "Ligar irrigação", irrigation_off: "Desligar irrigação" };
const decimal = new Intl.NumberFormat("pt-BR", { maximumFractionDigits: 1, minimumFractionDigits: 1 });
const integer = new Intl.NumberFormat("pt-BR");
const clock = new Intl.DateTimeFormat("pt-BR", { timeStyle: "short" });
const secondsClock = new Intl.DateTimeFormat("pt-BR", { timeStyle: "medium" });
const detailedTime = new Intl.DateTimeFormat("pt-BR", { dateStyle: "short", timeStyle: "medium" });
const recentMs = 45_000;

let snapshot = null;
let request = null;
let timer;

function status(state, message) {
  byId("sync").dataset.state = state;
  byId("sync-text").textContent = message;
}

function display(value) {
  return Number.isFinite(value) ? decimal.format(value) : "—";
}

function fillSelect(select, values) {
  const options = [...select.options].map((option) => option.value);
  if (options.length === values.length + 1 && values.every((value, index) => value === options[index + 1])) return;
  const current = select.value;
  select.replaceChildren(new Option("Todos", ""), ...values.map((name) => new Option(name, name)));
  if (values.includes(current)) select.value = current;
}

function renderNodes(nodes, now) {
  const entries = nodes.map((item) => {
    const row = document.createElement("div");
    const name = document.createElement("strong");
    const state = document.createElement("span");
    const source = document.createElement("span");
    const time = document.createElement("span");
    const fresh = now - Date.parse(item.periodEnd) <= recentMs;
    row.className = "node-row";
    name.textContent = item.node;
    state.className = fresh ? "state fresh" : "state";
    state.textContent = fresh ? "Dados recentes" : "Sem atualização";
    source.textContent = `Gateway ${item.gateway}`;
    time.className = "node-time";
    time.textContent = clock.format(new Date(item.periodEnd));
    time.title = detailedTime.format(new Date(item.periodEnd));
    row.append(name, state, source, time);
    return row;
  });
  byId("nodes").replaceChildren(...entries);
  byId("nodes-empty").hidden = entries.length > 0;
  byId("nodes-empty").textContent = snapshot?.nodes.length
    ? "Nenhum talhão corresponde aos filtros."
    : "Aguardando os primeiros dados dos talhões.";
  byId("node-count").textContent = integer.format(entries.length);
}

function fillTable(body, empty, lines) {
  const rows = lines.map((cells) => {
    const row = document.createElement("tr");
    for (const value of cells) row.insertCell().textContent = value;
    return row;
  });
  byId(body).replaceChildren(...rows);
  byId(empty).hidden = rows.length > 0;
}

function renderTable(averages) {
  fillTable("averages", "batches-empty", averages.map((item) => [
    detailedTime.format(new Date(item.periodEnd)),
    item.gateway,
    item.node,
    integer.format(item.samples),
    display(item.temperature),
    display(item.humidity),
    display(item.solarRadiation),
  ]));
}

function commandText(alert) {
  if (!alert.action) return "Só aviso";
  return `${commands[alert.action]} (${alert.delivered ? "confirmado" : "sem resposta do atuador"})`;
}

function renderAlerts(alerts) {
  fillTable("alerts", "alerts-empty", alerts.map((item) => {
    const rule = rules[item.rule];
    const unit = rule ? metrics[rule.metric].unit : "";
    return [
      secondsClock.format(new Date(item.at)),
      item.node,
      `${rule?.label ?? item.rule}: ${item.status === "raised" ? "disparou" : "voltou ao normal"} (${display(item.value)} ${unit})`,
      commandText(item),
    ];
  }));
}

function drawChart() {
  const points = snapshot?.series ?? [];
  canvas.hidden = points.length === 0;
  byId("chart-empty").hidden = points.length > 0;
  if (!points.length) return;

  const width = canvas.clientWidth;
  const height = canvas.clientHeight;
  const ratio = window.devicePixelRatio || 1;
  canvas.width = Math.round(width * ratio);
  canvas.height = Math.round(height * ratio);
  const ctx = canvas.getContext("2d");
  if (!ctx || width < 110 || height < 70) return;
  ctx.scale(ratio, ratio);
  ctx.font = '11px "Segoe UI", system-ui, sans-serif';

  const key = metric.value;
  const { label, unit, color, minimumSpan } = metrics[key];
  const values = points.map((point) => point[key]);
  const lower = Math.min(...values);
  const upper = Math.max(...values);
  const tick = Math.max(minimumSpan / 4, Math.ceil((upper - lower) / 4 / (minimumSpan / 4)) * (minimumSpan / 4));
  const yMin = Math.floor(lower / tick) * tick;
  const yMax = Math.max(yMin + 4 * tick, Math.ceil(upper / tick) * tick);
  const ticks = [];
  const divisions = Math.round((yMax - yMin) / tick);
  for (let index = 0; index <= divisions; index += 1) {
    const value = yMin + index * tick;
    ticks.push({ value, label: `${integer.format(value)} ${unit}` });
  }
  const left = Math.ceil(Math.max(...ticks.map(({ label }) => ctx.measureText(label).width))) + 12;
  const right = width - 20;
  const top = 13;
  const bottom = height - 31;
  const last = points[points.length - 1];
  const start = Math.max(snapshot.from, Math.min(points[0].time, last.time - 3 * snapshot.step));
  const end = Math.max(start + snapshot.step, last.time + snapshot.step);
  const x = (time) => left + (Math.max(time, start) - start) / (end - start) * (right - left);
  const y = (value) => bottom - (value - yMin) / (yMax - yMin) * (bottom - top);

  ctx.fillStyle = "#4f6358";
  ctx.strokeStyle = "#e1e9e2";
  ctx.textAlign = "right";
  ctx.textBaseline = "middle";
  for (const { value, label } of ticks) {
    const line = y(value);
    ctx.beginPath();
    ctx.moveTo(left, line);
    ctx.lineTo(right, line);
    ctx.stroke();
    ctx.fillText(label, left - 7, line);
  }
  ctx.textAlign = "center";
  const columns = width < 480 ? 3 : 5;
  const labels = end - start < 300_000 ? secondsClock : clock;
  for (let index = 0; index < columns; index += 1) {
    const time = start + (end - start) / columns * index;
    ctx.fillText(labels.format(time), x(time), bottom + 15);
  }

  ctx.strokeStyle = color;
  ctx.fillStyle = color;
  ctx.lineWidth = 2.5;
  ctx.lineJoin = "round";
  ctx.beginPath();
  let previous;
  for (const point of points) {
    if (previous !== undefined && point.time - previous <= 1.5 * snapshot.step) {
      ctx.lineTo(x(point.time), y(point[key]));
    } else {
      ctx.moveTo(x(point.time), y(point[key]));
    }
    previous = point.time;
  }
  ctx.stroke();
  for (const point of points) {
    ctx.beginPath();
    ctx.arc(x(point.time), y(point[key]), 2.6, 0, 2 * Math.PI);
    ctx.fill();
  }
  canvas.setAttribute("aria-label", `${label} em ${points.length} intervalos. Último valor ${display(last[key])} ${unit}.`);
}

function render() {
  const everyNode = snapshot?.nodes ?? [];
  const areaNodes = everyNode.filter((item) => !gateway.value || item.gateway === gateway.value);
  const selectedNodes = areaNodes.filter((item) => !node.value || item.node === node.value);
  const { batches = 0, samples = 0 } = snapshot?.summary ?? {};
  for (const key of Object.keys(metrics)) byId(key).textContent = display(snapshot?.summary[key]);
  byId("batch-count").textContent = `${integer.format(batches)} ${batches === 1 ? "lote" : "lotes"} · ${integer.format(samples)} ${samples === 1 ? "amostra" : "amostras"} no período`;
  byId("update").textContent = snapshot?.latestIngestion
    ? `Última ingestão em ${detailedTime.format(new Date(snapshot.latestIngestion))}`
    : "Aguardando atualização da Cloud.";
  renderNodes(selectedNodes, snapshot?.to ?? Date.now());
  renderAlerts(snapshot?.alerts ?? []);
  renderTable(snapshot?.averages ?? []);
  drawChart();
}

async function refresh(reset = false) {
  clearTimeout(timer);
  request?.abort();
  const active = new AbortController();
  request = active;
  if (reset) {
    snapshot = null;
    render();
    status("waiting", "Atualizando filtros");
  }
  const query = new URLSearchParams(new FormData(byId("filters")));
  for (const key of ["node", "gateway"]) if (!query.get(key)) query.delete(key);
  try {
    const signal = AbortSignal.any([active.signal, AbortSignal.timeout(8000)]);
    const response = await fetch(`/api/dashboard?${query}`, { signal });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const data = await response.json();
    if (active.signal.aborted) return;
    snapshot = data;
    const allGateways = [...new Set(data.nodes.map((item) => item.gateway))];
    const areaNodes = data.nodes.filter((item) => !gateway.value || item.gateway === gateway.value);
    if (gateway.value && !allGateways.includes(gateway.value)) allGateways.push(gateway.value);
    const allNodes = [...new Set(areaNodes.map((item) => item.node))];
    if (node.value && !allNodes.includes(node.value)) allNodes.push(node.value);
    fillSelect(gateway, allGateways);
    fillSelect(node, allNodes);
    byId("error").hidden = true;
    const recent = data.nodes.some((item) => data.to - Date.parse(item.periodEnd) <= recentMs);
    status(recent ? "active" : "waiting", recent ? "Recebendo dados" : "Aguardando dados");
    render();
  } catch (error) {
    if (active.signal.aborted) return;
    byId("error").hidden = false;
    status("error", "API indisponível");
  } finally {
    if (!active.signal.aborted) timer = setTimeout(refresh, 5000);
  }
}

byId("filters").addEventListener("submit", (event) => event.preventDefault());
byId("filters").addEventListener("change", (event) => {
  if (event.target === gateway) node.value = "";
  void refresh(true);
});
metric.addEventListener("change", drawChart);
byId("retry").addEventListener("click", () => void refresh());
new ResizeObserver(drawChart).observe(canvas.parentElement);
void refresh();

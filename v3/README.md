# Smart Farm v3

A v3 fecha o desenho da disciplina, do campo até a nuvem. Os talhões medem, os gateways pedem as leituras e calculam as médias, a Fog junta tudo, manda analisar e liga a irrigação quando precisa, e publica o resultado no Kafka. A Cloud assina o Kafka, guarda num banco e mostra tudo numa API e num painel.

## Arquitetura

| Camada | Papel | Componentes |
| --- | --- | --- |
| Edge | Medir e calcular perto do campo | nós de campo (talhões), gateways, serviço de cálculo |
| Fog | Decidir e agir sem depender da nuvem | Fog, serviço de anomalias, atuadores, Kafka |
| Cloud | Guardar o histórico e mostrar | ingestão, banco, API, painel (PC e celular) |

```
 EDGE                                      FOG                                     CLOUD

 N1 N2 N3 <--socket--> G1 --+
                            |--gRPC--> Calc :7200
 N4 N5 N6 <--socket--> G2 --+
                            |
             G1 G2 <--socket-- Fog --gRPC--> Anomalias :7210 --socket--> Atuadores :7600
                                |
                                +--publica--> Kafka :9092 <--assina-- Ingestao --> cloud.sqlite
                                                                                       ^
                                                        painel (PC e celular) <--HTTP-- API :7400
```

Edge e Fog não dependem da Cloud. Com o Kafka parado, as médias continuam sendo calculadas, os alertas saem e a irrigação liga e desliga normalmente. O que não foi publicado espera numa fila no banco da Fog e vai quando o Kafka volta.

O caminho de uma leitura:

1. O gateway liga nos nós dele e manda `READ`. O nó mede e responde `READING`.
2. Quando um nó junta 6 leituras, o gateway chama `Average` no serviço de cálculo e grava a média em `data/edge-G1.sqlite`.
3. A cada 5 s a Fog manda `ASK` para cada gateway, com a última linha que já tem, e recebe as médias novas.
4. A Fog grava as médias em `data/fog.sqlite` e chama `Analyze` no serviço de anomalias.
5. O serviço de anomalias aplica as regras, manda `IRRIGATE` ao atuador e devolve o que mudou.
6. Médias e alertas entram numa fila dentro do `fog.sqlite` (tabela `outbox`), na mesma transação em que são gravados. A Fog publica a fila no Kafka e só apaga depois da confirmação.
7. A ingestão consome os dois tópicos, confere cada evento e grava em `data/cloud.sqlite`. Evento repetido é ignorado.
8. O painel consulta a API a cada 5 s.

### Formas de comunicação

| Comunicação | Onde | Por quê |
| --- | --- | --- |
| Socket TCP, pedido e resposta | gateway -> nó; Fog -> gateway | Mensagens pequenas, uma por linha. Quem pergunta decide o ritmo e percebe quando o outro lado parou de responder. |
| gRPC | gateway -> cálculo; Fog -> anomalias | Pedido com resposta, contrato tipado nos `.proto` e prazo de 5 s em cada chamada. |
| Socket TCP, comando | anomalias -> atuadores | É um comando e uma confirmação. Um terceiro contrato gRPC daria mais código para o mesmo efeito. |
| Kafka | Fog -> Cloud | Guarda os eventos enquanto a Cloud estiver fora do ar, e a Fog não fica presa a quem consome. |
| HTTP | painel -> API | Só leitura. A API não escreve em nada. |

## Componentes e nomes

| Componente | O que faz | Pasta | Script | No log |
| --- | --- | --- | --- | --- |
| Nó de campo | simula temperatura, umidade e incidência solar de um talhão e responde quando o gateway pede | `src/field-node` | `dev:field-node -- N1` | `[N1]` |
| Gateway | pede a leitura aos três nós, fecha o lote, chama o cálculo, grava e responde à Fog | `src/gateway` | `dev:gateway -- G1` | `[G1]` |
| Serviço de cálculo | recebe séries de números e devolve a média de cada uma | `src/services/calc` | `dev:calc` | `[Calc]` |
| Serviço de anomalias | aplica as regras, devolve os alertas e manda o comando ao atuador | `src/services/anomaly` | `dev:anomaly` | `[Anomalias]` |
| Atuadores | recebe o comando de irrigação de cada talhão (a válvula é só simulada, no log) | `src/services/actuator` | `dev:actuator` | `[Atuadores]` |
| Fog | pergunta aos gateways, grava, pede a análise e publica no Kafka | `src/fog` | `dev:fog` | `[Fog]` |
| Ingestão | assina o Kafka e grava no banco da Cloud | `src/cloud/ingest.ts` | `dev:ingest` | `[Ingestao]` |
| API e painel | lê o banco da Cloud e entrega o painel que fica em `web/` | `src/cloud/api.ts` | `dev:api` | `[API]` |
| Menu | sobe e derruba os processos e mostra o que está nos bancos | `src/launcher` | `dev:menu`, `dev:report` | |

Endereços, portas e tempos ficam em `src/config/topology.ts`. As mensagens estão em `src/shared/messages.ts` e os contratos de gRPC em `proto/`. O que mais de um processo usa (leitura de linhas do socket, pedido com timeout, Kafka, gRPC) fica em `src/shared`.

## Executar localmente

Precisa do Node.js 24 ou mais novo e do Docker, que é onde o Kafka roda. O TypeScript roda direto, sem build.

```bash
cd v3
npm install
docker compose up -d
npm run dev:menu
```

No menu, a opção 1 sobe tudo. Depois é só abrir http://127.0.0.1:7400. Com os tempos padrão, as primeiras médias aparecem no painel em uns 20 segundos e os primeiros alertas em até 2 minutos, que é a duração de um dia simulado.

Para parar: opção 0 no menu e `docker compose stop`. Os eventos do Kafka ficam guardados num volume.

A v3 usa as mesmas portas da v2, então não rode as duas ao mesmo tempo.

Um comando por terminal, se preferir:

```bash
npm run dev:calc
npm run dev:actuator
npm run dev:anomaly
npm run dev:field-node -- N1   # e N2 até N6
npm run dev:gateway -- G1      # e G2
npm run dev:fog
npm run dev:ingest
npm run dev:api
```

Para olhar os bancos (o segundo argumento é a quantidade de linhas):

```bash
npm run dev:report -- G1
npm run dev:report -- fog
npm run dev:report -- alertas
npm run dev:report -- cloud 25
```

O `npm run typecheck` confere os tipos.

| Variável | Padrão | O que muda |
| --- | --- | --- |
| `FARM_READ_MS` | 1500 | de quanto em quanto tempo, em ms, o gateway pede leitura aos nós |
| `FARM_READINGS_PER_BATCH` | 6 | quantas leituras de um nó formam um lote |
| `FARM_FOG_POLL_MS` | 5000 | de quanto em quanto tempo, em ms, a Fog pergunta aos gateways |
| `KAFKA_HOST` | 127.0.0.1 | endereço que o Kafka entrega aos clientes (usado pelo `docker compose`) |

## Regras de anomalia e atuadores

| Regra | Dispara quando | Volta ao normal quando | O que faz |
| --- | --- | --- | --- |
| `low_humidity` | umidade abaixo de 45 % | umidade a partir de 50 % | liga e depois desliga a irrigação do talhão |
| `high_temperature` | temperatura acima de 32 °C | temperatura até 30 °C | só avisa |

As regras ficam em `RULES`, no arquivo `src/services/anomaly/rules.ts`:

```ts
{ name: "low_humidity", metric: "humidity", when: "below", trigger: 45, release: 50, irrigates: true },
```

- `trigger` é o valor em que a regra dispara e `release` é o valor em que ela volta ao normal. Os dois ficam diferentes de propósito, para a irrigação não ficar ligando e desligando quando o valor oscila em cima do limite.
- `irrigates` diz se a regra comanda a irrigação do talhão. Sem isso, ela só gera o alerta.
- Para mudar um limite, basta trocar o número. Uma regra nova sobre temperatura, umidade ou incidência solar é uma linha nova em `RULES`.

Com os perfis atuais, N1, N2 e N4 chegam a ter umidade baixa no pico do sol. Os outros três ficam acima do limite.

Um alerta só é gerado quando a regra muda de estado. Já o comando ao atuador vai a cada análise, com o estado que a irrigação deve ter, então um atuador que reinicia volta sozinho para o estado certo. O atuador não conhece regra nenhuma: recebe talhão e liga ou desliga.

## Kafka e Cloud

| Item | Valor |
| --- | --- |
| Tópicos | `farm.averages` e `farm.alerts`, com 3 partições cada |
| Chave | o talhão, para os eventos de um mesmo talhão ficarem em ordem |
| Grupo da ingestão | `farm-cloud` |
| Broker | `apache/kafka:4.3.1` sem ZooKeeper, definido no `compose.yaml` |

Os tópicos são criados pela própria Fog ou pela ingestão, quando conectam. A entrega é "pelo menos uma vez": um evento pode chegar repetido, e a Cloud ignora o que já tem.

A ingestão e a API ficam na Cloud. A API só lê o banco e entrega o painel:

| Rota | O que devolve |
| --- | --- |
| `GET /api/dashboard` | talhões, médias do período, série para o gráfico, últimos lotes e alertas |
| `GET /api/averages` | últimas médias |
| `GET /api/alerts` | últimos alertas |
| `GET /api/health` | se a API está de pé e quando foi a última ingestão |

Filtros: `window` (`15m`, `1h` ou `24h`), `gateway`, `node` e `limit` (de 1 a 200). Exemplo: `/api/alerts?window=1h&node=N4`.

O aplicativo móvel do desenho é o mesmo painel, aberto no navegador do celular.

## Contratos e máquinas diferentes

### Mensagens do socket

Todas são um objeto JSON em uma linha terminada em `\n`.

```jsonc
// gateway -> nó
{"type":"READ"}
// nó -> gateway
{"type":"READING","node":"N1","at":"2026-12-05T14:02:11.480Z","temperature":27.4,"humidity":55.1,"solarRadiation":812.6}

// fog -> gateway: médias gravadas depois da linha 36
{"type":"ASK","since":36}
// gateway -> fog: até 200 linhas; latest é a última linha do banco do gateway
{"type":"AVERAGES","gateway":"G1","latest":39,"rows":[{"id":37,"node":"N2","periodStart":"2026-12-05T14:02:11.480Z","periodEnd":"2026-12-05T14:02:20.480Z","samples":6,"temperature":24.1,"humidity":63.8,"solarRadiation":410.2}]}

// anomalias -> atuador
{"type":"IRRIGATE","node":"N4","on":true}
// atuador -> anomalias
{"type":"ACK","node":"N4","on":true}

// resposta para qualquer pedido fora do contrato
{"type":"ERROR","message":"pedido fora do contrato READ"}
```

### gRPC

| Contrato | Função | Cliente | Servidor |
| --- | --- | --- | --- |
| `proto/calc.proto` | `Average` | gateway | serviço de cálculo (7200) |
| `proto/anomaly.proto` | `Analyze` | Fog | serviço de anomalias (7210) |

Os arquivos `.proto` são lidos na hora de rodar (`@grpc/proto-loader`), em `src/shared/rpc.ts`, sem gerar código. Toda chamada tem prazo de 5 s. Quando falha, o log diz se foi tempo esgotado, serviço fora do ar ou pedido recusado.

### Evento no Kafka

O que a Fog publica e a ingestão grava. Exemplo de um alerta em `farm.alerts`:

```json
{"gateway":"G1","node":"N2","rule":"low_humidity","status":"raised","value":40.95,"limit":45,"action":"irrigation_on","delivered":true,"at":"2026-12-06T03:58:26.024Z"}
```

`status` é `raised` ou `cleared`. `delivered` é `false` quando o atuador não confirmou o comando.

### Bancos

| Arquivo | Quem grava | Tabelas |
| --- | --- | --- |
| `data/edge-G1.sqlite`, `data/edge-G2.sqlite` | cada gateway | `batch_averages` |
| `data/fog.sqlite` | Fog | `gateway_averages`, `alerts`, `outbox` |
| `data/cloud.sqlite` | ingestão (a API só lê) | `averages`, `alerts` |

### Em várias máquinas

1. Em `src/config/topology.ts`, troque o `host` dos nós, dos gateways, do cálculo, das anomalias e do atuador pelo IP de cada máquina, e o `broker` do Kafka pelo IP da máquina do Docker. O arquivo precisa estar igual em todas.
2. Na máquina do Kafka, informe o IP dela ao subir o broker. No PowerShell:

   ```powershell
   $env:KAFKA_HOST = "192.168.0.10"
   docker compose up -d
   ```

3. Libere no firewall as portas de quem escuta: nós (7101 a 7106), cálculo (7200), anomalias (7210), gateways (7301 e 7302), API (7400), atuadores (7600) e Kafka (9092).

A ingestão e a API precisam ficar na mesma máquina, porque usam o mesmo arquivo. Para ver o painel no celular, abra `http://IP-DA-CLOUD:7400` na mesma rede.

O broker não tem senha. Deixe-o aberto na rede só durante os testes.

## Logs

Cada linha começa com o nome do processo entre colchetes. Um trecho de uma execução, só com as linhas do caminho de uma irrigação, do talhão N4 até o banco da Cloud (no menu, as linhas de processos diferentes podem chegar fora de ordem):

```
[G2] N4: 6 leituras -> 30.53 °C | 44.5 % | 731.35 W/m²
[Calc] 3 series calculadas
[Fog] G2: 3 medias novas (N4, N5, N6)
[Anomalias] N4: low_humidity disparou (44.5 %)
[Atuadores] N4: irrigacao LIGADA
[Fog] alerta N4: low_humidity disparou
[Fog] 8 eventos publicados no kafka
[Ingestao] gravados: 0 medias e 2 alertas
```

Mais adiante, quando a umidade passa de 50 %, aparecem `low_humidity voltou ao normal` e `irrigacao desligada`.

## Testando falhas

Use a opção 3 do menu para desligar e religar um processo.

- Nó desligado: o gateway tenta de novo em 1 s, 2 s, 4 s e assim até 15 s. Um nó que aceita a conexão e não responde é derrubado depois de 5 s.
- Cálculo desligado: o gateway escreve `lote ... descartado` e volta a gravar quando o serviço volta.
- Gateway desligado: a Fog continua com o outro e, quando ele volta, busca o que faltou.
- Anomalias desligado: a Fog escreve `sem analise de ... medias` e segue gravando e publicando.
- Atuador desligado: o alerta sai marcado como não confirmado. Quando o atuador volta, a próxima análise manda o estado atual.
- Kafka parado (`docker compose stop`): a fila cresce no `fog.sqlite` e é publicada inteira quando ele volta (`docker compose start`).
- Ingestão desligada: os eventos esperam no Kafka. Depois de religar, ela leva alguns segundos para voltar ao grupo e continua de onde parou.

## Limites

- Sockets, gRPC e Kafka sem criptografia nem autenticação. Serve para a rede do laboratório.
- A irrigação não altera o clima simulado.
- O serviço de anomalias guarda na memória quais regras estão disparadas. Se reiniciar, avalia de novo a partir da próxima média.
- Médias que chegaram com o serviço de anomalias fora do ar não são analisadas depois.
- O lote perdido porque o cálculo estava fora do ar não é recuperado.
- Um broker só, sem réplica.
- O `node:sqlite` ainda é experimental e mostra um aviso ao iniciar.

Se aparecer `listen EACCES`, a porta caiu numa faixa reservada pelo Windows. O [README da v2](../v2/README.md) mostra como descobrir.

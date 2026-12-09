import { CALC_SERVICE, CALC_TIMEOUT_MS } from "../config/topology";
import { createClient, describeError, MeanCalculator } from "../shared/rpc";

const client = createClient(MeanCalculator, CALC_SERVICE);

// recebe { nome: [numeros] } e devolve { nome: media }
export function requestMeans(series: Record<string, number[]>): Promise<Record<string, number>> {
  const request = { series: Object.entries(series).map(([name, values]) => ({ name, values })) };

  return new Promise((resolve, reject) => {
    client.Average(request, { deadline: Date.now() + CALC_TIMEOUT_MS }, (error, reply) => {
      if (error) {
        reject(new Error(describeError(error, "servico de calculo")));
        return;
      }

      const means = Object.fromEntries(reply?.means.map(({ name, mean }) => [name, mean]) ?? []);
      const missing = Object.keys(series).filter((name) => !(name in means));
      if (missing.length > 0) {
        reject(new Error(`resposta sem as series: ${missing.join(", ")}`));
        return;
      }
      resolve(means);
    });
  });
}

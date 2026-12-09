import type { MetricName } from "../../shared/messages";

export interface Rule {
  name: string;
  metric: MetricName;
  when: "below" | "above";
  // dispara ao passar de trigger e so volta ao normal depois de passar de release,
  // assim a irrigacao nao fica ligando e desligando em cima do limite
  trigger: number;
  release: number;
  irrigates: boolean;
}

export const RULES: Rule[] = [
  { name: "low_humidity", metric: "humidity", when: "below", trigger: 45, release: 50, irrigates: true },
  { name: "high_temperature", metric: "temperature", when: "above", trigger: 32, release: 30, irrigates: false },
];

export function isTriggered(rule: Rule, value: number, wasTriggered: boolean): boolean {
  const limit = wasTriggered ? rule.release : rule.trigger;
  return rule.when === "below" ? value < limit : value > limit;
}

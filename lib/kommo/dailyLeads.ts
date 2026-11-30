import { normalizeLabel } from "../categories";
import type { Category } from "../types";
import type { StatusKind } from "./types";

/** Ordem de precedência: o motivo de perda é a marcação mais específica, a etapa a mais genérica. */
export const RULE_SOURCES = ["loss_reason", "field", "tag", "status"] as const;
export type RuleSource = (typeof RULE_SOURCES)[number];

export const SOURCE_LABEL: Record<RuleSource, string> = {
  loss_reason: "Motivo de perda",
  field: "Campo",
  tag: "Tag",
  status: "Etapa",
};

/** Valor de categoryId da regra que tira o negócio da contagem. */
export const IGNORE = "__ignorar";

export type DayRule = { source: RuleSource; key: string; label: string; categoryId: string };

export type DaySettings = { auto: boolean; startDay: string | null; pipelineIds: number[] };

export type DailyLead = {
  id: number;
  name?: string;
  createdAt: string;
  pipelineId: number | null;
  statusId: number | null;
  lossReasonId: number | null;
  lossReason: string;
  tags: string[];
  fields: { id: number; name: string; value: string }[];
};

export type StatusInfo = { pipelineId: number; id: number; name: string; pipelineName: string; kind: StatusKind };

export type Mark = { source: RuleSource; key: string; label: string };

/** result: id do motivo, IGNORE ou null quando nenhuma regra bate. via: a marcação que decidiu. */
export type LeadExplanation = { result: string | null; via: Mark | null; marks: Mark[] };

export type DayLead = LeadExplanation & { id: number; name: string };

export type BuiltDay = {
  date: string;
  counts: Record<string, number>;
  pending: number;
  /** Leads que contam no dia. Os ignorados ficam fora. */
  total: number;
  ignored: number;
  leads: DayLead[];
};

export type ExistingDay = { counts: Record<string, number>; pendingCount: number; source: "manual" | "kommo" };

export type PlanStatus = "novo" | "atualizar" | "igual" | "manual" | "removido";

export type PlanItem = { date: string; status: PlanStatus; kommo: BuiltDay; current: ExistingDay | null };

export type CatalogItem = Mark & {
  detail: string;
  count: number;
  categoryId: string | null;
  suggestion: string | null;
};

export function ruleId(source: RuleSource, key: string): string {
  return `${source}|${key}`;
}

export function statusKey(pipelineId: number, statusId: number): string {
  return `${pipelineId}:${statusId}`;
}

export function leadMarkList(lead: DailyLead, statuses: Map<string, StatusInfo>): Mark[] {
  const marks: Mark[] = [];
  if (lead.lossReasonId || lead.lossReason) {
    marks.push({
      source: "loss_reason",
      key: lead.lossReasonId ? String(lead.lossReasonId) : normalizeLabel(lead.lossReason),
      label: lead.lossReason || `Motivo ${lead.lossReasonId}`,
    });
  }
  for (const field of lead.fields) {
    marks.push({ source: "field", key: `${field.id}:${normalizeLabel(field.value)}`, label: `${field.name}: ${field.value}` });
  }
  for (const tag of lead.tags) {
    marks.push({ source: "tag", key: normalizeLabel(tag), label: tag });
  }
  if (lead.pipelineId && lead.statusId) {
    const key = statusKey(lead.pipelineId, lead.statusId);
    const status = statuses.get(key);
    marks.push({ source: "status", key, label: status ? status.name : `Etapa ${lead.statusId}` });
  }
  return marks;
}

export function explainLead(
  lead: DailyLead,
  rules: Map<string, DayRule>,
  statuses: Map<string, StatusInfo>,
): LeadExplanation {
  const marks = leadMarkList(lead, statuses);
  for (const mark of marks) {
    if (rules.get(ruleId(mark.source, mark.key))?.categoryId === IGNORE) return { result: IGNORE, via: mark, marks };
  }
  for (const source of RULE_SOURCES) {
    for (const mark of marks) {
      if (mark.source !== source) continue;
      const rule = rules.get(ruleId(mark.source, mark.key));
      if (rule) return { result: rule.categoryId, via: mark, marks };
    }
  }
  return { result: null, via: null, marks };
}

export function classifyLead(
  lead: DailyLead,
  rules: Map<string, DayRule>,
  statuses: Map<string, StatusInfo>,
): string | null {
  return explainLead(lead, rules, statuses).result;
}

const SAO_PAULO = new Intl.DateTimeFormat("en-CA", {
  timeZone: "America/Sao_Paulo",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

export function saoPauloDay(iso: string): string {
  return SAO_PAULO.format(new Date(iso));
}

export function addDays(day: string, amount: number): string {
  const date = new Date(`${day}T12:00:00Z`);
  date.setUTCDate(date.getUTCDate() + amount);
  return date.toISOString().slice(0, 10);
}

/** Limites do intervalo em São Paulo, que não tem horário de verão desde 2019. */
export function dayBounds(from: string, to: string): { from: string; to: string } {
  return { from: `${from}T00:00:00-03:00`, to: `${addDays(to, 1)}T00:00:00-03:00` };
}

export function rulesMap(rules: DayRule[], categories: Category[]): Map<string, DayRule> {
  const known = new Set([...categories.map((category) => category.id), IGNORE]);
  return new Map(rules.filter((rule) => known.has(rule.categoryId)).map((rule) => [ruleId(rule.source, rule.key), rule]));
}

export function inPipelines(lead: DailyLead, settings: DaySettings): boolean {
  if (!settings.pipelineIds.length) return true;
  return lead.pipelineId != null && settings.pipelineIds.includes(lead.pipelineId);
}

export function buildDays(input: {
  leads: DailyLead[];
  rules: Map<string, DayRule>;
  statuses: Map<string, StatusInfo>;
  settings: DaySettings;
  from: string;
  to: string;
}): BuiltDay[] {
  const days = new Map<string, BuiltDay>();
  for (const lead of input.leads) {
    if (!inPipelines(lead, input.settings)) continue;
    const date = saoPauloDay(lead.createdAt);
    if (date < input.from || date > input.to) continue;
    const day = days.get(date) || { date, counts: {}, pending: 0, total: 0, ignored: 0, leads: [] };
    const explanation = explainLead(lead, input.rules, input.statuses);
    day.leads.push({ id: lead.id, name: lead.name || `Negócio ${lead.id}`, ...explanation });
    if (explanation.result === IGNORE) day.ignored += 1;
    else {
      day.total += 1;
      if (explanation.result) day.counts[explanation.result] = (day.counts[explanation.result] || 0) + 1;
      else day.pending += 1;
    }
    days.set(date, day);
  }
  return [...days.values()].sort((a, b) => a.date.localeCompare(b.date));
}

function sameCounts(a: Record<string, number>, b: Record<string, number>): boolean {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  for (const key of keys) if ((a[key] || 0) !== (b[key] || 0)) return false;
  return true;
}

export function planDays(
  built: BuiltDay[],
  existing: Map<string, ExistingDay>,
  removed: Set<string> = new Set(),
): PlanItem[] {
  // Dia só com leads ignorados não vira lançamento, mas o que o Kommo já montou precisa ser zerado.
  const relevant = built.filter((kommo) => kommo.total > 0 || existing.get(kommo.date)?.source === "kommo");
  return relevant.map((kommo) => {
    const current = existing.get(kommo.date) || null;
    let status: PlanStatus = removed.has(kommo.date) ? "removido" : "novo";
    if (current) {
      if (sameCounts(current.counts, kommo.counts) && current.pendingCount === kommo.pending) status = "igual";
      else status = current.source === "manual" ? "manual" : "atualizar";
    }
    return { date: kommo.date, status, kommo, current };
  });
}

export function daySummary(day: BuiltDay, categories: Category[]): string {
  const labels = new Map(categories.map((category) => [category.id, category.label]));
  const parts = categories
    .filter((category) => day.counts[category.id])
    .map((category) => `${labels.get(category.id)} ${day.counts[category.id]}`);
  const pending = day.pending ? ` · ${day.pending} sem classificação` : "";
  const ignored = day.ignored ? ` · ${day.ignored} ${day.ignored === 1 ? "ignorado" : "ignorados"}` : "";
  return `Kommo: ${day.total} ${day.total === 1 ? "lead" : "leads"}${parts.length ? ` · ${parts.join(", ")}` : ""}${pending}${ignored}.`;
}

function stripDetail(label: string): string {
  return normalizeLabel(label.replace(/\(.*?\)/g, ""));
}

export function suggestCategory(mark: Mark, categories: Category[], statusKind?: StatusKind): string | null {
  if (mark.source === "status" && statusKind === "won" && categories.some((category) => category.id === "comprou")) {
    return "comprou";
  }
  const text = stripDetail(mark.source === "field" ? mark.label.split(":").slice(1).join(":") : mark.label);
  if (text.length < 4) return null;
  for (const category of categories) {
    const name = stripDetail(category.label);
    if (name === text) return category.id;
  }
  for (const category of categories) {
    const name = stripDetail(category.label);
    if (name.length >= 4 && (name.startsWith(text) || text.startsWith(name))) return category.id;
  }
  return null;
}

export function buildCatalog(input: {
  leads: DailyLead[];
  statuses: StatusInfo[];
  rules: DayRule[];
  categories: Category[];
  settings: DaySettings;
}): CatalogItem[] {
  const statusMap = new Map(input.statuses.map((status) => [statusKey(status.pipelineId, status.id), status]));
  const items = new Map<string, CatalogItem>();
  const known = new Set([...input.categories.map((category) => category.id), IGNORE]);
  const saved = new Map(input.rules.map((rule) => [ruleId(rule.source, rule.key), rule]));
  function touch(mark: Mark, detail: string, add: number) {
    const id = ruleId(mark.source, mark.key);
    const item = items.get(id);
    if (item) {
      item.count += add;
      return;
    }
    const rule = saved.get(id);
    const kind = mark.source === "status" ? statusMap.get(mark.key)?.kind : undefined;
    items.set(id, {
      ...mark,
      detail,
      count: add,
      categoryId: rule && known.has(rule.categoryId) ? rule.categoryId : null,
      suggestion: suggestCategory(mark, input.categories, kind),
    });
  }
  for (const status of input.statuses) {
    if (input.settings.pipelineIds.length && !input.settings.pipelineIds.includes(status.pipelineId)) continue;
    touch({ source: "status", key: statusKey(status.pipelineId, status.id), label: status.name }, status.pipelineName, 0);
  }
  for (const lead of input.leads) {
    if (!inPipelines(lead, input.settings)) continue;
    for (const mark of leadMarkList(lead, statusMap)) {
      const detail = mark.source === "status" ? statusMap.get(mark.key)?.pipelineName || "" : "";
      touch(mark, detail, 1);
    }
  }
  for (const rule of input.rules) {
    if (!items.has(ruleId(rule.source, rule.key))) touch({ source: rule.source, key: rule.key, label: rule.label }, "", 0);
  }
  const order = new Map(RULE_SOURCES.map((source, index) => [source, index]));
  return [...items.values()].sort(
    (a, b) =>
      (order.get(a.source) || 0) - (order.get(b.source) || 0) ||
      b.count - a.count ||
      a.detail.localeCompare(b.detail) ||
      a.label.localeCompare(b.label),
  );
}

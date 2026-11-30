import type { SupabaseClient } from "@supabase/supabase-js";
import type { Category, GroupId } from "../types";
import {
  IGNORE,
  RULE_SOURCES,
  addDays,
  buildCatalog,
  buildDays,
  dayBounds,
  daySummary,
  planDays,
  rulesMap,
  saoPauloDay,
  statusKey,
  type CatalogItem,
  type DailyLead,
  type DayRule,
  type DaySettings,
  type ExistingDay,
  type PlanItem,
  type RuleSource,
  type StatusInfo,
} from "./dailyLeads";
import { missingRelation } from "./db";
import type { StatusKind } from "./types";

const PAGE = 1000;

export class DailyLeadsSetupError extends Error {}

const SETUP_MESSAGE = "Rode supabase/leads-diarios-kommo.sql no SQL Editor para montar os dias pelo Kommo.";
const ADJUST_MESSAGE = "Rode supabase/leads-diarios-kommo-ajustes.sql no SQL Editor para ignorar marcações e remover dias.";

type DbError = { code?: string; message?: string };

function missingSetup(error: DbError): boolean {
  return missingRelation(error) || error.code === "42883" || error.code === "PGRST202" || error.code === "42703";
}

function check(error: DbError | null, message = SETUP_MESSAGE) {
  if (!error) return;
  if (missingSetup(error)) throw new DailyLeadsSetupError(message);
  throw error;
}

async function paged<T>(fetchPage: (from: number, to: number) => PromiseLike<{ data: unknown; error: { code?: string; message?: string } | null }>) {
  const rows: T[] = [];
  for (let offset = 0; ; offset += PAGE) {
    const { data, error } = await fetchPage(offset, offset + PAGE - 1);
    check(error);
    const page = (data || []) as T[];
    rows.push(...page);
    if (page.length < PAGE) return rows;
  }
}

export type DayConfig = { rules: DayRule[]; settings: DaySettings };

type RuleRow = { source: RuleSource; match_key: string; match_label: string; category_id: string | null; ignore?: boolean };

async function loadRuleRows(client: SupabaseClient): Promise<RuleRow[]> {
  const withIgnore = await client.from("kommo_day_rules").select("source,match_key,match_label,category_id,ignore");
  if (withIgnore.error?.code === "42703") {
    const plain = await client.from("kommo_day_rules").select("source,match_key,match_label,category_id");
    check(plain.error);
    return (plain.data || []) as RuleRow[];
  }
  check(withIgnore.error);
  return (withIgnore.data || []) as RuleRow[];
}

export async function loadDayConfig(client: SupabaseClient): Promise<DayConfig> {
  const [rules, settings] = await Promise.all([
    loadRuleRows(client),
    client.from("kommo_day_settings").select("auto,start_day,pipeline_ids").maybeSingle(),
  ]);
  check(settings.error);
  const row = settings.data as { auto: boolean; start_day: string | null; pipeline_ids: (number | string)[] | null } | null;
  return {
    rules: rules.flatMap((rule) => {
      const categoryId = rule.ignore ? IGNORE : rule.category_id;
      return categoryId ? [{ source: rule.source, key: rule.match_key, label: rule.match_label, categoryId }] : [];
    }),
    settings: {
      auto: Boolean(row?.auto),
      startDay: row?.start_day ? String(row.start_day).slice(0, 10) : null,
      pipelineIds: (row?.pipeline_ids || []).map(Number).filter(Boolean),
    },
  };
}

export function cleanConfig(raw: unknown): DayConfig | string {
  const body = (raw && typeof raw === "object" ? raw : {}) as { rules?: unknown; settings?: unknown };
  const settingsRaw = (body.settings && typeof body.settings === "object" ? body.settings : {}) as Record<string, unknown>;
  const startDay = typeof settingsRaw.startDay === "string" && settingsRaw.startDay ? settingsRaw.startDay : null;
  if (startDay && !/^\d{4}-\d{2}-\d{2}$/.test(startDay)) return "A data de início está inválida.";
  const auto = Boolean(settingsRaw.auto);
  if (auto && !startDay) return "Escolha a partir de que dia o Kommo monta os lançamentos.";
  const pipelineIds = Array.isArray(settingsRaw.pipelineIds)
    ? [...new Set(settingsRaw.pipelineIds.map(Number).filter((id) => Number.isInteger(id) && id > 0))]
    : [];
  const rules: DayRule[] = [];
  const seen = new Set<string>();
  for (const item of Array.isArray(body.rules) ? body.rules : []) {
    const rule = (item && typeof item === "object" ? item : {}) as Record<string, unknown>;
    const source = rule.source as RuleSource;
    const key = typeof rule.key === "string" ? rule.key.trim() : "";
    const categoryId = typeof rule.categoryId === "string" ? rule.categoryId.trim() : "";
    if (!RULE_SOURCES.includes(source) || !key || !categoryId) continue;
    if (seen.has(`${source}|${key}`)) continue;
    seen.add(`${source}|${key}`);
    rules.push({ source, key, label: typeof rule.label === "string" ? rule.label.slice(0, 200) : "", categoryId });
  }
  return { rules, settings: { auto, startDay, pipelineIds } };
}

export async function saveDayConfig(client: SupabaseClient, config: DayConfig) {
  const probe = await client.from("kommo_day_rules").select("ignore").limit(1);
  const ignoreColumn = probe.error?.code !== "42703";
  if (ignoreColumn) check(probe.error);
  if (!ignoreColumn && config.rules.some((rule) => rule.categoryId === IGNORE)) throw new DailyLeadsSetupError(ADJUST_MESSAGE);
  const kept: string[] = [];
  if (config.rules.length) {
    const { data, error } = await client
      .from("kommo_day_rules")
      .upsert(
        config.rules.map((rule) => ({
          source: rule.source,
          match_key: rule.key,
          match_label: rule.label,
          category_id: rule.categoryId === IGNORE ? null : rule.categoryId,
          ...(ignoreColumn ? { ignore: rule.categoryId === IGNORE } : {}),
          updated_at: new Date().toISOString(),
        })),
        { onConflict: "source,match_key" },
      )
      .select("id");
    check(error);
    kept.push(...((data || []) as { id: string }[]).map((row) => row.id));
  }
  const stale = kept.length
    ? client.from("kommo_day_rules").delete().not("id", "in", `(${kept.join(",")})`)
    : client.from("kommo_day_rules").delete().neq("source", "");
  check((await stale).error);
  check(
    (
      await client.from("kommo_day_settings").upsert({
        id: true,
        auto: config.settings.auto,
        start_day: config.settings.startDay,
        pipeline_ids: config.settings.pipelineIds,
        updated_at: new Date().toISOString(),
      })
    ).error,
  );
}

async function loadCategories(client: SupabaseClient): Promise<Category[]> {
  const { data, error } = await client.from("categories").select("id,label,group_id,builtin").order("position");
  check(error);
  return ((data || []) as { id: string; label: string; group_id: GroupId; builtin: boolean }[]).map((row) => ({
    id: row.id,
    label: row.label,
    group: row.group_id,
    builtin: row.builtin,
  }));
}

export type PipelineInfo = { id: number; name: string; isArchive: boolean };

async function loadStructure(client: SupabaseClient, accountId: number) {
  const [pipelines, statuses] = await Promise.all([
    client.from("kommo_pipelines").select("id,name,is_archive,sort").eq("account_id", accountId).order("sort"),
    client.from("kommo_statuses").select("pipeline_id,id,name,kind,sort").eq("account_id", accountId).order("sort"),
  ]);
  check(pipelines.error);
  check(statuses.error);
  const pipelineRows = ((pipelines.data || []) as { id: number; name: string; is_archive: boolean }[]).map((row) => ({
    id: Number(row.id),
    name: row.name,
    isArchive: row.is_archive,
  }));
  const names = new Map(pipelineRows.map((row) => [row.id, row.name]));
  const statusRows: StatusInfo[] = ((statuses.data || []) as { pipeline_id: number; id: number; name: string; kind: StatusKind }[]).map(
    (row) => ({
      pipelineId: Number(row.pipeline_id),
      id: Number(row.id),
      name: row.name,
      kind: row.kind,
      pipelineName: names.get(Number(row.pipeline_id)) || `Funil ${row.pipeline_id}`,
    }),
  );
  return { pipelines: pipelineRows, statuses: statusRows };
}

type LeadRow = {
  id: number;
  name?: string | null;
  created_at: string;
  pipeline_id: number | null;
  status_id: number | null;
  loss_reason_id: number | null;
  loss_reason: string;
  tags: string[] | null;
  fields: { id: number; name: string; value: string }[] | null;
};

async function loadLeads(client: SupabaseClient, accountId: number, from: string, to: string): Promise<DailyLead[]> {
  const bounds = dayBounds(from, to);
  const rows = await paged<LeadRow>((start, end) =>
    client.rpc("kommo_daily_leads", { p_account: accountId, p_from: bounds.from, p_to: bounds.to }).range(start, end),
  );
  return rows.map((row) => ({
    id: Number(row.id),
    name: row.name || "",
    createdAt: row.created_at,
    pipelineId: row.pipeline_id == null ? null : Number(row.pipeline_id),
    statusId: row.status_id == null ? null : Number(row.status_id),
    lossReasonId: row.loss_reason_id == null ? null : Number(row.loss_reason_id),
    lossReason: row.loss_reason || "",
    tags: row.tags || [],
    fields: Array.isArray(row.fields) ? row.fields : [],
  }));
}

async function loadExisting(client: SupabaseClient, from: string, to: string): Promise<Map<string, ExistingDay>> {
  const [days, counts] = await Promise.all([
    paged<{ day: string; pending_count: number; source: "manual" | "kommo" }>((start, end) =>
      client.from("days").select("day,pending_count,source").gte("day", from).lte("day", to).order("day").range(start, end),
    ),
    paged<{ day: string; category_id: string; value: number }>((start, end) =>
      client
        .from("day_counts")
        .select("day,category_id,value")
        .gte("day", from)
        .lte("day", to)
        .order("day")
        .order("category_id")
        .range(start, end),
    ),
  ]);
  const map = new Map<string, ExistingDay>();
  for (const row of days) {
    map.set(String(row.day).slice(0, 10), { counts: {}, pendingCount: row.pending_count || 0, source: row.source || "manual" });
  }
  for (const row of counts) {
    const day = map.get(String(row.day).slice(0, 10));
    if (day) day.counts[row.category_id] = row.value;
  }
  return map;
}

async function loadRemoved(client: SupabaseClient, from: string, to: string): Promise<Set<string>> {
  const { data, error } = await client.from("kommo_day_skips").select("day").gte("day", from).lte("day", to);
  if (error && missingSetup(error)) return new Set();
  check(error);
  return new Set(((data || []) as { day: string }[]).map((row) => String(row.day).slice(0, 10)));
}

export type DailyPreview = {
  from: string;
  to: string;
  categories: Category[];
  pipelines: PipelineInfo[];
  config: DayConfig;
  catalog: CatalogItem[];
  plan: PlanItem[];
  leads: number;
  kommoBase: string;
};

export async function previewDailyLeads(
  client: SupabaseClient,
  input: { accountId: number; from: string; to: string; config?: DayConfig; kommoBase?: string },
): Promise<DailyPreview> {
  const [categories, structure, saved, leads, existing, removed] = await Promise.all([
    loadCategories(client),
    loadStructure(client, input.accountId),
    input.config ? Promise.resolve(input.config) : loadDayConfig(client),
    loadLeads(client, input.accountId, input.from, input.to),
    loadExisting(client, input.from, input.to),
    loadRemoved(client, input.from, input.to),
  ]);
  const statuses = new Map(structure.statuses.map((status) => [statusKey(status.pipelineId, status.id), status]));
  const built = buildDays({
    leads,
    rules: rulesMap(saved.rules, categories),
    statuses,
    settings: saved.settings,
    from: input.from,
    to: input.to,
  });
  return {
    from: input.from,
    to: input.to,
    categories,
    pipelines: structure.pipelines,
    config: saved,
    catalog: buildCatalog({ leads, statuses: structure.statuses, rules: saved.rules, categories, settings: saved.settings }),
    plan: planDays(built, existing, removed),
    leads: leads.length,
    kommoBase: input.kommoBase || "",
  };
}

export type WriteResult = { created: number; updated: number; kept: number };

export async function writeDailyLeads(
  client: SupabaseClient,
  input: { preview: DailyPreview; dates: string[]; force: string[]; actor: string },
): Promise<WriteResult> {
  const wanted = new Set(input.dates);
  const force = new Set(input.force);
  const items = input.preview.plan.filter(
    (item) =>
      wanted.has(item.date) &&
      (item.status === "novo" ||
        item.status === "atualizar" ||
        ((item.status === "manual" || item.status === "removido") && force.has(item.date))),
  );
  if (!items.length) return { created: 0, updated: 0, kept: 0 };
  const { data, error } = await client.rpc("kommo_write_days", {
    p_days: items.map((item) => ({
      day: item.date,
      pending: item.kommo.pending,
      counts: item.kommo.counts,
      summary: daySummary(item.kommo, input.preview.categories),
    })),
    p_force: items.filter((item) => item.status === "manual" || item.status === "removido").map((item) => item.date),
    p_actor: input.actor,
  });
  check(error);
  const result = (data || {}) as Partial<WriteResult>;
  return { created: Number(result.created) || 0, updated: Number(result.updated) || 0, kept: Number(result.kept) || 0 };
}

/** Rodada do cron: cria os dias que faltam e atualiza os que o Kommo montou. Dia editado à mão fica como está. */
export async function autoDailyLeads(client: SupabaseClient, accountId: number, now = new Date()) {
  const config = await loadDayConfig(client);
  if (!config.settings.auto || !config.settings.startDay) return null;
  const to = addDays(saoPauloDay(now.toISOString()), -1);
  if (to < config.settings.startDay) return { created: 0, updated: 0, kept: 0 };
  const preview = await previewDailyLeads(client, { accountId, from: config.settings.startDay, to, config });
  const dates = preview.plan.filter((item) => item.status === "novo" || item.status === "atualizar").map((item) => item.date);
  return writeDailyLeads(client, { preview, dates, force: [], actor: "Kommo (automático)" });
}

export type RemoveResult = { days: string[]; manual: number; removed?: number };

export async function removeDays(
  client: SupabaseClient,
  input: { from: string; to: string; onlyKommo: boolean; dryRun: boolean; actor: string },
): Promise<RemoveResult> {
  const { data, error } = await client.rpc("kommo_remove_days", {
    p_from: input.from,
    p_to: input.to,
    p_only_kommo: input.onlyKommo,
    p_dry_run: input.dryRun,
    p_actor: input.actor,
  });
  check(error, ADJUST_MESSAGE);
  const result = (data || {}) as { days?: string[]; manual?: number; removed?: number };
  return {
    days: (result.days || []).map((day) => String(day).slice(0, 10)),
    manual: Number(result.manual) || 0,
    ...(input.dryRun ? {} : { removed: Number(result.removed) || 0 }),
  };
}

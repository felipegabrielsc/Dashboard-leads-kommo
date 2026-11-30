import { commercialEditor } from "@/lib/kommo/access";
import { kommoCredentials, kommoOrigin } from "@/lib/kommo/client";
import { addDays, saoPauloDay } from "@/lib/kommo/dailyLeads";
import {
  DailyLeadsSetupError,
  cleanConfig,
  previewDailyLeads,
  removeDays,
  saveDayConfig,
  writeDailyLeads,
} from "@/lib/kommo/dailyLeadsDb";
import { kommoStore } from "@/lib/kommo/db";
import { explainKommoDb } from "@/lib/kommo/errors";
import { privateJson } from "@/lib/kommo/http";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const MAX_RANGE_DAYS = 370;
const DAY = /^\d{4}-\d{2}-\d{2}$/;

function range(fromRaw: unknown, toRaw: unknown): { from: string; to: string } | string {
  const yesterday = addDays(saoPauloDay(new Date().toISOString()), -1);
  const to = typeof toRaw === "string" && toRaw ? toRaw : yesterday;
  const from = typeof fromRaw === "string" && fromRaw ? fromRaw : addDays(to, -13);
  if (!DAY.test(from) || !DAY.test(to)) return "Use datas no formato AAAA-MM-DD.";
  if (from > to) return "A data inicial vem depois da final.";
  if (addDays(from, MAX_RANGE_DAYS) < to) return `Escolha no máximo ${MAX_RANGE_DAYS} dias por vez.`;
  return { from, to };
}

async function context() {
  const editor = await commercialEditor();
  if ("error" in editor) return { error: privateJson({ error: editor.error }, editor.status) };
  const credentials = kommoCredentials();
  if (!credentials) return { error: privateJson({ error: "Faltam KOMMO_SUBDOMAIN e KOMMO_ACCESS_TOKEN no servidor." }, 503) };
  const state = await kommoStore(editor.supabase).getState(credentials.subdomain);
  if (!state) return { error: privateJson({ error: "Sincronize o Kommo antes de montar os dias." }, 409) };
  return { supabase: editor.supabase, accountId: state.accountId, kommoBase: kommoOrigin(credentials.subdomain) };
}

function failure(error: unknown) {
  if (error instanceof DailyLeadsSetupError) return privateJson({ error: error.message, setup: true }, 503);
  return privateJson({ error: explainKommoDb(error) }, 502);
}

export async function GET(request: Request) {
  try {
    const ctx = await context();
    if ("error" in ctx) return ctx.error;
    const url = new URL(request.url);
    const period = range(url.searchParams.get("from"), url.searchParams.get("to"));
    if (typeof period === "string") return privateJson({ error: period }, 400);
    return privateJson(await previewDailyLeads(ctx.supabase, { accountId: ctx.accountId, kommoBase: ctx.kommoBase, ...period }));
  } catch (error) {
    return failure(error);
  }
}

export async function PUT(request: Request) {
  try {
    const ctx = await context();
    if ("error" in ctx) return ctx.error;
    const body = (await request.json().catch(() => ({}))) as { from?: unknown; to?: unknown };
    const period = range(body.from, body.to);
    if (typeof period === "string") return privateJson({ error: period }, 400);
    const config = cleanConfig(body);
    if (typeof config === "string") return privateJson({ error: config }, 400);
    await saveDayConfig(ctx.supabase, config);
    return privateJson(await previewDailyLeads(ctx.supabase, { accountId: ctx.accountId, kommoBase: ctx.kommoBase, ...period }));
  } catch (error) {
    return failure(error);
  }
}

export async function POST(request: Request) {
  try {
    const ctx = await context();
    if ("error" in ctx) return ctx.error;
    const body = (await request.json().catch(() => ({}))) as { from?: unknown; to?: unknown; dates?: unknown; force?: unknown };
    const period = range(body.from, body.to);
    if (typeof period === "string") return privateJson({ error: period }, 400);
    const dates = Array.isArray(body.dates) ? body.dates.filter((day): day is string => typeof day === "string") : [];
    const force = Array.isArray(body.force) ? body.force.filter((day): day is string => typeof day === "string") : [];
    if (!dates.length) return privateJson({ error: "Escolha pelo menos um dia." }, 400);
    const { data } = await ctx.supabase.auth.getUser();
    const preview = await previewDailyLeads(ctx.supabase, { accountId: ctx.accountId, kommoBase: ctx.kommoBase, ...period });
    const result = await writeDailyLeads(ctx.supabase, {
      preview,
      dates,
      force,
      actor: `${data.user?.email || "conta"} (Kommo)`,
    });
    const after = await previewDailyLeads(ctx.supabase, { accountId: ctx.accountId, kommoBase: ctx.kommoBase, ...period });
    return privateJson({ ...after, result });
  } catch (error) {
    return failure(error);
  }
}

export async function DELETE(request: Request) {
  try {
    const ctx = await context();
    if ("error" in ctx) return ctx.error;
    const body = (await request.json().catch(() => ({}))) as { from?: unknown; to?: unknown; onlyKommo?: unknown; dryRun?: unknown };
    if (typeof body.from !== "string" || typeof body.to !== "string") return privateJson({ error: "Escolha o período." }, 400);
    const period = range(body.from, body.to);
    if (typeof period === "string") return privateJson({ error: period }, 400);
    const { data } = await ctx.supabase.auth.getUser();
    const result = await removeDays(ctx.supabase, {
      ...period,
      onlyKommo: body.onlyKommo !== false,
      dryRun: Boolean(body.dryRun),
      actor: data.user?.email || "conta",
    });
    return privateJson(result);
  } catch (error) {
    return failure(error);
  }
}

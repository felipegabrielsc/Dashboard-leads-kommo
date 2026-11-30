"use client";

import { Fragment, useCallback, useEffect, useMemo, useState } from "react";
import { GROUP_META } from "@/lib/categories";
import {
  IGNORE,
  SOURCE_LABEL,
  ruleId,
  type CatalogItem,
  type DayLead,
  type DayRule,
  type PlanItem,
  type PlanStatus,
} from "@/lib/kommo/dailyLeads";
import type { DailyPreview, RemoveResult, WriteResult } from "@/lib/kommo/dailyLeadsDb";
import { formatDate } from "@/lib/format";
import type { GroupId } from "@/lib/types";

const STATUS_TEXT: Record<PlanStatus, string> = {
  novo: "Novo",
  atualizar: "Atualiza",
  igual: "Já está igual",
  manual: "Editado à mão",
  removido: "Removido",
};

const STATUS_CLASS: Record<PlanStatus, string> = {
  novo: "bg-pineSoft text-pine",
  atualizar: "bg-[#e7f1f8] text-[#1e4d7b]",
  igual: "bg-paper text-mute",
  manual: "bg-brassSoft text-brass",
  removido: "bg-[#fdeeee] text-wine",
};

type Response = DailyPreview & { result?: WriteResult; error?: string; setup?: boolean };

function initialDraft(catalog: CatalogItem[]): Record<string, string> {
  const draft: Record<string, string> = {};
  for (const item of catalog) {
    const suggestion = item.count > 0 ? item.suggestion : null;
    draft[ruleId(item.source, item.key)] = item.categoryId || suggestion || "";
  }
  return draft;
}

function savedDraft(catalog: CatalogItem[]): Record<string, string> {
  const draft: Record<string, string> = {};
  for (const item of catalog) draft[ruleId(item.source, item.key)] = item.categoryId || "";
  return draft;
}

function otherMarks(lead: DayLead) {
  const via = lead.via;
  return lead.marks.filter((mark) => !(via && mark.source === via.source && mark.key === via.key));
}

function defaultSelection(plan: PlanItem[]): Set<string> {
  return new Set(plan.filter((item) => item.status === "novo" || item.status === "atualizar").map((item) => item.date));
}

export function DailyLeadsKommo() {
  const [data, setData] = useState<DailyPreview | null>(null);
  const [failure, setFailure] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [draft, setDraft] = useState<Record<string, string>>({});
  const [auto, setAuto] = useState(false);
  const [startDay, setStartDay] = useState("");
  const [pipelineIds, setPipelineIds] = useState<number[]>([]);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [showAll, setShowAll] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  const [removeFrom, setRemoveFrom] = useState("");
  const [removeTo, setRemoveTo] = useState("");
  const [removeManual, setRemoveManual] = useState(false);
  const [removal, setRemoval] = useState<RemoveResult | null>(null);

  const apply = useCallback((body: DailyPreview) => {
    setData(body);
    setFrom(body.from);
    setTo(body.to);
    setDraft(initialDraft(body.catalog));
    setAuto(body.config.settings.auto);
    setStartDay(body.config.settings.startDay || "");
    setPipelineIds(body.config.settings.pipelineIds);
    setSelected(defaultSelection(body.plan));
  }, []);

  const call = useCallback(
    async (method: "GET" | "PUT" | "POST", payload?: Record<string, unknown>, period?: { from: string; to: string }) => {
      setBusy(true);
      setFailure("");
      try {
        const query = period ? `?from=${encodeURIComponent(period.from)}&to=${encodeURIComponent(period.to)}` : "";
        const response = await fetch(`/api/kommo/leads-diarios${method === "GET" ? query : ""}`, {
          method,
          cache: "no-store",
          headers: payload ? { "Content-Type": "application/json" } : undefined,
          body: payload ? JSON.stringify(payload) : undefined,
        });
        const body = (await response.json().catch(() => ({}))) as Response;
        if (!response.ok) {
          setFailure(body.error || "Não consegui montar a prévia.");
          return null;
        }
        apply(body);
        return body;
      } catch {
        setFailure("Não consegui falar com o servidor.");
        return null;
      } finally {
        setBusy(false);
      }
    },
    [apply],
  );

  useEffect(() => {
    void call("GET");
  }, [call]);

  const saved = useMemo(() => (data ? savedDraft(data.catalog) : {}), [data]);
  const settingsChanged = Boolean(
    data &&
      (auto !== data.config.settings.auto ||
        (startDay || null) !== data.config.settings.startDay ||
        [...pipelineIds].sort().join(",") !== [...data.config.settings.pipelineIds].sort().join(",")),
  );
  const rulesChanged = Object.keys(draft).some((key) => (draft[key] || "") !== (saved[key] || ""));
  const dirty = rulesChanged || settingsChanged;

  const groups = useMemo(() => {
    const byGroup = new Map<GroupId, DailyPreview["categories"]>();
    for (const category of data?.categories || []) {
      byGroup.set(category.group, [...(byGroup.get(category.group) || []), category]);
    }
    return [...byGroup.entries()];
  }, [data]);

  const labels = useMemo(() => new Map((data?.categories || []).map((category) => [category.id, category.label])), [data]);

  const visible = (data?.catalog || []).filter((item) => showAll || item.count > 0 || item.categoryId);
  const hidden = (data?.catalog.length || 0) - visible.length;

  async function save() {
    if (!data) return;
    const rules: DayRule[] = data.catalog.flatMap((item) => {
      const categoryId = draft[ruleId(item.source, item.key)];
      return categoryId ? [{ source: item.source, key: item.key, label: item.label, categoryId }] : [];
    });
    const body = await call("PUT", {
      from,
      to,
      rules,
      settings: { auto, startDay: startDay || null, pipelineIds },
    });
    if (body) setNotice(`De-para salvo com ${rules.length} ${rules.length === 1 ? "regra" : "regras"}. A prévia já usa as regras novas.`);
  }

  async function create() {
    if (!data) return;
    const dates = [...selected];
    const force = data.plan
      .filter((item) => (item.status === "manual" || item.status === "removido") && selected.has(item.date))
      .map((item) => item.date);
    if (
      force.length &&
      !window.confirm(
        `${force.length} ${force.length === 1 ? "dia editado à mão ou removido vai" : "dias editados à mão ou removidos vão"} receber os números do Kommo. Continuar?`,
      )
    )
      return;
    const body = await call("POST", { from, to, dates, force });
    if (body?.result) {
      const { created, updated } = body.result;
      setNotice(
        `${created} ${created === 1 ? "dia criado" : "dias criados"} e ${updated} ${updated === 1 ? "atualizado" : "atualizados"} em Leads diários.`,
      );
    }
  }

  async function remove(dryRun: boolean) {
    setBusy(true);
    setFailure("");
    try {
      const response = await fetch("/api/kommo/leads-diarios", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ from: removeFrom, to: removeTo, onlyKommo: !removeManual, dryRun }),
      });
      const body = (await response.json().catch(() => ({}))) as RemoveResult & { error?: string };
      if (!response.ok) {
        setFailure(body.error || "Não consegui remover os dias.");
        return;
      }
      if (dryRun) {
        setRemoval(body);
        return;
      }
      setRemoval(null);
      setNotice(
        `${body.removed || 0} ${body.removed === 1 ? "dia removido" : "dias removidos"} de Leads diários. A rodada automática não os cria de novo.`,
      );
    } catch {
      setFailure("Não consegui falar com o servidor.");
    } finally {
      setBusy(false);
    }
    if (!dryRun && from && to) await call("GET", undefined, { from, to });
  }

  function resultLabel(lead: DayLead): string {
    if (lead.result === IGNORE) return "Ignorado";
    if (!lead.result) return "Pendente";
    return labels.get(lead.result) || lead.result;
  }

  function toggle(date: string) {
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(date)) next.delete(date);
      else next.add(date);
      return next;
    });
  }

  const writable = (data?.plan || []).filter((item) => selected.has(item.date) && item.status !== "igual");

  return (
    <section id="leads-diarios" className="panel space-y-5 p-5">
      <div>
        <h2 className="font-serif text-2xl">Leads diários pelo Kommo</h2>
        <p className="mt-2 max-w-3xl text-sm leading-6 text-mute">
          Cada negócio criado no dia, no horário de São Paulo, conta como um lead daquele dia. O motivo vem da primeira regra que
          bate, nesta ordem: motivo de perda, campo de lista, tag e etapa. O negócio sem regra fica como pendente de
          classificação. Dia editado à mão em Leads diários não é trocado sem você confirmar.
        </p>
      </div>

      {failure ? <p className="text-sm text-wine">{failure}</p> : null}
      {notice ? (
        <p className="text-sm" aria-live="polite">
          {notice}
        </p>
      ) : null}

      <div className="flex flex-wrap items-end gap-3">
        <label className="text-sm">
          De
          <input type="date" className="field mt-1" value={from} onChange={(event) => setFrom(event.target.value)} />
        </label>
        <label className="text-sm">
          Até
          <input type="date" className="field mt-1" value={to} onChange={(event) => setTo(event.target.value)} />
        </label>
        <button type="button" className="btn" disabled={busy || !from || !to} onClick={() => call("GET", undefined, { from, to })}>
          {busy ? "Lendo…" : "Atualizar prévia"}
        </button>
        {data ? (
          <p className="pb-2 text-sm text-mute">
            {data.leads} {data.leads === 1 ? "negócio criado" : "negócios criados"} no período
          </p>
        ) : null}
      </div>

      {data ? (
        <>
          <div className="space-y-3">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <h3 className="text-lg font-semibold">De-para</h3>
              {hidden > 0 || showAll ? (
                <button type="button" className="text-sm text-mute underline-offset-2 hover:underline" onClick={() => setShowAll(!showAll)}>
                  {showAll ? "Esconder marcações sem lead no período" : `Mostrar mais ${hidden} sem lead no período`}
                </button>
              ) : null}
            </div>
            {visible.length ? (
              <div className="overflow-x-auto rounded-lg border border-line">
                <table className="w-full min-w-[640px] text-sm">
                  <thead className="bg-[#f7f3ea] text-left text-xs uppercase tracking-wide text-mute">
                    <tr>
                      <th className="px-3 py-2">No Kommo</th>
                      <th className="px-3 py-2">Leads no período</th>
                      <th className="px-3 py-2">Vira na dashboard</th>
                    </tr>
                  </thead>
                  <tbody>
                    {visible.map((item) => {
                      const id = ruleId(item.source, item.key);
                      const value = draft[id] || "";
                      const suggested = !item.categoryId && item.suggestion && value === item.suggestion;
                      return (
                        <tr key={id} className="border-t border-line">
                          <td className="px-3 py-2">
                            <span className="mr-2 rounded bg-paper px-1.5 py-0.5 text-[11px] font-semibold uppercase tracking-wide text-mute">
                              {SOURCE_LABEL[item.source]}
                            </span>
                            <span className="font-medium">{item.label}</span>
                            {item.detail ? <span className="text-mute"> · {item.detail}</span> : null}
                          </td>
                          <td className="px-3 py-2">{item.count}</td>
                          <td className="px-3 py-2">
                            <select
                              aria-label={`Motivo para ${SOURCE_LABEL[item.source]} ${item.label}`}
                              className="field"
                              value={value}
                              onChange={(event) => setDraft({ ...draft, [id]: event.target.value })}
                            >
                              <option value="">Sem regra</option>
                              <option value={IGNORE}>Ignorar (não conta em dia nenhum)</option>
                              {groups.map(([group, categories]) => (
                                <optgroup key={group} label={GROUP_META[group].label}>
                                  {categories.map((category) => (
                                    <option key={category.id} value={category.id}>
                                      {category.label}
                                    </option>
                                  ))}
                                </optgroup>
                              ))}
                            </select>
                            {suggested ? <span className="ml-2 text-xs text-brass">sugestão pelo nome</span> : null}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            ) : (
              <p className="text-sm text-mute">
                Nenhuma marcação no período. Rode &quot;Trazer histórico&quot; para a leitura guardar motivo de perda, tags e campos.
              </p>
            )}
          </div>

          <div className="grid gap-4 md:grid-cols-2">
            <fieldset className="space-y-2">
              <legend className="text-sm font-semibold">Funis considerados</legend>
              <p className="text-xs text-mute">Sem nenhum marcado, todos os funis entram.</p>
              <div className="flex flex-wrap gap-2">
                {data.pipelines.map((pipeline) => {
                  const on = pipelineIds.includes(pipeline.id);
                  return (
                    <button
                      key={pipeline.id}
                      type="button"
                      className={`chip ${on ? "chip-on" : ""}`}
                      aria-pressed={on}
                      onClick={() =>
                        setPipelineIds(on ? pipelineIds.filter((id) => id !== pipeline.id) : [...pipelineIds, pipeline.id])
                      }
                    >
                      {pipeline.name}
                    </button>
                  );
                })}
              </div>
            </fieldset>
            <fieldset className="space-y-2">
              <legend className="text-sm font-semibold">Todo dia, sozinho</legend>
              <label className="flex items-center gap-2 text-sm">
                <input type="checkbox" checked={auto} onChange={(event) => setAuto(event.target.checked)} />
                Montar os dias na atualização das 8h
              </label>
              <label className="block text-sm">
                A partir de
                <input type="date" className="field mt-1" value={startDay} onChange={(event) => setStartDay(event.target.value)} />
              </label>
              <p className="text-xs text-mute">
                A rodada cria o dia anterior e refaz os dias que o Kommo montou desde esta data, porque o negócio muda de etapa
                depois. Dia editado à mão fica como está.
              </p>
            </fieldset>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <button type="button" className="btn btn-primary" disabled={busy || !dirty} onClick={save}>
              Salvar de-para
            </button>
            {dirty ? <p className="text-sm text-brass">Há mudanças não salvas. A prévia abaixo usa o de-para salvo.</p> : null}
          </div>

          <div className="space-y-3">
            <h3 className="text-lg font-semibold">Prévia dos dias</h3>
            {data.plan.length ? (
              <div className="overflow-x-auto rounded-lg border border-line">
                <table className="w-full min-w-[720px] text-sm">
                  <thead className="bg-[#f7f3ea] text-left text-xs uppercase tracking-wide text-mute">
                    <tr>
                      <th className="w-10 px-3 py-2" />
                      <th className="px-3 py-2">Dia</th>
                      <th className="px-3 py-2">Leads</th>
                      <th className="px-3 py-2">Motivos pelo Kommo</th>
                      <th className="px-3 py-2">Pendentes</th>
                      <th className="px-3 py-2">Ignorados</th>
                      <th className="px-3 py-2">Situação</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.plan.map((item) => {
                      const parts = Object.entries(item.kommo.counts)
                        .sort((a, b) => b[1] - a[1])
                        .map(([id, value]) => `${labels.get(id) || id} ${value}`);
                      const expanded = open === item.date;
                      return (
                        <Fragment key={item.date}>
                          <tr className="border-t border-line">
                            <td className="px-3 py-2">
                              <input
                                type="checkbox"
                                aria-label={`Usar ${formatDate(item.date)}`}
                                disabled={item.status === "igual"}
                                checked={selected.has(item.date) && item.status !== "igual"}
                                onChange={() => toggle(item.date)}
                              />
                            </td>
                            <td className="whitespace-nowrap px-3 py-2 font-medium">
                              <button
                                type="button"
                                className="underline-offset-2 hover:underline"
                                aria-expanded={expanded}
                                onClick={() => setOpen(expanded ? null : item.date)}
                              >
                                {expanded ? "▾" : "▸"} {formatDate(item.date)}
                              </button>
                            </td>
                            <td className="px-3 py-2">{item.kommo.total}</td>
                            <td className="px-3 py-2">{parts.join(" · ") || "—"}</td>
                            <td className="px-3 py-2">{item.kommo.pending || "—"}</td>
                            <td className="px-3 py-2">{item.kommo.ignored || "—"}</td>
                            <td className="px-3 py-2">
                              <span className={`rounded px-2 py-0.5 text-xs font-semibold ${STATUS_CLASS[item.status]}`}>
                                {STATUS_TEXT[item.status]}
                              </span>
                            </td>
                          </tr>
                          {expanded ? (
                            <tr className="bg-paper/60">
                              <td />
                              <td colSpan={6} className="px-3 py-3">
                                <ul className="space-y-1.5">
                                  {item.kommo.leads.map((lead) => (
                                    <li key={lead.id} className="flex flex-wrap items-baseline gap-x-2">
                                      {data.kommoBase ? (
                                        <a
                                          href={`${data.kommoBase}/leads/detail/${lead.id}`}
                                          target="_blank"
                                          rel="noreferrer"
                                          className="font-medium underline-offset-2 hover:underline"
                                        >
                                          {lead.name}
                                        </a>
                                      ) : (
                                        <span className="font-medium">{lead.name}</span>
                                      )}
                                      <span
                                        className={`rounded px-1.5 py-0.5 text-xs font-semibold ${
                                          lead.result === IGNORE
                                            ? "bg-paper text-mute line-through"
                                            : lead.result
                                              ? "bg-pineSoft text-pine"
                                              : "bg-brassSoft text-brass"
                                        }`}
                                      >
                                        {resultLabel(lead)}
                                      </span>
                                      <span className="text-xs text-mute">
                                        {lead.via
                                          ? `por ${SOURCE_LABEL[lead.via.source].toLowerCase()} "${lead.via.label}"`
                                          : "nenhuma regra bateu"}
                                        {otherMarks(lead).length
                                          ? ` · também tem: ${otherMarks(lead)
                                              .map((mark) => `${SOURCE_LABEL[mark.source].toLowerCase()} "${mark.label}"`)
                                              .join(", ")}`
                                          : ""}
                                      </span>
                                    </li>
                                  ))}
                                </ul>
                              </td>
                            </tr>
                          ) : null}
                        </Fragment>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            ) : (
              <p className="text-sm text-mute">Nenhum negócio criado no período.</p>
            )}
            <button type="button" className="btn btn-primary" disabled={busy || dirty || !writable.length} onClick={create}>
              {writable.length
                ? `Lançar ${writable.length} ${writable.length === 1 ? "dia" : "dias"} em Leads diários`
                : "Nada para lançar"}
            </button>
          </div>
        </>
      ) : null}

      <div className="space-y-3 border-t border-line pt-5">
        <h3 className="text-lg font-semibold">Remover dias lançados</h3>
        <p className="max-w-3xl text-sm text-mute">
          Tira os dias do período de Leads diários. Um dia removido não volta sozinho na rodada das 8h: para trazê-lo de novo,
          marque o dia na prévia e lance.
        </p>
        <div className="flex flex-wrap items-end gap-3">
          <label className="text-sm">
            De
            <input
              type="date"
              className="field mt-1"
              value={removeFrom}
              onChange={(event) => {
                setRemoveFrom(event.target.value);
                setRemoval(null);
              }}
            />
          </label>
          <label className="text-sm">
            Até
            <input
              type="date"
              className="field mt-1"
              value={removeTo}
              onChange={(event) => {
                setRemoveTo(event.target.value);
                setRemoval(null);
              }}
            />
          </label>
          <label className="flex items-center gap-2 pb-2 text-sm">
            <input
              type="checkbox"
              checked={removeManual}
              onChange={(event) => {
                setRemoveManual(event.target.checked);
                setRemoval(null);
              }}
            />
            Incluir dias editados à mão
          </label>
          <button type="button" className="btn" disabled={busy || !removeFrom || !removeTo} onClick={() => remove(true)}>
            Ver dias que saem
          </button>
        </div>
        {removal ? (
          <div className="space-y-2 rounded-lg border border-line p-3 text-sm">
            {removal.days.length ? (
              <p>
                {removal.days.length} {removal.days.length === 1 ? "dia sai" : "dias saem"}: {removal.days.map(formatDate).join(", ")}.
              </p>
            ) : (
              <p>Nenhum dia para remover no período.</p>
            )}
            {!removeManual && removal.manual ? (
              <p className="text-mute">
                {removal.manual} {removal.manual === 1 ? "dia editado à mão fica" : "dias editados à mão ficam"}. Marque &quot;Incluir dias
                editados à mão&quot; para tirar também.
              </p>
            ) : null}
            {removal.days.length ? (
              <button
                type="button"
                className="btn border-wine text-wine"
                disabled={busy}
                onClick={() => {
                  if (window.confirm(`Remover ${removal.days.length} ${removal.days.length === 1 ? "dia" : "dias"} de Leads diários?`)) {
                    void remove(false);
                  }
                }}
              >
                Remover {removal.days.length} {removal.days.length === 1 ? "dia" : "dias"}
              </button>
            ) : null}
          </div>
        ) : null}
      </div>
    </section>
  );
}

import assert from "node:assert/strict";
import { BUILTIN_CATEGORIES } from "../categories";
import { leadsUrl } from "./client";
import {
  IGNORE,
  buildCatalog,
  buildDays,
  classifyLead,
  daySummary,
  planDays,
  rulesMap,
  saoPauloDay,
  statusKey,
  suggestCategory,
  type DailyLead,
  type DayRule,
  type ExistingDay,
  type StatusInfo,
} from "./dailyLeads";
import { cleanConfig } from "./dailyLeadsDb";
import { leadMarks, toLeadWrite } from "./sync";

const categories = BUILTIN_CATEGORIES;

// A leitura pede o motivo de perda e guarda só campos de lista.
assert.match(leadsUrl("conta"), /with=loss_reason/);
assert.match(leadsUrl("conta", { deleted: true }), /with=only_deleted/);
const marks = leadMarks({
  id: 1,
  loss_reason_id: 77,
  custom_fields_values: [
    { field_id: 10, field_name: "Origem do contato", field_type: "select", values: [{ value: "Currículo", enum_id: 3 }] },
    { field_id: 11, field_name: "Observação", field_type: "textarea", values: [{ value: "ligar depois" }] },
    { field_id: 12, field_name: "Telefone extra", field_type: "text", values: [{ value: "11999990000" }] },
  ],
  _embedded: { tags: [{ name: "engano" }, { name: " engano " }, { name: "" }], loss_reason: [{ id: 77, name: "Comprado do concorrente" }] },
});
assert.deepEqual(marks, {
  lossReasonId: 77,
  lossReason: "Comprado do concorrente",
  tags: ["engano"],
  fields: [{ id: 10, name: "Origem do contato", value: "Currículo" }],
});
const deletedWrite = toLeadWrite({ id: 9 }, { accountId: 1, subdomain: "conta", kinds: new Map(), syncedAt: "x", deleted: true });
assert.equal(deletedWrite?.marks, undefined);

// O dia é o de São Paulo: 01h UTC de 11/11 ainda é 10/11.
assert.equal(saoPauloDay("2026-11-11T01:00:00Z"), "2026-11-10");
assert.equal(saoPauloDay("2026-11-11T03:00:00Z"), "2026-11-11");

const statuses: StatusInfo[] = [
  { pipelineId: 1, id: 100, name: "Contato inicial", pipelineName: "Vendas", kind: "open" },
  { pipelineId: 1, id: 142, name: "Venda ganha", pipelineName: "Vendas", kind: "won" },
  { pipelineId: 1, id: 143, name: "Venda perdida", pipelineName: "Vendas", kind: "lost" },
  { pipelineId: 2, id: 200, name: "Currículos", pipelineName: "RH", kind: "open" },
];
const statusById = new Map(statuses.map((status) => [statusKey(status.pipelineId, status.id), status]));

function lead(partial: Partial<DailyLead> & Pick<DailyLead, "id" | "createdAt">): DailyLead {
  return { pipelineId: 1, statusId: 100, lossReasonId: null, lossReason: "", tags: [], fields: [], ...partial };
}

const rules: DayRule[] = [
  { source: "status", key: "1:142", label: "Venda ganha", categoryId: "comprou" },
  { source: "status", key: "1:143", label: "Venda perdida", categoryId: "outros" },
  { source: "loss_reason", key: "77", label: "Comprado do concorrente", categoryId: "concorrente" },
  { source: "tag", key: "engano", label: "engano", categoryId: "engano" },
  { source: "field", key: "10:curriculo", label: "Origem do contato: Currículo", categoryId: "curriculo" },
  { source: "status", key: "2:200", label: "Currículos", categoryId: "curriculo" },
  { source: "tag", key: "fantasma", label: "fantasma", categoryId: "motivo_apagado" },
];
const map = rulesMap(rules, categories);
assert.equal(map.size, 6, "regra para motivo que não existe mais é ignorada");

// Precedência: motivo de perda > campo > tag > etapa.
assert.equal(classifyLead(lead({ id: 1, createdAt: "", statusId: 143, lossReasonId: 77, tags: ["engano"] }), map, statusById), "concorrente");
assert.equal(
  classifyLead(lead({ id: 2, createdAt: "", tags: ["Engano"], fields: [{ id: 10, name: "Origem", value: "Currículo" }] }), map, statusById),
  "curriculo",
);
assert.equal(classifyLead(lead({ id: 3, createdAt: "", statusId: 143, tags: ["ENGANO"] }), map, statusById), "engano");
assert.equal(classifyLead(lead({ id: 4, createdAt: "", statusId: 142 }), map, statusById), "comprou");
assert.equal(classifyLead(lead({ id: 5, createdAt: "" }), map, statusById), null);

const leads: DailyLead[] = [
  lead({ id: 10, createdAt: "2026-11-10T12:00:00Z", tags: ["engano"] }),
  lead({ id: 11, createdAt: "2026-11-10T13:00:00Z", tags: ["engano"] }),
  lead({ id: 12, createdAt: "2026-11-10T14:00:00Z", fields: [{ id: 10, name: "Origem do contato", value: "Currículo" }] }),
  lead({ id: 13, createdAt: "2026-11-11T02:30:00Z", statusId: 142 }),
  lead({ id: 14, createdAt: "2026-11-10T15:00:00Z" }),
  lead({ id: 15, createdAt: "2026-11-10T16:00:00Z", pipelineId: 2, statusId: 200 }),
  lead({ id: 16, createdAt: "2026-11-12T12:00:00Z", tags: ["engano"] }),
  lead({ id: 17, createdAt: "2026-11-09T12:00:00Z", tags: ["engano"] }),
];
const settings = { auto: false, startDay: null, pipelineIds: [] as number[] };
const built = buildDays({ leads, rules: map, statuses: statusById, settings, from: "2026-11-10", to: "2026-11-11" });
assert.deepEqual(
  built.map(({ leads: _leads, ...day }) => day),
  [{ date: "2026-11-10", counts: { engano: 2, curriculo: 2, comprou: 1 }, pending: 1, total: 6, ignored: 0 }],
);
assert.equal(built[0].leads.length, 6);
const viaField = built[0].leads.find((item) => item.id === 12);
assert.equal(viaField?.via?.source, "field");
assert.equal(viaField?.result, "curriculo");
const onlySales = buildDays({
  leads,
  rules: map,
  statuses: statusById,
  settings: { ...settings, pipelineIds: [1] },
  from: "2026-11-10",
  to: "2026-11-12",
});
assert.deepEqual(
  onlySales.map((day) => [day.date, day.total, day.counts.curriculo || 0]),
  [
    ["2026-11-10", 5, 1],
    ["2026-11-12", 1, 0],
  ],
);
assert.equal(daySummary(built[0], categories), "Kommo: 6 leads · Comprou 1, Currículo (busca de emprego) 2, Engano 2 · 1 sem classificação.");

// Prévia: dia novo, igual, atualizado e editado à mão.
const plan = planDays(
  [
    { date: "2026-11-01", counts: { engano: 1 }, pending: 0, total: 1, ignored: 0, leads: [] },
    { date: "2026-11-02", counts: { engano: 1 }, pending: 0, total: 1, ignored: 0, leads: [] },
    { date: "2026-11-03", counts: { engano: 2 }, pending: 0, total: 2, ignored: 0, leads: [] },
    { date: "2026-11-04", counts: { engano: 2 }, pending: 1, total: 3, ignored: 0, leads: [] },
  ],
  new Map<string, ExistingDay>([
    ["2026-11-02", { counts: { engano: 1, curriculo: 0 }, pendingCount: 0, source: "manual" }],
    ["2026-11-03", { counts: { engano: 1 }, pendingCount: 0, source: "kommo" }],
    ["2026-11-04", { counts: { engano: 2 }, pendingCount: 0, source: "manual" }],
  ]),
);
assert.deepEqual(
  plan.map((item) => item.status),
  ["novo", "igual", "atualizar", "manual"],
);

// Caso real: no Kommo, "Cards de leads" é um motivo de perda só para guardar o card.
// Sem regra, o negócio caía na tag "Curriculo" (um currículo a mais) ou ficava pendente.
const motivo = { id: 900, name: "Motivo dos leads de venda perdidos" };
const realLeads: DailyLead[] = [
  lead({ id: 1, createdAt: "2026-11-14T12:00:00Z", fields: [{ ...motivo, value: "Currículo (busca de emprego)" }], tags: ["Curriculo"] }),
  lead({ id: 2, createdAt: "2026-11-14T12:10:00Z", fields: [{ ...motivo, value: "Currículo (busca de emprego)" }] }),
  lead({ id: 3, createdAt: "2026-11-14T12:20:00Z", fields: [{ ...motivo, value: "Currículo (busca de emprego)" }] }),
  lead({ id: 4, createdAt: "2026-11-14T12:30:00Z", fields: [{ ...motivo, value: "Cards de leads" }], tags: ["Curriculo"] }),
  lead({ id: 5, createdAt: "2026-11-14T12:40:00Z", fields: [{ ...motivo, value: "Cards de leads" }] }),
  lead({ id: 6, createdAt: "2026-11-14T12:50:00Z", fields: [{ ...motivo, value: "Engano" }] }),
];
const realRules: DayRule[] = [
  { source: "field", key: "900:curriculo (busca de emprego)", label: "Currículo", categoryId: "curriculo" },
  { source: "field", key: "900:engano", label: "Engano", categoryId: "engano" },
  { source: "tag", key: "curriculo", label: "Curriculo", categoryId: "curriculo" },
];
const period = { statuses: statusById, settings, from: "2026-11-14", to: "2026-11-14" };
const before = buildDays({ leads: realLeads, rules: rulesMap(realRules, categories), ...period })[0];
assert.deepEqual([before.counts.curriculo, before.pending, before.total], [4, 1, 6], "reproduz o erro: 1 currículo a mais e 1 pendente");
const fixedRules = [...realRules, { source: "field" as const, key: "900:cards de leads", label: "Cards de leads", categoryId: IGNORE }];
const after = buildDays({ leads: realLeads, rules: rulesMap(fixedRules, categories), ...period })[0];
assert.deepEqual(
  [after.counts.curriculo, after.counts.engano, after.pending, after.total, after.ignored],
  [3, 1, 0, 4, 2],
  "com Ignorar: 3 currículos, nenhum pendente e os cards fora",
);
assert.equal(after.leads.find((item) => item.id === 4)?.result, IGNORE);
assert.match(daySummary(after, categories), /2 ignorados/);
// Ignorar vence até o motivo de perda.
assert.equal(
  classifyLead(lead({ id: 7, createdAt: "", lossReasonId: 77, tags: ["cards"] }), rulesMap([...rules, { source: "tag", key: "cards", label: "cards", categoryId: IGNORE }], categories), statusById),
  IGNORE,
);
// Dia só com cards ignorados não vira lançamento, a não ser que o Kommo já tenha montado esse dia.
const onlyCards = buildDays({ leads: realLeads.slice(4, 5), rules: rulesMap(fixedRules, categories), ...period });
assert.equal(planDays(onlyCards, new Map()).length, 0);
const zeroed = planDays(onlyCards, new Map<string, ExistingDay>([["2026-11-14", { counts: {}, pendingCount: 1, source: "kommo" }]]));
assert.deepEqual(zeroed.map((item) => [item.status, item.kommo.total, item.kommo.pending]), [["atualizar", 0, 0]]);
// Dia removido aparece como removido e não como novo.
assert.equal(planDays([after], new Map(), new Set(["2026-11-14"]))[0].status, "removido");
assert.equal(planDays([after], new Map([["2026-11-14", { counts: {}, pendingCount: 0, source: "kommo" }]]), new Set(["2026-11-14"]))[0].status, "atualizar");

// Sugestão pelo nome e etapa ganha vira "Comprou".
assert.equal(suggestCategory({ source: "tag", key: "curriculo", label: "Currículo" }, categories), "curriculo");
assert.equal(suggestCategory({ source: "loss_reason", key: "1", label: "Orçamento insuficiente" }, categories), "orcamento_insuficiente");
assert.equal(suggestCategory({ source: "field", key: "10:engano", label: "Motivo: Engano" }, categories), "engano");
assert.equal(suggestCategory({ source: "status", key: "1:142", label: "Fechado" }, categories, "won"), "comprou");
assert.equal(suggestCategory({ source: "tag", key: "vip", label: "VIP" }, categories), null);

const catalog = buildCatalog({ leads, statuses, rules: rules.slice(0, 2), categories, settings });
const engano = catalog.find((item) => item.source === "tag" && item.key === "engano");
assert.equal(engano?.count, 4);
assert.equal(engano?.categoryId, null);
assert.equal(engano?.suggestion, "engano");
const won = catalog.find((item) => item.source === "status" && item.key === "1:142");
assert.equal(won?.categoryId, "comprou");
assert.equal(won?.detail, "Vendas");
assert.equal(catalog[0].source, "field", "campo vem antes de tag e etapa quando não há motivo de perda");

// Configuração enviada pela tela.
assert.equal(cleanConfig({ settings: { auto: true } }), "Escolha a partir de que dia o Kommo monta os lançamentos.");
assert.equal(cleanConfig({ settings: { startDay: "10/11/2026" } }), "A data de início está inválida.");
const cleaned = cleanConfig({
  rules: [
    { source: "tag", key: "engano", label: "engano", categoryId: "engano" },
    { source: "tag", key: "engano", label: "duplicada", categoryId: "outros" },
    { source: "pipeline", key: "1", categoryId: "engano" },
    { source: "status", key: "1:142", categoryId: "" },
  ],
  settings: { auto: true, startDay: "2026-11-01", pipelineIds: [1, "2", 1, -3, "x"] },
});
const withIgnore = cleanConfig({ rules: [{ source: "field", key: "900:cards de leads", label: "Cards", categoryId: IGNORE }] });
assert.equal(typeof withIgnore === "object" && withIgnore.rules[0].categoryId, IGNORE);
assert.deepEqual(cleaned, {
  rules: [{ source: "tag", key: "engano", label: "engano", categoryId: "engano" }],
  settings: { auto: true, startDay: "2026-11-01", pipelineIds: [1, 2] },
});

console.log("dailyLeads ok");

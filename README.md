# Leads do dia a dia

Dashboard para lançar, filtrar e acompanhar os leads da planilha `relatorio-leads.xlsx`. Os totais seguem a mesma conta da aba Dashboard: interessados, compras, sem retorno, perdidos, leads em análise e taxa de interesse.

O histórico da planilha entra no banco na primeira execução do SQL (23/06/2026 a 01/10/2026). Dali em diante cada dia novo é lançado na dashboard e salvo no Supabase.

## Quem vê e quem edita

Qualquer visitante vê o painel, os filtros e os lançamentos. Só uma conta logada pode adicionar, editar ou apagar. O telefone da lista em análise também fica só para quem entrou.

O painel compara o período escolhido com o intervalo anterior da mesma duração e aponta dias úteis sem lançamento. A aba Histórico mostra quem alterou cada célula, dia ou motivo.

Quem está logado também abre o botão Orçamentos: pesquisa caixas pela medida em milímetros ou centímetros, cadastra uma medida na mão e importa um txt com quantidade e valor unitário. O catálogo baixa em PDF já em centímetros, com os preços ou só com as medidas. Em PDF de um txt, o texto colado vira um orçamento baixável e não entra na lista. Corte e vinco entra no mesmo painel e nos mesmos PDFs, numa seção separada das caixas comuns. O nome, o WhatsApp e a validade preenchidos no painel saem nos arquivos.

O histórico mostra o e-mail de quem alterou só para quem está logado. O visitante vê “equipe”.

Se o `schema.sql` antigo já foi executado, rode `supabase/leitura-publica.sql`, `supabase/historico-e-telefones.sql`, `supabase/orcamentos.sql`, `supabase/catalogo-identidade.sql` e `supabase/corte-vinco.sql` no SQL Editor.

## Rodar localmente

```bash
npm install
cp .env.example .env.local
npm test
npm run dev
```

Preencha `.env.local` com a URL e a chave anon do projeto.

## Ligar o Supabase

1. Crie um projeto em [supabase.com](https://supabase.com).
2. Abra o SQL Editor e execute `supabase/schema.sql`.
3. Em Authentication → Users, crie o primeiro e-mail e senha. Desative "Confirm email" se quiser entrar sem esperar o e-mail.
4. Depois da primeira conta, desative novas inscrições em Authentication → Sign In / Providers. A consulta continua pública; a inscrição nova é que deixa de existir.
5. Em Authentication → URL Configuration, coloque o endereço local (`http://localhost:3000`) e, depois, o endereço da Vercel.

## Publicar na Vercel

1. Importe o repositório em [vercel.com/new](https://vercel.com/new).
2. Adicione as variáveis `NEXT_PUBLIC_SUPABASE_URL` e `NEXT_PUBLIC_SUPABASE_ANON_KEY`.
3. Confirme o deploy e inclua a URL publicada nas URLs permitidas do Supabase.

## Comercial Kommo

A rota `/kommo` é uma segunda dashboard. Ela lê negócios, funis e usuários da API do Kommo e guarda tudo em tabelas próprias. Comercial e Vendas abrem sem login. Configurações e Importações continuam exigindo a conta. A tela de leads diários, os orçamentos e o histórico continuam como estão.

1. No Kommo, crie uma integração com token de longa duração e permissão para leads, funis e usuários. O subdomínio é o trecho antes de `.kommo.com`.
2. No SQL Editor do Supabase, execute `supabase/kommo.sql` depois do schema atual. Esse arquivo não altera as tabelas dos lançamentos.
3. Na Vercel, além das chaves públicas, preencha `KOMMO_SUBDOMAIN`, `KOMMO_ACCESS_TOKEN`, `SUPABASE_SERVICE_ROLE_KEY` e `CRON_SECRET`. Faça um novo deploy depois de salvar.
4. Entre no site, abra Comercial Kommo e, em Configurações, clique em Trazer histórico. A leitura diária das 8h (horário de São Paulo) só passa a valer depois dessa primeira importação e com a chave service role presente.
5. Execute `supabase/kommo-relatorios.sql` para os indicadores e a auditoria de vendas serem calculados no banco. Sem esse arquivo, a tela continua correta e avisa que ainda percorre todos os negócios.
6. Execute `supabase/kommo-leitura-publica.sql` para Comercial e Vendas abrirem sem login.
7. Execute `supabase/v4-vendas.sql` e use Importações para trazer a planilha. Se o comercial mostrar que a consulta está desatualizada, execute `supabase/kommo-relatorios.sql` de novo. Recompra é o número da compra maior que 1. A receita consolidada soma os negócios ganhos do Kommo com as recompras que ninguém marcou como já registradas no CRM. Uma planilha nova substitui a anterior. O mesmo arquivo, se já estiver ativo, não é somado de novo.
8. Execute `supabase/v4-vinculos-recompras.sql` para vincular vendas ao lead do cliente no Kommo e lançar recompras à mão, em Vendas. Se rodar `supabase/v4-vendas.sql` de novo, rode este arquivo depois. A primeira compra é vinculada ao negócio ganho, e as próximas compras do mesmo cliente podem ir junto para o mesmo lead, até a próxima "1ª compra" do cliente. Recompra vinculada ao lead continua somando na receita. Só sai da soma a venda marcada como "o Kommo já conta o valor", e cada negócio só pode ter uma venda assim. Um lead não pode ser usado por dois clientes. A recompra manual fica fora das planilhas: uma importação nova não a apaga, e a prévia avisa quando a planilha traz a mesma recompra. Os vínculos da planilha ativa passam para a nova quando data, cliente, valor e número da compra se repetem.
9. Execute `supabase/leads-diarios-kommo.sql` e clique em Trazer histórico de novo, para a leitura guardar o motivo de perda, as tags e os campos de lista de cada negócio. Em Configurações, na seção Leads diários pelo Kommo, escolha qual motivo da dashboard cada marcação vira (o nome parecido já vem sugerido), salve o de-para e lance os dias da prévia. Cada negócio criado no dia, no horário de São Paulo, é um lead daquele dia. Vale a primeira regra que bate: motivo de perda, campo, tag e etapa. O negócio sem regra entra como pendente de classificação. Marcando "Montar os dias na atualização das 8h", a leitura diária cria o dia anterior e refaz os dias que o Kommo montou desde a data escolhida. O dia editado à mão em Leads diários perde o selo Kommo e só é trocado quando alguém marca o dia na prévia e confirma.
10. Execute `supabase/leads-diarios-kommo-ajustes.sql`. No de-para aparece a opção "Ignorar": o negócio com essa marcação (por exemplo "Cards de leads") não conta em dia nenhum, nem como pendente, mesmo que tenha outra tag ou motivo. Clique no dia da prévia para ver cada negócio, o motivo que recebeu e a marcação que decidiu. Em "Remover dias lançados", escolha um período para tirar os dias de Leads diários (os editados à mão só saem se você marcar). Dia removido, por essa tela ou pelo botão Excluir do dia, não volta na rodada das 8h; para trazê-lo de novo, marque o dia na prévia e lance.

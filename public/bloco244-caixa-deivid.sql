-- ============================================================================
-- BLOCO 244 — CAIXA DO DEIVID: TUDO QUE FALTAVA, EM UM SO SCRIPT
-- Rodar no SQL Editor do Supabase de PRODUCAO. IDEMPOTENTE: pode rodar mais
-- de uma vez sem duplicar nada e sem quebrar.
--
-- DIAGNOSTICO REAL (28/11/2026, conferido coluna a coluna contra o banco de
-- producao via PostgREST) — o caixa do Deivid esta morto na producao por SQL
-- que nunca foi rodado la:
--   1) A TRIGGER que alimenta o caixa (SQL 165/166/167) NAO ESTA ATIVA no
--      banco real. Prova: caixa_pagamentos com 0 linhas, mas ha vendas a vista
--      PAGO do Deivid nos ultimos dias (26/11 PIX R$ 718,94 + DINHEIRO R$ 62,10).
--      Sem a trigger NADA entra no caixa e as telas mostram R$ 0,00 pra sempre.
--   2) A tabela de repasses ao Deivid (SQL 232) NAO EXISTE (404) — o botao
--      "+ PAGAR" do caixa nao grava.
--   3) A coluna recibo_numero do fechamento do caixa (SQL 234) NAO EXISTE —
--      o recibo de entrega usa numero derivado do id (nao e a sequencia oficial).
--
-- ORDEM (rode o script inteiro, de cima a baixo):
--   PARTE 1 — TRIGGER DO CAIXA v3 (alimenta o caixa sozinha)
--   PARTE 2 — TRIGGER DE BAIXA DO BOLETO (a prazo sai so quando pago)
--   PARTE 3 — BACKFILL: a vista PAGO + boletos a prazo desde 13/11
--   PARTE 4 — TABELA DE REPASSES AO DEIVID (+ PAGAR com recibo numerado)
--   PARTE 5 — RECIBO DE ENTREGA numerado (recibo_numero sequencial)
--   PARTE 6 — COMISSAO DO DEIVID desligada (regra 118; backup + limpeza)
--   PARTE 7 — CONFERENCIA (queries comentadas)
-- Fontes: blocos 167 / 217 / 232 / 234 (reunidos aqui byte a byte, sem alteracao
-- de logica — o fix do backup do 217 e o unico ajuste: if not exists).
-- ============================================================================
-- ============================================================================
-- PARTE 1 — TRIGGER DO CAIXA v3 (origem: SQL 217, PARTE B)
-- ============================================================================
-- ============================================================================
-- (lógica intacta do SQL 217: grava à vista PAGO + boleto a prazo do Deivid)
-- (mesma regra do SQL 166/167 — recriada aqui para GARANTIR que está ativa)
-- ============================================================================

create or replace function public.trg_caixa_david_sales()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_vendedor text;
  v_cliente  text;
  v_metodo   text;
  v_valor    numeric(12,2);
  v_det      text;
begin
  -- Vendedor da venda (à prova de renome: casa por ID fixo OU nome david/deivid)
  select nome into v_vendedor from app_users where id::text = new.vendedor_id::text;
  if coalesce(new.vendedor_id::text, '') <> '7c989927-a148-479c-bf00-11f35bfa66b0'
     and coalesce(v_vendedor, '') !~* '^\s*(david|deivid)' then
    return null;
  end if;

  select nome_fantasia into v_cliente from clients where id::text = new.client_id::text;
  v_metodo := upper(coalesce(new.metodo_pagamento, ''));

  -- 1) À VISTA recebido (dinheiro/pix/depósito PAGO)
  if v_metodo in ('DINHEIRO','PIX','DEPOSITO') and upper(coalesce(new.status_pagamento,'')) = 'PAGO' then
    v_valor := coalesce(nullif(new.valor_pago, 0), new.valor_total, 0);
    if v_valor > 0 then
      v_det := 'Venda à vista ' || lower(v_metodo) || ' — automático (trigger)';
      -- Idempotência: venda+método+valor já no caixa (qualquer estado) não duplica
      if not exists (
        select 1 from caixa_pagamentos c
        where c.sale_id = new.id::text
          and c.metodo = v_metodo
          and c.valor = v_valor
      ) then
        insert into caixa_pagamentos
          (origem, metodo, valor, sale_id, cliente, vendedor, detalhe, usuario_nome)
        values
          ('VENDA', v_metodo, v_valor, new.id::text, v_cliente, v_vendedor, v_det, 'AUTOMATICO (trigger)');
      end if;
    end if;
  end if;

  -- 2) A PRAZO = BOLETO entra no caixa como pendente (sai quando pago — 167)
  if v_metodo = 'A_PRAZO' then
    v_valor := coalesce(new.valor_total, 0);
    if v_valor > 0 then
      v_det := 'Boleto gerado na venda (a prazo)'
               || case when new.data_vencimento is not null
                       then ' — venc. ' || to_char(new.data_vencimento, 'DD/MM/YYYY')
                       else '' end;
      if not exists (
        select 1 from caixa_pagamentos c
        where c.sale_id = new.id::text
          and c.metodo = 'BOLETO'
          and c.valor = v_valor
      ) then
        insert into caixa_pagamentos
          (origem, metodo, valor, sale_id, cliente, vendedor, detalhe, usuario_nome)
        values
          ('VENDA', 'BOLETO', v_valor, new.id::text, v_cliente, v_vendedor, v_det, 'AUTOMATICO (trigger)');
      end if;
    end if;
  end if;

  return null; -- AFTER trigger
end;
$$;

drop trigger if exists trg_caixa_david_sales on public.sales;
create trigger trg_caixa_david_sales
  after insert or update on public.sales
  for each row execute function public.trg_caixa_david_sales();

-- ============================================================================
-- PARTE 2 — TRIGGER DE BAIXA DO BOLETO + coluna pago_em (origem: SQL 167, A/B/E)
-- ============================================================================
-- ---------------------------------------------------------------------------
-- A) COLUNA pago_em — null = boleto pendente; preenchida = pagamento ocorreu
-- ---------------------------------------------------------------------------
alter table caixa_pagamentos
  add column if not exists pago_em timestamptz;

comment on column caixa_pagamentos.pago_em is
  'BLOCO 167: baixa do boleto (a prazo) — null = pendente no caixa aberto; preenchida quando o pagamento a prazo ocorreu (webhook Inter/sync/recebimento).';

-- ---------------------------------------------------------------------------
-- B) TRIGGER DE BAIXA — venda virou PAGO => boleto sai do caixa aberto
-- ---------------------------------------------------------------------------
create or replace function trg_baixa_boleto_caixa()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  -- 1) Transição para PAGO (qualquer caminho: webhook Inter, boletos-sync,
  --    recebimento manual, comprovante do portal) => baixa o BOLETO pendente
  --    do caixa aberto (pago_em preenchido = "zerou" da conferência).
  if new.status_pagamento = 'PAGO'
     and old.status_pagamento is distinct from 'PAGO' then
    update caixa_pagamentos
       set pago_em = now(),
           detalhe = coalesce(detalhe, '')
                     || case when detalhe is null or detalhe = '' then '' else ' | ' end
                     || 'Boleto PAGO — baixa automatica (pagamento a prazo confirmado)'
     where sale_id = new.id::text
       and metodo = 'BOLETO'
       and fechamento_id is null
       and pago_em is null;
  end if;

  -- 2) Boleto CANCELADO no Inter (ex.: nota cancelada) => a linha pendente
  --    sai do caixa aberto (não vai pagar — não pode ficar na conferência).
  if new.inter_boleto_status = 'CANCELADO'
     and coalesce(old.inter_boleto_status, '') <> 'CANCELADO' then
    delete from caixa_pagamentos
     where sale_id = new.id::text
       and metodo = 'BOLETO'
       and fechamento_id is null
       and pago_em is null;
  end if;

  return null; -- AFTER trigger
end;
$$;

drop trigger if exists trg_baixa_boleto_caixa on sales;
create trigger trg_baixa_boleto_caixa
  after update on sales
  for each row execute function trg_baixa_boleto_caixa();

-- ---------------------------------------------------------------------------
-- E) Linhas BOLETO que a venda já pagou antes deste SQL (atraso de implantação):
--    marca pago_em para não ficarem pendentes na conferência para sempre.
-- ---------------------------------------------------------------------------
update caixa_pagamentos cp
   set pago_em = now(),
       detalhe = coalesce(cp.detalhe, '')
                 || case when cp.detalhe is null or cp.detalhe = '' then '' else ' | ' end
                 || 'Baixa automatica (venda ja constava PAGO — SQL 167)'
  from sales s
 where cp.sale_id = s.id::text
   and cp.metodo = 'BOLETO'
   and cp.fechamento_id is null
   and cp.pago_em is null
   and upper(s.status_pagamento) = 'PAGO';

-- ============================================================================
-- PARTE 3 — BACKFILL desde sexta 13/11 (origem: SQL 217, PARTE C)
-- ============================================================================
-- ============================================================================
-- (lógica intacta do SQL 217: backfill de todas as vendas à vista PAGO e boletos a prazo)
-- do Deivid desde sexta 13/11 (janela da regra do dono). Idempotente.
-- ============================================================================

insert into caixa_pagamentos
  (criado_em, origem, sale_id, cliente, vendedor, metodo, valor, detalhe, usuario_nome)
select
  s.data_venda,
  'VENDA',
  s.id::text,
  c.nome_fantasia,
  coalesce(u.nome, 'Deivid (Rota 5)'),
  case when upper(s.metodo_pagamento) = 'A_PRAZO' then 'BOLETO' else upper(s.metodo_pagamento) end,
  case when upper(s.metodo_pagamento) = 'A_PRAZO'
       then s.valor_total
       else coalesce(nullif(s.valor_pago, 0), s.valor_total) end,
  case when upper(s.metodo_pagamento) = 'A_PRAZO'
       then 'Boleto gerado na venda (a prazo)'
            || case when s.data_vencimento is not null
                    then ' — venc. ' || to_char(s.data_vencimento, 'DD/MM/YYYY')
                    else '' end
       else 'Venda à vista ' || lower(upper(s.metodo_pagamento)) || ' — backfill bloco 217' end,
  'BACKFILL bloco 217'
from sales s
left join clients  c on c.id::text  = s.client_id::text
left join app_users u on u.id::text = s.vendedor_id::text
where s.data_venda >= '2026-11-13 00:00:00-03'              -- sexta 13/11, horário de Brasília
  and (
        s.vendedor_id::text = '7c989927-a148-479c-bf00-11f35bfa66b0'
     or coalesce(u.nome, '') ~* '^\s*(david|deivid)'
      )
  and (
       (upper(s.metodo_pagamento) in ('DINHEIRO','PIX','DEPOSITO') and upper(s.status_pagamento) = 'PAGO')
    or upper(s.metodo_pagamento) = 'A_PRAZO'
  )
  and not exists (
    select 1 from caixa_pagamentos cp
    where cp.sale_id = s.id::text
      and cp.metodo = case when upper(s.metodo_pagamento) = 'A_PRAZO'
                           then 'BOLETO' else upper(s.metodo_pagamento) end
      and cp.valor = case when upper(s.metodo_pagamento) = 'A_PRAZO'
                          then s.valor_total
                          else coalesce(nullif(s.valor_pago, 0), s.valor_total) end
  );

-- ============================================================================
-- PARTE 4 — TABELA DE REPASSES AO DEIVID (origem: SQL 232, arquivo inteiro)
-- ============================================================================
-- ============================================================================
-- BLOCO 232 — CAIXA DO DAVID/DEIVID: PAGAMENTOS AO DAVID (REPASSES + RECIBO)
-- Rodar no SQL Editor do Supabase de PRODUÇÃO. Idempotente (pode rodar mais
-- de uma vez sem quebrar nada).
--
-- PEDIDO DO DONO (fluxo do caixa do David):
--   "o caixa do David serve para eu admin saber quanto ele gerou de vendas a
--    prazo e venda a vista em um período, o que realmente importa, e quando
--    ele trouxe a vista em dinheiro e Pix e quando dos boletos dele a prazo
--    foram pagos e dados baixa. Encima disso eu faço pagamento para ele...
--    vou fazer um pagamento a ele de um valor que eu vou digitar na tela e
--    isso precisa gerar um recibo."
--
-- O QUE ESTE SQL FAZ:
--   Cria a tabela caixa_repasses_david: cada linha é UM pagamento que o admin
--   fez ao David, registrado na tela Caixa (botão "Registrar pagamento") com
--   o VALOR digitado pelo dono + forma (dinheiro/pix) + observação. A coluna
--   recibo_numero (identity) numerá cada recibo em sequência — o recibo
--   imprimível sai direto da tela (nova aba, igual DANFE/portes do app).
--
--   O resumo das CONTAS DO DAVID (à vista x a prazo x boletos pagos) NÃO cria
--   tabela: é calculado pela API /api/caixa a partir do ledger caixa_pagamentos
--   que as triggers do SQL 165/166/167 já alimentam e baixam (pago_em).
--
-- REPASSES NÃO SÃO CAIXA: o pagamento do dono ao David é um registro próprio
-- (não entra em caixa_pagamentos e não interfere no fechamento).
-- ============================================================================

create table if not exists caixa_repasses_david (
  id uuid primary key default gen_random_uuid(),
  recibo_numero bigint generated always as identity,  -- nº do recibo (impressão)
  criado_em timestamptz not null default now(),        -- quando o pagamento foi feito
  valor numeric(12,2) not null,                        -- valor digitado pelo dono
  forma text not null default 'DINHEIRO',              -- DINHEIRO | PIX
  observacao text,                                     -- referência do pagamento (opcional)
  registrado_por_id text,                              -- sessão do admin que registrou
  registrado_por_nome text                             -- nome do admin que registrou
);

alter table caixa_repasses_david enable row level security;
-- RLS fechada de propósito (sem políticas): só o service_role das APIs do app enxerga.

create index if not exists idx_caixa_repasses_david_data
  on caixa_repasses_david (criado_em desc);

-- Conferência rápida (rode no SQL Editor):
-- select recibo_numero, criado_em, valor, forma, observacao from caixa_repasses_david order by criado_em desc limit 20;
-- ============================================================================

-- ============================================================================
-- PARTE 5 — RECIBO DE ENTREGA numerado (origem: SQL 234, arquivo inteiro)
-- ============================================================================
-- ============================================================================
-- BLOCO 234 — RECIBO DE ENTREGA DO CAIXA (número do recibo no fechamento)
-- Regra do dono: "Quando zerado o caixa o recibo gera para comprovar que foi
-- entregue o dinheiro."
--
-- O RECIBO DE ENTREGA é gerado na tela (front) a partir dos dados do
-- fechamento em caixa_fechamentos_geral (dinheiro/pix/depósito do snapshot,
-- janela_inicio → fechado_em, quem fechou). Esta migration dá o NÚMERO
-- SEQUENCIAL estável do recibo — a reimpressão é sempre a MESMA via.
--
-- RODAR NO SQL EDITOR DO SUPABASE. Idempotente: pode rodar quantas vezes
-- quiser (o UPDATE só toca linhas com recibo_numero null).
-- ============================================================================

-- 1) Sequência do número do recibo de entrega
create sequence if not exists caixa_fechamentos_recibo_seq start 1;

-- 2) Coluna nova no fechamento
alter table caixa_fechamentos_geral
  add column if not exists recibo_numero bigint;

-- 3) Fechamentos JÁ EXISTENTES ganham número (ordem cronológica) — o recibo
--    dos caixas já fechados fica reimpressível pelo mesmo número
update caixa_fechamentos_geral
   set recibo_numero = nextval('caixa_fechamentos_recibo_seq')
 where recibo_numero is null;

-- 4) Fechamentos NOVOS ganham número automaticamente ao inserir
alter table caixa_fechamentos_geral
  alter column recibo_numero set default nextval('caixa_fechamentos_recibo_seq');

comment on column caixa_fechamentos_geral.recibo_numero is
  'BLOCO 234: número do recibo de entrega do dinheiro do caixa (gerado ao fechar — comprova que o David entregou o dinheiro à vista).';

-- Conferência rápida (opcional):
-- select id, fechado_em, total_geral, recibo_numero
--   from caixa_fechamentos_geral order by fechado_em desc limit 5;

-- ============================================================================
-- PARTE 6 — COMISSAO DO DEIVID desligada (origem: SQL 217, PARTE A)
-- ============================================================================
-- ============================================================================
-- (lógica intacta do SQL 217: trigger de comissão v2, descarta Deivid/David)
-- ============================================================================

create or replace function public.trg_comissoes_skip_david()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_nome text;
begin
  -- Regra do dono (BLOCO 118, fix BLOCO 217): sem comissão para o caixa
  -- próprio da Rota 5. Casamento À PROVA DE RENOME: por ID fixo OU nome
  -- david|deivid (o vendedor foi renomeado de David para Deivid).
  if coalesce(new.seller_id::text, '') = '7c989927-a148-479c-bf00-11f35bfa66b0' then
    return null; -- descarta o insert
  end if;
  select nome into v_nome from app_users where id::text = new.seller_id::text;
  if v_nome is not null and v_nome ~* '^\s*(david|deivid)' then
    return null; -- descarta o insert
  end if;
  return new;
end;
$$;

drop trigger if exists trg_comissoes_skip_david on public.commissions;
create trigger trg_comissoes_skip_david
  before insert on public.commissions
  for each row execute function public.trg_comissoes_skip_david();

-- Backup + limpeza das comissões JÁ gravadas do Deivid (regra do dono:
-- repasses do Deivid não existem — a compensação dele é o próprio caixa).
create table if not exists backup_commissions_bloco217 as
select * from commissions
 where seller_id::text = '7c989927-a148-479c-bf00-11f35bfa66b0'
    or seller_id in (select id from app_users where nome ~* '^\s*(david|deivid)');

delete from commissions
 where seller_id::text = '7c989927-a148-479c-bf00-11f35bfa66b0'
    or seller_id in (select id from app_users where nome ~* '^\s*(david|deivid)');

-- ============================================================================
-- PARTE 7 — CONFERENCIA (rode manualmente no SQL Editor e compare com a tela)
-- ============================================================================
-- 1) Caixa aberto agora (a vista + boletos pendentes):
-- select metodo, count(*) qtde, sum(valor) total from caixa_pagamentos
--  where fechamento_id is null and (metodo <> 'BOLETO' or pago_em is null)
--  group by metodo order by metodo;
-- 2) Boletos do caixa ja recebidos (prazo pago):
-- select count(*) qtde, sum(valor) total from caixa_pagamentos
--  where metodo = 'BOLETO' and pago_em is not null;
-- 3) Repasses ao Deivid:
-- select * from caixa_repasses_david order by criado_em desc limit 20;
-- 4) Comissoes do Deivid restantes (tem que dar 0): veja o seller_id dele.

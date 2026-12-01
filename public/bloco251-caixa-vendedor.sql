-- ============================================================================
-- BLOCO 251 — CAIXA POR VENDEDOR SIMPLES (regra final do dono, 29/11/2026):
--   "eu quero um caixa simples fechado de periodo a periodo pelo admin,
--    onde ele tera o filtro de vendedores e clicando em cima do vendedor
--    vera seu caixa em dinheiro e pix, quando o admin fechar o caixa gera
--    um recibo e assim o caixa zera! VENDA A PRAZO NAO ENTRAM nesse sistema!
--    APENAS VENDAS A VISTA FEITA NA PRONTA ENTREGA porque vendas na
--    pre-venda fecha caixa na pre-venda!"
--
-- Este SQL substitui a regra do 246 e é COMPLETO (inclui o que o 246 criava),
-- IDEMPOTENTE: pode rodar mais de uma vez sem duplicar nada e sem quebrar.
--
-- REGRAS NOVAS (251):
--   1) SÓ À VISTA (Dinheiro/Pix/Depósito) PAGO de PRONTA ENTREGA
--      (sales.tipo_venda <> 'PRE_VENDA') entra no caixa do vendedor.
--   2) VENDA A PRAZO (boleto) NÃO entra mais no caixa por vendedor.
--   3) À vista da PRÉ-VENDA NÃO entra (o dinheiro da pré-venda é conferido
--      no fechamento da própria pré-venda).
--   4) O admin FECHA o caixa por vendedor por período: snapshot + RECIBO
--      numerado + contadores ZERAM (novo período).
--
-- O QUE O SQL FAZ:
--   PARTE 1 — LEDGER: colunas que o caixa por vendedor usa (idempotentes —
--             cobre o 246 que pode não ter rodado).
--   PARTE 2 — TRIGGER v2 trg_caixa_vendedor_sales: grava SÓ à vista PAGO de
--             PRONTA ENTREGA; sem boleto; sem pré-venda.
--   PARTE 3 — BACKFILL novo (90 dias, regra nova, todos os vendedores).
--   PARTE 4 — LIMPEZA do ledger ABERTO pela regra nova:
--             4.a) à vista abertas de vendas PRE_VENDA: sai do caixa;
--             4.b) boletos (a prazo) abertos de vendedores DIFERENTES de
--                  David/Deivid: sai do caixa por vendedor (os do Deivid
--                  ficam, porque o caixa antigo dele continua funcionando).
--   PARTE 5 — FECHAMENTOS por vendedor + REPASSES (tabelas do 246, com
--             recibo numerado — idempotentes).
--   PARTE 6 — CONFERÊNCIA (queries comentadas).
-- ============================================================================

-- ============================================================================
-- PARTE 1 — LEDGER: colunas do caixa por vendedor (idempotentes)
-- ============================================================================

-- 1.a) fechamento_id — trava a linha quando o admin fecha o caixa (SQL 118).
alter table caixa_pagamentos
  add column if not exists fechamento_id uuid;

-- 1.b) pago_em — quando o boleto a prazo foi pago (SQL 167; mantido por
--      segurança mesmo com a regra nova).
alter table caixa_pagamentos
  add column if not exists pago_em timestamptz;

-- 1.c) vendedor_id — caixa POR vendedor (casamento por ID à prova de renome).
alter table caixa_pagamentos
  add column if not exists vendedor_id uuid;
create index if not exists idx_caixa_pagamentos_vendedor_id
  on caixa_pagamentos (vendedor_id);

comment on column caixa_pagamentos.vendedor_id is
  'BLOCO 246/251: caixa POR vendedor — id do vendedor dono da linha (app_users). O filtro das APIs casa por id OU nome.';

-- 1.d) recibo_numero — RECIBO INDIVIDUAL numerado de cada recebimento na rua.
create sequence if not exists caixa_pagamentos_recibo_seq start 1;
alter table caixa_pagamentos
  add column if not exists recibo_numero bigint;
update caixa_pagamentos
   set recibo_numero = nextval('caixa_pagamentos_recibo_seq')
 where recibo_numero is null;
alter table caixa_pagamentos
  alter column recibo_numero set default nextval('caixa_pagamentos_recibo_seq');

comment on column caixa_pagamentos.recibo_numero is
  'BLOCO 246/251: número do recibo individual do recebimento (impressível — reimpressão é sempre a MESMA via).';

-- ============================================================================
-- PARTE 2 — TRIGGER v2: SÓ À VISTA PAGO DE PRONTA ENTREGA (sem a prazo,
--           sem pré-venda). Substitui a v1 do 246.
-- ============================================================================
create or replace function public.trg_caixa_vendedor_sales()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_vendedor_id uuid;
  v_vendedor    text;
  v_cliente     text;
  v_metodo      text;
  v_valor       numeric(12,2);
begin
  -- Só venda COM vendedor; o vendedor precisa existir como VENDEDOR no app
  -- (admin/entregador/secretário não têm caixa na rua).
  if coalesce(new.vendedor_id::text, '') = '' then
    return null;
  end if;

  -- BLOCO 251: APENAS PRONTA ENTREGA — à vista da PRÉ-VENDA fecha caixa na
  -- pré-venda (pedido do dono), então não entra no caixa do vendedor.
  if upper(coalesce(new.tipo_venda, 'PRONTA')) = 'PRE_VENDA' then
    return null;
  end if;

  select id, nome into v_vendedor_id, v_vendedor
    from app_users
   where id::text = new.vendedor_id::text
     and coalesce(perfil, '') = 'VENDEDOR';
  if v_vendedor_id is null then
    return null;
  end if;

  select nome_fantasia into v_cliente from clients where id::text = new.client_id::text;
  v_metodo := upper(coalesce(new.metodo_pagamento, ''));

  -- BLOCO 251: SOMENTE À VISTA recebido na pronta entrega (dinheiro/pix/
  -- depósito PAGO). A PRAZO/BOLETO NÃO entra mais no caixa por vendedor.
  if v_metodo in ('DINHEIRO','PIX','DEPOSITO') and upper(coalesce(new.status_pagamento,'')) = 'PAGO' then
    v_valor := coalesce(nullif(new.valor_pago, 0), new.valor_total, 0);
    if v_valor > 0 then
      if not exists (
        select 1 from caixa_pagamentos c
         where c.sale_id = new.id::text
           and c.metodo = v_metodo
           and c.valor = v_valor
      ) then
        insert into caixa_pagamentos
          (origem, metodo, valor, sale_id, cliente, vendedor, vendedor_id, detalhe, usuario_nome)
        values
          ('VENDA', v_metodo, v_valor, new.id::text, v_cliente, v_vendedor, v_vendedor_id,
           'Venda à vista ' || lower(v_metodo) || ' recebida na pronta entrega — automático (trigger 251)',
           'AUTOMATICO (trigger 251)');
      end if;
    end if;
  end if;

  return null; -- AFTER trigger
end;
$$;

drop trigger if exists trg_caixa_vendedor_sales on public.sales;
create trigger trg_caixa_vendedor_sales
  after insert or update on public.sales
  for each row execute function public.trg_caixa_vendedor_sales();

-- ============================================================================
-- PARTE 3 — BACKFILL NOVO (idempotente, regra 251): à vista PAGO de PRONTA
--           ENTREGA de TODOS os vendedores, últimos 90 dias.
-- ============================================================================
insert into caixa_pagamentos
  (criado_em, origem, sale_id, cliente, vendedor, vendedor_id, metodo, valor, detalhe, usuario_nome)
select
  s.data_venda,
  'VENDA',
  s.id::text,
  c.nome_fantasia,
  u.nome,
  u.id,
  upper(s.metodo_pagamento),
  coalesce(nullif(s.valor_pago, 0), s.valor_total),
  'Venda à vista ' || lower(upper(s.metodo_pagamento))
    || ' recebida na pronta entrega — backfill 251',
  'BACKFILL bloco 251'
from sales s
join app_users u
  on u.id::text = s.vendedor_id::text
 and coalesce(u.perfil, '') = 'VENDEDOR'
left join clients c on c.id::text = s.client_id::text
where s.data_venda >= now() - interval '90 days'
  and upper(s.metodo_pagamento) in ('DINHEIRO','PIX','DEPOSITO')
  and upper(s.status_pagamento) = 'PAGO'
  and upper(coalesce(s.tipo_venda, 'PRONTA')) <> 'PRE_VENDA'
  and coalesce(nullif(s.valor_pago, 0), s.valor_total) > 0
  and not exists (
    select 1 from caixa_pagamentos cp
     where cp.sale_id = s.id::text
       and cp.metodo = upper(s.metodo_pagamento)
       and cp.valor = coalesce(nullif(s.valor_pago, 0), s.valor_total)
  );

-- Linhas antigas (por nome, sem id) ganham o vendedor_id pelo nome.
update caixa_pagamentos cp
   set vendedor_id = u.id
  from app_users u
 where cp.vendedor_id is null
   and lower(trim(u.nome)) = lower(trim(coalesce(cp.vendedor, '')));

-- ============================================================================
-- PARTE 4 — LIMPEZA do ledger ABERTO pela regra nova (histórico fechado não
--           é tocado — imutável).
-- ============================================================================

-- 4.a) À vista abertas de PRÉ-VENDA saem do caixa por vendedor (o dinheiro da
--      pré-venda é conferido no fechamento da pré-venda).
delete from caixa_pagamentos cp
 using sales s
where cp.fechamento_id is null
  and cp.metodo in ('DINHEIRO','PIX','DEPOSITO')
  and cp.sale_id = s.id::text
  and upper(coalesce(s.tipo_venda, 'PRONTA')) = 'PRE_VENDA';

-- 4.b) Boletos (a prazo) abertos saem do caixa por vendedor — EXCETO do
--      David/Deivid, porque o caixa antigo dele (tela própria) continua
--      mostrando os boletos pendentes dele.
delete from caixa_pagamentos cp
where cp.fechamento_id is null
  and cp.metodo = 'BOLETO'
  and not (
    lower(coalesce(cp.vendedor, '')) in ('david', 'deivid')
    or exists (
      select 1 from app_users u
       where u.id::text = cp.vendedor_id::text
         and lower(u.nome) in ('david', 'deivid')
    )
  );

-- ============================================================================
-- PARTE 5 — FECHAMENTO POR VENDEDOR + REPASSES (do 246, idempotentes)
-- ============================================================================

create sequence if not exists caixa_vendedor_recibo_seq start 1;
create sequence if not exists caixa_repasses_vendedor_recibo_seq start 1;

-- 5.a) Fechamento POR vendedor (o admin fecha e ZERA o caixa do vendedor).
create table if not exists caixa_fechamentos_vendedor (
  id              uuid primary key default gen_random_uuid(),
  recibo_numero   bigint not null default nextval('caixa_vendedor_recibo_seq'),
  vendedor_id     uuid not null,
  vendedor_nome   text,
  janela_inicio   timestamptz,                          -- último fechamento -> agora
  fechado_em      timestamptz not null default now(),
  fechado_por_id  text,
  fechado_por_nome text,
  total_dinheiro  numeric(12,2) not null default 0,
  total_pix       numeric(12,2) not null default 0,
  total_deposito  numeric(12,2) not null default 0,
  total_geral     numeric(12,2) not null default 0,
  qtde_pagamentos integer not null default 0,
  observacao      text,
  pagamentos      jsonb,                                -- snapshot rastreável
  criado_em       timestamptz not null default now()
);

alter table caixa_fechamentos_vendedor enable row level security;
-- RLS fechada de propósito (sem políticas): só o service_role das APIs enxerga.

create index if not exists idx_caixa_fech_vendedor_vid
  on caixa_fechamentos_vendedor (vendedor_id, fechado_em desc);

comment on column caixa_fechamentos_vendedor.recibo_numero is
  'BLOCO 246/251: número do RECIBO DE ENTREGA do dinheiro do caixa do vendedor (gerado ao fechar — comprova que ele entregou o dinheiro recebido na rua).';

-- 5.b) Pagamento do admin AO vendedor (repasse) com recibo numerado.
create table if not exists caixa_repasses_vendedor (
  id uuid primary key default gen_random_uuid(),
  recibo_numero bigint not null default nextval('caixa_repasses_vendedor_recibo_seq'),
  vendedor_id   uuid not null,
  vendedor_nome text,
  criado_em     timestamptz not null default now(),
  valor         numeric(12,2) not null,
  forma         text not null default 'DINHEIRO',       -- DINHEIRO | PIX
  observacao    text,
  registrado_por_id   text,
  registrado_por_nome text
);

alter table caixa_repasses_vendedor enable row level security;
-- RLS fechada de propósito (sem políticas): só o service_role das APIs enxerga.

create index if not exists idx_caixa_rep_vendedor_vid
  on caixa_repasses_vendedor (vendedor_id, criado_em desc);

-- ============================================================================
-- PARTE 6 — CONFERÊNCIA (rode no SQL Editor e compare com a tela)
-- ============================================================================
-- 1) Caixa aberto POR vendedor (só à vista, regra 251):
-- select u.nome,
--        count(*) filter (where cp.metodo = 'DINHEIRO') qtde_dinheiro,
--        sum(cp.valor) filter (where cp.metodo = 'DINHEIRO') total_dinheiro,
--        count(*) filter (where cp.metodo = 'PIX') qtde_pix,
--        sum(cp.valor) filter (where cp.metodo = 'PIX') total_pix
--   from caixa_pagamentos cp
--   join app_users u on u.id::text = cp.vendedor_id::text
--  where cp.fechamento_id is null
--    and cp.metodo in ('DINHEIRO','PIX','DEPOSITO')
--  group by u.nome order by u.nome;
-- 2) Fechamentos por vendedor:
-- select vendedor_nome, recibo_numero, fechado_em, total_geral
--   from caixa_fechamentos_vendedor order by fechado_em desc limit 20;
-- 3) Recibo individual do recebimento (nº estável):
-- select recibo_numero, criado_em, vendedor, metodo, valor from caixa_pagamentos
--  where metodo in ('DINHEIRO','PIX','DEPOSITO') order by criado_em desc limit 20;
-- ============================================================================
-- FIM DO BLOCO 251
-- ============================================================================

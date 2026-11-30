-- ============================================================================
-- BLOCO 252 — CAIXA DO VENDEDOR: SÓ PRONTA ENTREGA, À VISTA NA HORA (regra
-- reforçada pelo dono, 30/11/2026):
--   "o caixa do vendedor deve ser EXCLUSIVO de vendas a pronta entrega!
--    tela caixa do vendedor apenas pronta entrega! venda a vista recebidas
--    na hora da venda, dinheiro e pix!"
--
-- DIAGNÓSTICO REAL DE PRODUÇÃO (30/11): a tabela caixa_pagamentos está VAZIA
-- (0 linhas) mesmo com vendas à vista PAGO de pronta entrega todo dia
-- (28-30/11: dinheiro e pix de vários vendedores) — o trigger não estava
-- gravando e o backfill não casou NENHUMA linha. Este script RECONSRTUI TUDO
-- do zero, à prova de falha:
--
-- REGRAS FINAIS (v3, substituem o 251):
--   1) EXCLUSIVO PRONTA ENTREGA: sales.tipo_venda DEVE ser 'PRONTA'
--      (vazio/legado conta como PRONTA; PRE_VENDA e qualquer outro valor
--      NÃO entra de jeito nenhum).
--   2) SÓ À VISTA RECEBIDO NA HORA: metodo_pagamento = DINHEIRO ou PIX e
--      status_pagamento = PAGO. DEPOSITO SAI (não é recebido na hora).
--   3) VENDA A PRAZO (boleto) NÃO entra.
--   4) O admin FECHA por vendedor por período: RECIBO numerado + ZERA.
--
-- IDEMPOTENTE: pode rodar quantas vezes quiser, não duplica nada.
-- Rode o script INTEIRO de uma vez no SQL Editor do Supabase.
-- ============================================================================

-- ============================================================================
-- PARTE 0 — ESTRUTURA (idempotente — cobre o 246/251 que pode não ter rodado)
-- ============================================================================

-- 0.a) fechamento_id — trava a linha quando o admin fecha o caixa
alter table caixa_pagamentos
  add column if not exists fechamento_id uuid;

-- 0.b) vendedor_id — caixa POR vendedor (casamento por ID à prova de renome)
alter table caixa_pagamentos
  add column if not exists vendedor_id uuid;
create index if not exists idx_caixa_pagamentos_vendedor_id
  on caixa_pagamentos (vendedor_id);

-- 0.c) pago_em — mantida por compatibilidade (código legado do caixa antigo)
alter table caixa_pagamentos
  add column if not exists pago_em timestamptz;

-- 0.d) recibo_numero — RECIBO INDIVIDUAL numerado de cada recebimento
create sequence if not exists caixa_pagamentos_recibo_seq start 1;
alter table caixa_pagamentos
  add column if not exists recibo_numero bigint;
update caixa_pagamentos
   set recibo_numero = nextval('caixa_pagamentos_recibo_seq')
 where recibo_numero is null;
alter table caixa_pagamentos
  alter column recibo_numero set default nextval('caixa_pagamentos_recibo_seq');

-- ============================================================================
-- PARTE 1 — TRIGGER v3: EXCLUSIVO PRONTA ENTREGA, À VISTA NA HORA
--           (DINHEIRO/PIX PAGO). Recria do zero — GARANTE que fica ATIVO.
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
  -- Tem que ter vendedor na venda
  if coalesce(new.vendedor_id::text, '') = '' then
    return null;
  end if;

  -- REGRAs 252: EXCLUSIVO PRONTA ENTREGA — vazio/legado conta como PRONTA;
  -- PRE_VENDA e QUALQUER outro valor não entra (fecha caixa na pré-venda).
  if upper(coalesce(new.tipo_venda, 'PRONTA')) <> 'PRONTA' then
    return null;
  end if;

  -- O vendedor precisa existir como VENDEDOR no app (tolerante a espaço e
  -- maiúscula/minúscula no perfil).
  select id, nome into v_vendedor_id, v_vendedor
    from app_users
   where id::text = new.vendedor_id::text
     and upper(trim(coalesce(perfil, ''))) = 'VENDEDOR'
   limit 1;
  if v_vendedor_id is null then
    return null;
  end if;

  v_metodo := upper(coalesce(new.metodo_pagamento, ''));

  -- REGRAs 252: SÓ À VISTA RECEBIDO NA HORA — DINHEIRO e PIX com status PAGO.
  -- Depósito NÃO é recebido na hora; boleto/a prazo não entra.
  if v_metodo in ('DINHEIRO','PIX') and upper(coalesce(new.status_pagamento,'')) = 'PAGO' then
    v_valor := coalesce(nullif(new.valor_pago, 0), new.valor_total, 0);
    if v_valor > 0 then
      -- idempotente: mesma venda + metodo + valor não duplica
      if not exists (
        select 1 from caixa_pagamentos c
         where c.sale_id = new.id::text
           and c.metodo = v_metodo
           and c.valor = v_valor
      ) then
        select nome_fantasia into v_cliente from clients where id::text = new.client_id::text;
        insert into caixa_pagamentos
          (origem, metodo, valor, sale_id, cliente, vendedor, vendedor_id, detalhe, usuario_nome)
        values
          ('VENDA', v_metodo, v_valor, new.id::text, v_cliente, v_vendedor, v_vendedor_id,
           'Venda a vista de ' || lower(v_metodo) || ' recebida na hora, na pronta entrega (trigger 252)',
           'AUTOMATICO (trigger 252)');
      end if;
    end if;
  end if;

  return null; -- AFTER trigger
end;
$$;

-- Recria o trigger SEMPRE (garante que fica ATIVO mesmo se uma rodada
-- anterior tiver morrido no meio do script)
drop trigger if exists trg_caixa_vendedor_sales on public.sales;
create trigger trg_caixa_vendedor_sales
  after insert or update on public.sales
  for each row execute function public.trg_caixa_vendedor_sales();

-- ============================================================================
-- PARTE 2 — LIMPEZA do ledger ABERTO pela regra nova (fechado é histórico
--           imutável e NÃO é tocado)
-- ============================================================================

-- 2.a) DEPOSITO aberto sai (não é recebido na hora — só dinheiro e pix)
delete from caixa_pagamentos
 where fechamento_id is null
   and metodo = 'DEPOSITO';

-- 2.b) À vista aberto de venda que NÃO é PRONTA sai (pré-venda fecha lá)
delete from caixa_pagamentos cp
 using sales s
where cp.fechamento_id is null
  and cp.sale_id = s.id::text
  and upper(coalesce(s.tipo_venda, 'PRONTA')) <> 'PRONTA';

-- 2.c) À vista aberto de venda que NÃO está PAGO sai (a venda pode ter
--      voltado para pendente — coerência com o status real)
delete from caixa_pagamentos cp
 using sales s
where cp.fechamento_id is null
  and cp.origem = 'VENDA'
  and cp.metodo in ('DINHEIRO','PIX')
  and cp.sale_id = s.id::text
  and upper(coalesce(s.status_pagamento, '')) <> 'PAGO';

-- 2.d) BOLETO (a prazo) aberto sai do caixa por vendedor — EXCETO do
--      David/Deivid, porque a tela antiga do caixa dele ainda usa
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
-- PARTE 3 — BACKFILL (idempotente, regra 252): TODO dinheiro/pix PAGO de
--           PRONTA ENTREGA dos últimos 90 dias de TODOS os vendedores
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
  'Venda a vista de ' || lower(upper(s.metodo_pagamento))
    || ' recebida na hora, na pronta entrega (backfill 252)',
  'BACKFILL bloco 252'
from sales s
join app_users u
  on u.id::text = s.vendedor_id::text
 and upper(trim(coalesce(u.perfil, ''))) = 'VENDEDOR'
left join clients c on c.id::text = s.client_id::text
where s.data_venda >= now() - interval '90 days'
  and upper(s.metodo_pagamento) in ('DINHEIRO','PIX')
  and upper(s.status_pagamento) = 'PAGO'
  and upper(coalesce(s.tipo_venda, 'PRONTA')) = 'PRONTA'
  and coalesce(nullif(s.valor_pago, 0), s.valor_total) > 0
  and not exists (
    select 1 from caixa_pagamentos cp
     where cp.sale_id = s.id::text
       and cp.metodo = upper(s.metodo_pagamento)
       and cp.valor = coalesce(nullif(s.valor_pago, 0), s.valor_total)
  );

-- Linhas antigas (por nome, sem id) ganham o vendedor_id pelo nome
update caixa_pagamentos cp
   set vendedor_id = u.id
  from app_users u
 where cp.vendedor_id is null
   and lower(trim(u.nome)) = lower(trim(coalesce(cp.vendedor, '')));

-- ============================================================================
-- PARTE 4 — FECHAMENTO POR VENDEDOR + REPASSES (idempotente — cobre o 251)
-- ============================================================================

create sequence if not exists caixa_vendedor_recibo_seq start 1;
create sequence if not exists caixa_repasses_vendedor_recibo_seq start 1;

-- 4.a) Fechamento POR vendedor (admin fecha e ZERA o caixa do vendedor)
create table if not exists caixa_fechamentos_vendedor (
  id              uuid primary key default gen_random_uuid(),
  recibo_numero   bigint not null default nextval('caixa_vendedor_recibo_seq'),
  vendedor_id     uuid not null,
  vendedor_nome   text,
  janela_inicio   timestamptz,
  fechado_em      timestamptz not null default now(),
  fechado_por_id  text,
  fechado_por_nome text,
  total_dinheiro  numeric(12,2) not null default 0,
  total_pix       numeric(12,2) not null default 0,
  total_deposito  numeric(12,2) not null default 0,
  total_geral     numeric(12,2) not null default 0,
  qtde_pagamentos integer not null default 0,
  observacao      text,
  pagamentos      jsonb,
  criado_em       timestamptz not null default now()
);

alter table caixa_fechamentos_vendedor enable row level security;
-- RLS fechada de propósito (sem políticas): só o service_role das APIs enxerga.

create index if not exists idx_caixa_fech_vendedor_vid
  on caixa_fechamentos_vendedor (vendedor_id, fechado_em desc);

-- 4.b) Repasse do admin AO vendedor com recibo numerado
create table if not exists caixa_repasses_vendedor (
  id uuid primary key default gen_random_uuid(),
  recibo_numero bigint not null default nextval('caixa_repasses_vendedor_recibo_seq'),
  vendedor_id   uuid not null,
  vendedor_nome text,
  criado_em     timestamptz not null default now(),
  valor         numeric(12,2) not null,
  forma         text not null default 'DINHEIRO',
  observacao    text,
  registrado_por_id   text,
  registrado_por_nome text
);

alter table caixa_repasses_vendedor enable row level security;
create index if not exists idx_caixa_rep_vendedor_vid
  on caixa_repasses_vendedor (vendedor_id, criado_em desc);

-- ============================================================================
-- PARTE 5 — CONFERÊNCIA (o SQL Editor mostra o resultado do último SELECT;
--           rode um de cada vez e compare com a tela)
-- ============================================================================

-- (A) CAIXA ABERTO por vendedor — o que a tela deve mostrar agora:
-- select u.nome,
--        count(*) filter (where cp.metodo = 'DINHEIRO') qtde_dinheiro,
--        sum(cp.valor) filter (where cp.metodo = 'DINHEIRO') total_dinheiro,
--        count(*) filter (where cp.metodo = 'PIX') qtde_pix,
--        sum(cp.valor) filter (where cp.metodo = 'PIX') total_pix
--   from caixa_pagamentos cp
--   join app_users u on u.id::text = cp.vendedor_id::text
--  where cp.fechamento_id is null
--    and cp.metodo in ('DINHEIRO','PIX')
--  group by u.nome order by u.nome;

-- (B) DIAGNÓSTICO — se o caixa vier VAZIO, este SELECT mostra as vendas
--     elegíveis cujo vendedor NÃO casou com app_users (a causa raiz):
-- select s.vendedor_id, count(*) qtde_vendas,
--        sum(coalesce(nullif(s.valor_pago,0), s.valor_total)) total_fora
--   from sales s
--  where s.data_venda >= now() - interval '90 days'
--    and upper(s.metodo_pagamento) in ('DINHEIRO','PIX')
--    and upper(s.status_pagamento) = 'PAGO'
--    and upper(coalesce(s.tipo_venda,'PRONTA')) = 'PRONTA'
--    and not exists (
--      select 1 from app_users u
--       where u.id::text = s.vendedor_id::text
--         and upper(trim(coalesce(u.perfil,''))) = 'VENDEDOR'
--    )
--  group by s.vendedor_id;

-- (C) Vendedores VENDEDOR cadastrados (o caixa é destes):
-- select id, nome, upper(trim(coalesce(perfil,''))) perfil
--   from app_users
--  where upper(trim(coalesce(perfil,''))) = 'VENDEDOR'
--  order by nome;

-- (D) Fechamentos:
-- select vendedor_nome, recibo_numero, fechado_em, total_geral
--   from caixa_fechamentos_vendedor order by fechado_em desc limit 20;
-- ============================================================================
-- FIM DO BLOCO 252
-- ============================================================================

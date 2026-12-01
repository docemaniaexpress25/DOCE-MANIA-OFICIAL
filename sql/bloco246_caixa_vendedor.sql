-- ============================================================================
-- BLOCO 246 — CAIXA POR VENDEDOR: um caixa igual ao do Deivid PARA CADA
-- vendedor (dinheiro/pix recebidos na rua à vista + venda a prazo recebida),
-- fechado e ZERADO pelo admin por período, com RECIBO numerado.
--
-- Rodar no SQL Editor do Supabase de PRODUÇÃO. IDEMPOTENTE: pode rodar mais
-- de uma vez sem duplicar nada e sem quebrar.
--
-- PEDIDO DO DONO (29/11/2026):
--   "imagina que os vendedores trabalham recebendo dinheiro na rua a vista!
--    quero um caixa para cada vendedor igual ao caixa do deivid, por periodo
--    ele é fechado e zerado pelo admin! deve aparecer pagamentos a vista,
--    dinheiro e pix. assim como um possivel venda a prazo recebida. com recibo!"
--
-- O QUE ESTE SQL FAZ:
--   PARTE 1 — LEDGER generalizado: coluna vendedor_id em caixa_pagamentos +
--             coluna recibo_numero (recibo individual de cada recebimento) +
--             TRIGGER trg_caixa_vendedor_sales para TODOS os vendedores
--             (à vista PAGO Dinheiro/Pix/Depósito + Boleto a prazo pendente).
--             Coexiste com a trigger do Deivid (244): a idempotência por
--             sale_id+metodo+valor impede duplicar — quem roda primeiro grava.
--   PARTE 2 — BACKFILL: vendas à vista PAGO + a prazo de TODOS os vendedores
--             dos últimos 90 dias + preenche vendedor_id nas linhas antigas.
--   PARTE 3 — TABELA caixa_fechamentos_vendedor (fechamento/zeramento POR
--             vendedor, com RECIBO DE ENTREGA numerado) + tabela
--             caixa_repasses_vendedor (pagamento do admin ao vendedor, com
--             RECIBO numerado — mesmo padrão do 232 do Deivid).
--   PARTE 4 — CONFERÊNCIA (queries comentadas).
--
-- Regras herdadas do caixa do Deivid (167/232/233/234), agora por vendedor:
--   - FECHAR trava SOMENTE o à vista (Dinheiro/Pix/Depósito) e ZERA os
--     contadores (novo período); os BOLETOS a prazo PENDENTES sobrevivem ao
--     fechamento e só saem quando o pagamento ocorrer (pago_em — trigger
--     trg_baixa_boleto_caixa do SQL 167/244, que já vale para todos).
--   - O RECIBO DE ENTREGA é gerado pelo front com os dados do fechamento;
--     o NÚMERO SEQUENCIAL estável vem daqui (reimpressão = mesma via).
--   - O RECIBO INDIVIDUAL de cada recebimento na rua usa a coluna
--     recibo_numero do ledger (número sequencial estável por lançamento).
-- ============================================================================

-- ============================================================================
-- PARTE 1 — LEDGER GENERALIZADO (caixa_pagamentos serve TODOS os vendedores)
-- ============================================================================

-- 1.a) vendedor_id — casamento por ID à prova de renome (padrão do projeto).
alter table caixa_pagamentos
  add column if not exists vendedor_id uuid;
create index if not exists idx_caixa_pagamentos_vendedor_id
  on caixa_pagamentos (vendedor_id);

comment on column caixa_pagamentos.vendedor_id is
  'BLOCO 246: caixa POR vendedor — id do vendedor dono da linha (app_users). Linhas antigas do Deivid ganham id no backfill; o filtro das APIs casa por id OU nome.';

-- 1.b) recibo_numero — RECIBO INDIVIDUAL numerado de cada recebimento na rua.
create sequence if not exists caixa_pagamentos_recibo_seq start 1;
alter table caixa_pagamentos
  add column if not exists recibo_numero bigint;
update caixa_pagamentos
   set recibo_numero = nextval('caixa_pagamentos_recibo_seq')
 where recibo_numero is null;
alter table caixa_pagamentos
  alter column recibo_numero set default nextval('caixa_pagamentos_recibo_seq');

comment on column caixa_pagamentos.recibo_numero is
  'BLOCO 246: número do recibo individual do recebimento (impressível na tela do caixa do vendedor — reimpressão é sempre a MESMA via).';

-- 1.c) TRIGGER DO CAIXA POR VENDEDOR — grava a venda À VISTA PAGO
--      (Dinheiro/Pix/Depósito) e o Boleto a prazo gerado, de QUALQUER
--      vendedor (perfil VENDEDOR em app_users). Idempotente por
--      sale_id+metodo+valor (nunca duplica com a trigger do Deivid).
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
  -- (admin/entregador/secretario não têm caixa na rua).
  if coalesce(new.vendedor_id::text, '') = '' then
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

  -- 1) À VISTA recebido na rua (dinheiro/pix/depósito PAGO)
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
           'Venda à vista ' || lower(v_metodo) || ' recebida na rua — automático (trigger 245)',
           'AUTOMATICO (trigger 245)');
      end if;
    end if;
  end if;

  -- 2) A PRAZO = Boleto entra no caixa do vendedor como pendente (sai quando
  --    o pagamento ocorrer — trigger trg_baixa_boleto_caixa do SQL 167/244,
  --    que marca pago_em em caixa_pagamentos para qualquer vendedor).
  if v_metodo = 'A_PRAZO' then
    v_valor := coalesce(new.valor_total, 0);
    if v_valor > 0 then
      if not exists (
        select 1 from caixa_pagamentos c
         where c.sale_id = new.id::text
           and c.metodo = 'BOLETO'
           and c.valor = v_valor
      ) then
        insert into caixa_pagamentos
          (origem, metodo, valor, sale_id, cliente, vendedor, vendedor_id, detalhe, usuario_nome)
        values
          ('VENDA', 'BOLETO', v_valor, new.id::text, v_cliente, v_vendedor, v_vendedor_id,
           'Boleto gerado na venda (a prazo)'
             || case when new.data_vencimento is not null
                     then ' — venc. ' || to_char(new.data_vencimento, 'DD/MM/YYYY')
                     else '' end,
           'AUTOMATICO (trigger 245)');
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
-- PARTE 2 — BACKFILL (idempotente): últimas 90 dias de TODOS os vendedores
-- ============================================================================

-- 2.a) Linhas antigas (do Deivid, sem id) ganham o vendedor_id pelo nome.
update caixa_pagamentos cp
   set vendedor_id = u.id
  from app_users u
 where cp.vendedor_id is null
   and lower(trim(u.nome)) = lower(trim(coalesce(cp.vendedor, '')));

-- 2.b) À vista PAGO + Boletos a prazo de TODOS os vendedores (90 dias).
insert into caixa_pagamentos
  (criado_em, origem, sale_id, cliente, vendedor, vendedor_id, metodo, valor, detalhe, usuario_nome)
select
  s.data_venda,
  'VENDA',
  s.id::text,
  c.nome_fantasia,
  u.nome,
  u.id,
  case when upper(s.metodo_pagamento) = 'A_PRAZO' then 'BOLETO' else upper(s.metodo_pagamento) end,
  case when upper(s.metodo_pagamento) = 'A_PRAZO'
       then s.valor_total
       else coalesce(nullif(s.valor_pago, 0), s.valor_total) end,
  case when upper(s.metodo_pagamento) = 'A_PRAZO'
       then 'Boleto gerado na venda (a prazo) — backfill 245'
            || case when s.data_vencimento is not null
                    then ' — venc. ' || to_char(s.data_vencimento, 'DD/MM/YYYY')
                    else '' end
       else 'Venda à vista ' || lower(upper(s.metodo_pagamento))
            || ' recebida na rua — backfill 245' end,
  'BACKFILL bloco 246'
from sales s
join app_users u
  on u.id::text = s.vendedor_id::text
 and coalesce(u.perfil, '') = 'VENDEDOR'
left join clients c on c.id::text = s.client_id::text
where s.data_venda >= now() - interval '90 days'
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
-- PARTE 3 — FECHAMENTO POR VENDEDOR + REPASSES (com recibo numerado)
-- ============================================================================

-- Sequências dos recibos (ANTES das tabelas — os defaults dependem delas;
-- criar antes também deixa o script inteiro rodável de primeira).
create sequence if not exists caixa_vendedor_recibo_seq start 1;
create sequence if not exists caixa_repasses_vendedor_recibo_seq start 1;

-- 3.a) Fechamento POR vendedor (o admin fecha e ZERA o caixa do vendedor).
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
  pagamentos      jsonb,                                -- snapshot rastreável (à vista travado)
  criado_em       timestamptz not null default now()
);

alter table caixa_fechamentos_vendedor enable row level security;
-- RLS fechada de propósito (sem políticas): só o service_role das APIs enxerga.

create index if not exists idx_caixa_fech_vendedor_vid
  on caixa_fechamentos_vendedor (vendedor_id, fechado_em desc);

comment on column caixa_fechamentos_vendedor.recibo_numero is
  'BLOCO 246: número do RECIBO DE ENTREGA do dinheiro do caixa do vendedor (gerado ao fechar — comprova que ele entregou o dinheiro recebido na rua).';

-- 3.b) Pagamento do admin AO vendedor (repasse) com recibo numerado — mesmo
--      padrão do caixa_repasses_david (SQL 232), agora por vendedor.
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
-- PARTE 4 — CONFERÊNCIA (rode no SQL Editor e compare com a tela)
-- ============================================================================
-- 1) Caixa aberto POR vendedor (à vista + boletos pendentes):
-- select u.nome, cp.metodo, count(*) qtde, sum(cp.valor) total
--   from caixa_pagamentos cp join app_users u on u.id::text = cp.vendedor_id::text
--  where cp.fechamento_id is null and (cp.metodo <> 'BOLETO' or cp.pago_em is null)
--  group by u.nome, cp.metodo order by u.nome, cp.metodo;
-- 2) Fechamentos por vendedor:
-- select vendedor_nome, recibo_numero, fechado_em, total_geral
--   from caixa_fechamentos_vendedor order by fechado_em desc limit 20;
-- 3) Repasses por vendedor:
-- select vendedor_nome, recibo_numero, valor, forma, criado_em
--   from caixa_repasses_vendedor order by criado_em desc limit 20;
-- 4) Recibo individual do recebimento (nº estável):
-- select recibo_numero, criado_em, vendedor, metodo, valor from caixa_pagamentos
--  order by criado_em desc limit 20;
-- ============================================================================
-- FIM DO BLOCO 246
-- ============================================================================

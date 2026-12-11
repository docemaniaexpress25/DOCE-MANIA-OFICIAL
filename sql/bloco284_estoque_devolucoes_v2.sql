-- ============================================================================
-- BLOCO 284 — ESTOQUE FECHADO: devolve DE ONDE SAIU + colunas do rastro de
-- carga + os 4 RPCs na versão definitiva (um único SQL, IDEMPOTENTE).
-- ---------------------------------------------------------------------------
-- DONO (relato): "veja o pq o estoque continua aparecendo do nada! veja se
-- tem algo a ser ajustado ou se tem algum sql para rodar!"
--
-- CAUSAS ACHADAS NO CÓDIGO (corrigidas no app; este SQL fecha o banco):
--   1) CARGA PENDENTE descontava o central NO ENVIO e o aceite antigo
--      descontava DE NOVO quando as colunas do rastro não existiam
--      (dupla/tripla baixa — o central perdia 2x a carga do vendedor).
--   2) devolver_estoque_venda devolvia TUDO ao CASA, inclusive PRONTA
--      ENTREGA (que saiu da VAN) — o central INFLAVA do nada a cada
--      exclusão/nota cancelada de pronta entrega.
--   3) FALHOU/REABRIR/EXCLUIR dependiam só do RPC do SQL 276: sem ele,
--      FALHOU não devolvia e REABRIR não re-reservava (a entrega baixava
--      o central DE NOVO = dupla baixa).
--   4) excluir_venda_estornar_estoque antigo devolvia VAN para PRÉ-VENDA
--      (unidade fantasma na van — o ruffles que "apareceu 4 do nada").
--
-- REGRAS DO DONO (fechadas nesta conversa):
--   ENTRADA -> CASA | CARGA da van -> SAI do CASA (na hora do carregamento)
--   PRONTA ENTREGA -> desconta a VAN | PRÉ-VENDA finalizada -> desconta o CASA
--   VOLTA ao CASA: pedido não entregue / nota cancelada / exclusão de pré-venda
--   VOLTA à VAN: exclusão / nota cancelada de PRONTA ENTREGA (saiu de lá)
--   DEVOLUÇÃO da van ao central: cancelar/recusar carga pendente (casa_delta)
--
-- IDEMPOTENTE — pode rodar de novo. Rode no SQL Editor do Supabase.
-- ============================================================================

-- ---------------------------------------------------------------------------
-- 1) Colunas do rastro da carga pendente (SQL 283 — garantido aqui também)
-- ---------------------------------------------------------------------------
alter table public.cargas_pendentes
  add column if not exists casa_baixada boolean not null default false;

alter table public.cargas_pendentes
  add column if not exists casa_delta jsonb;

comment on column public.cargas_pendentes.casa_baixada is
  'BLOCO 283: true = estoque central JÁ descontou no ENVIO da carga (aceite não desconta de novo; cancelar/recusar devolve).';

comment on column public.cargas_pendentes.casa_delta is
  'BLOCO 283: rastro do desconto feito no envio — { produtoId: deltaAssinado } (delta>0 saiu do central; delta<0 sobra devolvida ao central).';

-- ---------------------------------------------------------------------------
-- 2) processar_venda_v2 (v4) — PRONTA ENTREGA desconta a VAN e marca o guard
--    somente quando a baixa na van aconteceu de verdade
-- ---------------------------------------------------------------------------
create or replace function public.processar_venda_v2(
  p_vendedor_id       uuid,
  p_client_id         uuid,
  p_valor_total       numeric,
  p_valor_pago        numeric default 0,
  p_metodo_pagamento  text default 'DINHEIRO',
  p_detalhe_pagamento text default '',
  p_status_pagamento  text default 'PAGO',
  p_data_venda        timestamptz default now(),
  p_data_vencimento   timestamptz default null,
  p_itens             jsonb default '[]'::jsonb
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_sale_id uuid;
  v_item    jsonb;
  v_baixou  boolean := false;
begin
  insert into public.sales
    (vendedor_id, client_id, valor_total, valor_pago, metodo_pagamento,
     detalhe_pagamento, status_pagamento, status, data_venda, data_vencimento)
  values
    (p_vendedor_id, p_client_id, p_valor_total, coalesce(p_valor_pago, 0),
     coalesce(p_metodo_pagamento, 'DINHEIRO'), coalesce(p_detalhe_pagamento, ''),
     coalesce(p_status_pagamento, 'PAGO'),
     case when coalesce(p_status_pagamento, 'PAGO') = 'PAGO' then 'CONCLUIDA' else 'PENDENTE' end,
     coalesce(p_data_venda, now()), p_data_vencimento)
  returning id into v_sale_id;

  for v_item in select * from jsonb_array_elements(coalesce(p_itens, '[]'::jsonb))
  loop
    insert into public.sale_items (sale_id, produto_id, quantidade, precovenda)
    values (
      v_sale_id,
      nullif(v_item->>'produtoid', '')::uuid,
      coalesce(nullif(v_item->>'quantidade', '')::numeric, 0),
      coalesce(nullif(v_item->>'precovenda', '')::numeric, 0)
    );

    -- baixa o estoque da VAN do vendedor (tabela cargas). BLOCO 276: quando a
    -- linha de carga EXISTIU e foi baixada, a venda marca estoque_baixado=true
    -- (guard do estorno). Sem carga: não marca — excluir/cancelar depois NÃO
    -- inventa estoque na van.
    update public.cargas c
       set quantidade = greatest(0, c.quantidade - coalesce(nullif(v_item->>'quantidade','')::numeric, 0))
     where c.vendedor_id = p_vendedor_id
       and c.produto_id  = nullif(v_item->>'produtoid', '')::uuid;
    if found then
      v_baixou := true;
    end if;
  end loop;

  if v_baixou then
    update public.sales set estoque_baixado = true where id = v_sale_id;
  end if;

  return v_sale_id;
end;
$$;

-- ---------------------------------------------------------------------------
-- 3) excluir_venda_estornar_estoque (v2) — devolve VAN somente para pronta
--    entrega que baixou a van de verdade (guard); pré-venda estorna CASA
--    pelo trigger do BLOCO 88 (nunca unidade fantasma na van)
-- ---------------------------------------------------------------------------
create or replace function public.excluir_venda_estornar_estoque(p_sale_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_itens   record;
  v_tipo    text;
  v_baixado boolean;
  v_detalhe text;
begin
  select tipo_venda, estoque_baixado, coalesce(detalhe_pagamento, '')
    into v_tipo, v_baixado, v_detalhe
    from public.sales where id = p_sale_id;

  -- 1) devolve o estoque da VAN somente para pronta entrega que baixou a van:
  --    BLOCO 276: pré-venda NUNCA sai da van (reserva é na CASA) — devolver
  --    aqui criava unidade fantasma; clone do portal também nunca baixou.
  if v_tipo is distinct from 'PRE_VENDA'
     and v_baixado is true
     and v_detalhe not ilike 'CLONE DO PEDIDO%' then
    for v_itens in
      select produto_id, quantidade from public.sale_items where sale_id = p_sale_id
    loop
      update public.cargas c
         set quantidade = c.quantidade + v_itens.quantidade
       where c.produto_id = v_itens.produto_id
         and c.vendedor_id = (select vendedor_id from public.sales where id = p_sale_id);
      -- linha da van não existe: devolve ao CASA (nunca perder estoque)
      if not found then
        update public.products
           set estoque_principal = coalesce(estoque_principal, 0) + v_itens.quantidade
         where id = v_itens.produto_id;
      end if;
    end loop;
  end if;

  -- 2) apaga rastros (entrega_eventos cai por cascade na venda)
  delete from public.commissions where sale_id = p_sale_id;
  delete from public.payment_comprovantes where sale_id = p_sale_id;

  -- 3) itens (trigger do kardex grava ESTORNO; trigger da pré-venda estorna
  --    CASA se estoque_baixado ainda true) e a venda
  delete from public.sale_items where sale_id = p_sale_id;
  delete from public.sales where id = p_sale_id;
end;
$$;

-- ---------------------------------------------------------------------------
-- 4) devolver_estoque_venda (v3) — devolve DE ONDE SAIU, UMA ÚNICA VEZ (guard)
--      PRÉ-VENDA (saiu do CASA)        -> CASA (estoque_principal)
--      PRONTA ENTREGA (saiu da VAN)    -> VAN (cargas do vendedor da venda)
--      clone do portal (nunca baixou)  -> nada
--    Chamado por: FALHOU (NAO_ENTREGUE), cancelamento de nota
--    (NOTA_CANCELADA) e exclusão da fila (ESTORNO). Kardex incluído — nada
--    mais "aparece do nada" no estoque.
-- ---------------------------------------------------------------------------
create or replace function public.devolver_estoque_venda(
  p_sale_id uuid,
  p_origem  text default 'NAO_ENTREGUE'
)
returns json
language plpgsql
security definer
set search_path = public
as $$
declare
  v_baixado boolean;
  v_tipo    text;
  v_detalhe text;
  v_vendedor uuid;
  v_itens   record;
  v_num     numeric := 0;
begin
  select estoque_baixado, tipo_venda, coalesce(detalhe_pagamento, ''), vendedor_id
    into v_baixado, v_tipo, v_detalhe, v_vendedor
    from public.sales where id = p_sale_id;

  if not found then
    return json_build_object('ok', false, 'erro', 'Venda nao encontrada.');
  end if;

  -- clone do portal de notas nunca baixou estoque — nada a devolver
  if v_detalhe ilike 'CLONE DO PEDIDO%' then
    return json_build_object('ok', true, 'devolvido', false, 'motivo', 'clone nao baixa estoque');
  end if;

  -- guard: estoque já devolvido / nunca baixado — NÃO devolve de novo
  if v_baixado is not true then
    return json_build_object('ok', true, 'devolvido', false, 'motivo', 'estoque ja devolvido ou nao baixado');
  end if;

  -- desmarca o guard ANTES (idempotente — nunca há dupla devolução)
  update public.sales set estoque_baixado = false where id = p_sale_id;

  if v_tipo = 'PRE_VENDA' then
    -- ------------------------------------------------------------------
    -- PRÉ-VENDA: saiu do CASA na finalização -> devolve ao CASA
    -- ------------------------------------------------------------------
    update public.products p
       set estoque_principal = coalesce(p.estoque_principal, 0) + i.quantidade
      from public.sale_items i
     where i.sale_id = p_sale_id
       and i.produto_id = p.id;
  else
    -- ------------------------------------------------------------------
    -- PRONTA ENTREGA: saiu da VAN -> devolve à carga do vendedor
    -- (BLOCO 284: antes ia ao CASA e o central inflava do nada)
    -- ------------------------------------------------------------------
    for v_itens in
      select produto_id, quantidade from public.sale_items where sale_id = p_sale_id
    loop
      update public.cargas c
         set quantidade = c.quantidade + v_itens.quantidade
       where c.vendedor_id = v_vendedor
         and c.produto_id  = v_itens.produto_id;
      -- linha da van não existe (zera/sumiu): devolve ao CASA (nunca perder)
      if not found then
        update public.products
           set estoque_principal = coalesce(estoque_principal, 0) + v_itens.quantidade
         where id = v_itens.produto_id;
      end if;
    end loop;
  end if;

  -- KARDEX: ENTRADA por produto com a ORIGEM do porque voltou
  get diagnostics v_num = row_count;
  begin
    insert into public.estoque_movimentos (produto_id, tipo, origem, referencia, quantidade)
    select produto_id, 'ENTRADA', upper(coalesce(p_origem, 'NAO_ENTREGUE')), p_sale_id::text, sum(quantidade)
      from public.sale_items where sale_id = p_sale_id
     group by produto_id;
  exception when others then
    null; -- kardex ausente (SQL 108 pendente): não trava a devolução
  end;

  return json_build_object('ok', true, 'devolvido', true);
exception when others then
  return json_build_object('ok', false, 'erro', sqlerrm);
end;
$$;

-- ---------------------------------------------------------------------------
-- 5) reservar_estoque_venda — pré-venda re-reserva no CASA no ato (REABRIR do
--    pedido não entregue; também usado pela finalização da pré-venda)
-- ---------------------------------------------------------------------------
create or replace function public.reservar_estoque_venda(p_sale_id uuid)
returns json
language plpgsql
security definer
set search_path = public
as $$
declare
  v_baixado boolean;
  v_tipo    text;
begin
  select estoque_baixado, tipo_venda into v_baixado, v_tipo
    from public.sales where id = p_sale_id;

  if not found then
    return json_build_object('ok', false, 'erro', 'Venda nao encontrada.');
  end if;

  -- somente pré-venda re-reserva (pronta entrega não volta a fila)
  if v_tipo is distinct from 'PRE_VENDA' then
    return json_build_object('ok', true, 'reservado', false, 'motivo', 'nao e pre-venda');
  end if;

  -- guard: reserva já ativa — nada a fazer (sem dupla baixa)
  if v_baixado is true then
    return json_build_object('ok', true, 'reservado', false, 'motivo', 'reserva ja ativa');
  end if;

  update public.sales set estoque_baixado = true where id = p_sale_id;

  update public.products p
     set estoque_principal = coalesce(p.estoque_principal, 0) - i.quantidade
    from public.sale_items i
   where i.sale_id = p_sale_id
     and i.produto_id = p.id;

  -- KARDEX: SAIDA com origem PRE_VENDA (re-reserva do pedido reaberto)
  begin
    insert into public.estoque_movimentos (produto_id, tipo, origem, referencia, quantidade)
    select produto_id, 'SAIDA', 'PRE_VENDA', p_sale_id::text, sum(quantidade)
      from public.sale_items where sale_id = p_sale_id
     group by produto_id;
  exception when others then
    null;
  end;

  return json_build_object('ok', true, 'reservado', true);
exception when others then
  return json_build_object('ok', false, 'erro', sqlerrm);
end;
$$;

-- ---------------------------------------------------------------------------
-- 6) grantees — o app usa service role no servidor; garante execução
-- ---------------------------------------------------------------------------
grant execute on function public.devolver_estoque_venda(uuid, text) to service_role, authenticated, anon;
grant execute on function public.reservar_estoque_venda(uuid) to service_role, authenticated, anon;
grant execute on function public.processar_venda_v2(uuid, uuid, numeric, numeric, text, text, text, timestamptz, timestamptz, jsonb) to service_role, authenticated, anon;
grant execute on function public.excluir_venda_estornar_estoque(uuid) to service_role, authenticated, anon;

-- ---------------------------------------------------------------------------
-- FIM BLOCO 284 — fluxo fechado:
--   casa -> van (carga desconta no ENVIO) | van -> cliente (pronta entrega)
--   casa -> cliente (pré-venda finalizada, reserva no ato)
--   volta CASA: pré-venda não entregue / nota cancelada / exclusão
--   volta VAN: pronta entrega excluída / nota cancelada (saiu de lá)
--   tudo no kardex — nada aparece "do nada"
-- ---------------------------------------------------------------------------

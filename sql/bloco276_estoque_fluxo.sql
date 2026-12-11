-- ============================================================
-- BLOCO 276 — FLUXO DE ESTOQUE 100% (CASA / VAN / PRÉ-VENDA)
-- ============================================================
-- REGRA DO DONO (fechada nesta conversa):
--   CASA = products.estoque_principal   |   VAN = cargas (por vendedor)
--
--   1) ENTRADA de mercadoria  -> soma na CASA
--   2) CARGA da van           -> SAI da CASA (delta) e entra na VAN
--   3) VENDA PRONTA ENTREGA   -> desconta da VAN
--   4) PRÉ-VENDA FINALIZADA   -> desconta da CASA NO ATO (reserva BLOCO 88)
--   5) VOLTA PARA A CASA SOMENTE quando:
--        a) pedido NAO ENTREGUE (FALHOU)         -> devolve a reserva ao CASA
--        b) NOTA CANCELADA na SEFAZ              -> devolve o estoque ao CASA
--        c) venda EXCLUIDA                       -> devolve de onde saiu
--           (pré-venda: CASA pelos triggers do BLOCO 88;
--            pronta entrega: VAN — somente se a baixa na van aconteceu)
--
-- GUARD ÚNICO: sales.estoque_baixado
--   true  = estoque ainda reservado/baixado (casa ou van) — pode estornar
--   false = já devolvido — NENHUM estorno automático de novo (fim da dupla
--           devolução que inflava o estoque)
--
-- FIXES DE BUGS CONCRETOS:
--   A) excluir_venda_estornar_estoque: pré-venda NUNCA mais devolve estoque
--      para a VAN (ela nunca saiu de lá) — era a unidade fantasma na van;
--      clone do portal ("CLONE DO PEDIDO") também não devolve.
--   B) processar_venda_v2: marca estoque_baixado=true SOMENTE quando a baixa
--      na VAN aconteceu de verdade (carga existia) — venda pronta entrega
--      sem carga não estorna nada depois.
--   C) devolver_estoque_venda(p_sale_id, p_origem): devolve ao CASA uma ÚNICA
--      vez (guard), registra no KARDEX — nada mais aparece "do nada".
--   D) reservar_estoque_venda(p_sale_id): re-reserva ao CASA quando o pedido
--      não entregue VOLTA para a fila (REABRIR) — baixa no ato, com kardex.
--
-- Idempotente. Rode no SQL Editor do Supabase.
-- ============================================================

-- ============================================================
-- 1) processar_venda_v2 (v4) — venda PRONTA ENTREGA desconta a VAN
--    e marca o guard somente quando baixou de verdade
-- ============================================================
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

-- ============================================================
-- 2) excluir_venda_estornar_estoque (v2) — devolve VAN somente quando
--    o estoque foi baixado da van de verdade (guard) e a venda NÃO é
--    pré-venda (a pré-venda estorna CASA pelos triggers do BLOCO 88).
-- ============================================================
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

-- ============================================================
-- 3) devolver_estoque_venda — devolve o estoque da venda ao CASA UMA ÚNICA
--    vez (guard estoque_baixado) e registra no KARDEX.
--    Chamado por:
--      - FALHOU (pedido não entregue)    -> p_origem = 'NAO_ENTREGUE'
--      - CANCELAMENTO da nota na SEFAZ   -> p_origem = 'NOTA_CANCELADA'
--      - EXCLUIR_VENDA (fila/admin)      -> p_origem = 'ESTORNO'
--    Regra do dono: a devolução vai SEMPRE para a CASA.
-- ============================================================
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
  v_detalhe text;
  v_num     numeric := 0;
begin
  select estoque_baixado, coalesce(detalhe_pagamento, '')
    into v_baixado, v_detalhe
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

  -- desmarca o guard ANTES (se algo falhar abaixo, o estorno manual da
  -- exclusão ainda consegue devolver; nunca há dupla devolução)
  update public.sales set estoque_baixado = false where id = p_sale_id;

  -- devolve TUDO na CASA (regra do dono)
  update public.products p
     set estoque_principal = coalesce(p.estoque_principal, 0) + i.quantidade
    from public.sale_items i
   where i.sale_id = p_sale_id
     and i.produto_id = p.id;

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

-- ============================================================
-- 4) reservar_estoque_venda — REABRIR pedido não entregue: re-reserva no
--    CASA no ato (mesma regra da finalização da pré-venda) + kardex.
-- ============================================================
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

-- ============================================================
-- 5) grantees — o app usa service role no servidor; garante execução
--    para os papéis padrão do projeto
-- ============================================================
grant execute on function public.devolver_estoque_venda(uuid, text) to service_role, authenticated, anon;
grant execute on function public.reservar_estoque_venda(uuid) to service_role, authenticated, anon;
grant execute on function public.processar_venda_v2(uuid, uuid, numeric, numeric, text, text, text, timestamptz, timestamptz, jsonb) to service_role, authenticated, anon;
grant execute on function public.excluir_venda_estornar_estoque(uuid) to service_role, authenticated, anon;

-- ============================================================
-- FIM BLOCO 276 — fluxo fechado:
--   casa -> van (carga) | van -> cliente (pronta entrega)
--   casa -> cliente (pré-venda finalizada, reserva no ato)
--   volta casa SOMENTE: nao entregue / nota cancelada / exclusão
--   tudo registrado no kardex — nada aparece "do nada"
-- ============================================================

-- ============================================================================
-- BLOCO 274 — ESTORNO AUTOMÁTICO DO CAIXA QUANDO A VENDA É EXCLUÍDA
-- (fissura I relatada pelo dono):
--   "quando eu excluo a venda à vista, o valor NÃO sai do caixa do vendedor —
--    eu tenho que excluir a linha do caixa na mão"
--
-- A CAUSA: a exclusão da venda (RPC excluir_venda_estornar_estoque e os
-- DELETEs diretos) apaga a venda, mas a linha que ela GEROU no ledger do
-- caixa (caixa_pagamentos, origem 'VENDA') continuava aberta como se o
-- dinheiro ainda estivesse na mão do vendedor — o dono conferia o caixa e
-- sobrava um valor fantasma que precisava ser excluído à mão (BLOCO 267).
--
-- A SOLUÇÃO: trigger no banco — no instante em que a venda é APAGADA de
-- sales, TODAS as linhas abertas dela no caixa (caixa_pagamentos com
-- fechamento_id is null e excluido=false) são marcadas excluido=true com o
-- motivo "VENDA EXCLUIDA". Com excluido=true o valor DESCONTA de vez dos
-- totais/lista/cards (mesmo mecanismo do BLOCO 267) — nada aparece, nada
-- duplica: a chave sale_id+metodo+valor continua no ledger, então nem o
-- backfill 252/261 nem as triggers recriam o lançamento.
--
--   - A cobre TODOS os caminhos de exclusão: RPC excluir_venda_estornar_estoque
--     (venda pronta), DELETEs da pré-venda, notas-admin e pedido do cliente —
--     trigger de AFTER DELETE dispara igual (o RPC é security definer e a
--     trigger roda de qualquer jeito).
--   - Linhas PRESAS em fechamento (fechamento_id preenchido) NÃO são tocadas —
--     histórico imutável: o fechamento confirmado vale o que valeu.
--   - Exclusão LÓGICA (excluido=true), nunca DELETE físico — o padrão do
--     BLOCO 267 que impede recriação.
--   - À PROVA DE ERRO: se a coluna excluido ainda não existir (SQL 267
--     pendente) ou qualquer falha acontecer, a trigger NÃO QUEBRA a exclusão
--     da venda (exception silenciosa) — o estorno pode até faltar, mas a
--     exclusão da venda nunca trava.
--
-- Idempotente — pode rodar quantas vezes quiser.
-- Como rodar: Supabase > SQL Editor > colar TUDO > RUN.
-- ============================================================================

create or replace function public.trg_estorna_caixa_venda_excluida()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  -- Guard: sem a coluna excluido (SQL 267 pendente) não há nada a fazer.
  if not exists (
    select 1 from information_schema.columns
     where table_schema = 'public'
       and table_name = 'caixa_pagamentos'
       and column_name = 'excluido'
  ) then
    return null;
  end if;

  -- Estorno lógico das linhas ABERTAS da venda excluída (qualquer método:
  -- à vista, legado a prazo etc.) — o fechado (histórico) fica intocado.
  begin
    update public.caixa_pagamentos
       set excluido = true,
           excluido_em = now(),
           excluido_por = 'VENDA EXCLUIDA (estorno automatico)'
     where sale_id = old.id::text
       and fechamento_id is null
       and coalesce(excluido, false) = false;
  exception when others then
    null; -- NUNCA quebra a exclusão da venda por causa do estorno
  end;

  return null;
end;
$$;

drop trigger if exists trg_estorna_caixa_venda_excluida on public.sales;
create trigger trg_estorna_caixa_venda_excluida
  after delete on public.sales
  for each row execute function public.trg_estorna_caixa_venda_excluida();

-- ============================================================================
-- VERIFICAÇÃO RÁPIDA (opcional)
-- ============================================================================
-- Exclua uma venda à vista de teste e confira: a linha deve aparecer com
-- excluido=true e o motivo — e SUMIR da tela do caixa (o valor desconta):
-- select metodo, valor, excluido, excluido_por, excluido_em
--   from public.caixa_pagamentos
--  where excluido = true
--  order by excluido_em desc limit 10;

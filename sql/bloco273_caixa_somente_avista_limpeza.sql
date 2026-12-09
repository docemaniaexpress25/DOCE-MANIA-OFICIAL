-- ============================================================================
-- BLOCO 273 — CAIXA DOS VENDEDORES: SÓ À VISTA (DINHEIRO E PIX) — LIMPEZA
-- (regra FINAL do dono, 09/12/2026):
--   "o caixa dos vendedores deve mostrar apenas vendas a vista no dinheiro e
--    pix! nada de venda a prazo recebida ou nao! somente vendas a vista
--    efetuadas por ele! isso serve para eu conferir o caixa e fechar"
--
-- Este SQL DESFAZ a PARTE B do SQL 271 (bloco271_caixa_vendedor_aprazo.sql —
-- trigger do "a prazo liquidado entrando no caixa"). O código BLOCO 272 já
-- filtrou a tela para DINHEIRO/PIX; este SQL limpa o banco de vez:
--
--   PARTE A — DERRUBA a trigger trg_caixa_vendedor_aprazo e a função dela
--     (se o SQL 271 nunca foi rodado, os DROP IF EXISTS não fazem nada).
--     SEM isso, a trigger (se ativa) continuaria criando linhas A_PRAZO no
--     ledger a cada boleto pago/cheque descontado.
--
--   PARTE B — APAGA as linhas origem='A_PRAZO' que não estão presas em
--     fechamento (fechamento_id is null): são as entradas do backfill 270 e
--     da trigger 271 que poluíram o ledger no meio tempo. Linhas presas em
--     fechamento JÁ CONFIRMADO ficam (histórico imutável).
--
--   O QUE NÃO MUDA:
--     - A coluna detalhe (jsonb) de commission_payment_logs (PARTE A do SQL
--       271) CONTINUA — ela serve ao RECIBO DE COMISSÃO (BLOCO 270), não ao
--       caixa.
--     - Nenhuma venda é tocada. Boletos/cheques continuam no Contas a
--       Receber, como sempre.
--
-- Idempotente — pode rodar quantas vezes quiser.
-- Como rodar: Supabase > SQL Editor > colar TUDO > RUN.
-- ============================================================================

-- ============================================================================
-- PARTE A — DERRUBA A TRIGGER DO A PRAZO LIQUIDADO
-- ============================================================================
drop trigger if exists trg_caixa_vendedor_aprazo on public.sales;
drop function if exists public.trg_caixa_vendedor_aprazo();

-- ============================================================================
-- PARTE B — LIMPA AS LINHAS A_PRAZO ABERTAS DO LEDGER DO CAIXA
-- (fechamento_id is null = não estão em nenhum fechamento confirmado)
-- ============================================================================
delete from public.caixa_pagamentos
 where origem = 'A_PRAZO'
   and fechamento_id is null;

-- ============================================================================
-- VERIFICAÇÃO RÁPIDA (opcional — roda e confere como ficou o caixa aberto)
-- ============================================================================
-- select vendedor, metodo, count(*), sum(valor)
--   from public.caixa_pagamentos
--  where fechamento_id is null
--  group by vendedor, metodo order by vendedor, metodo;

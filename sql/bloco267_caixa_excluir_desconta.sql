-- ============================================================================
-- BLOCO 267 — CAIXA: EXCLUIR LANÇAMENTO AGORA DESCONTA DE VERDADE
--
-- PROBLEMA REAL (relato do dono, 03/12/2026):
--   "SE EU EXCLUIR UM LANÇAMENTO DO CAIXA DOS VENDEDORES DEVERA ENTAO
--    DESCONTAR DO CAIXA, HOJE DIZ QUE FOI EXCLUIDO POREM NAO DESCONTA!"
--
-- CAUSA RAIZ: o EXCLUIR apagava (DELETE) a linha do ledger caixa_pagamentos.
-- Só que a linha era REcriada na hora por DUAS fontes:
--   1) o BACKFILL (roda a cada GET/FECHAR do caixa): regrava todo dinheiro/
--      pix PAGO de PRONTA ENTREGA dos últimos 90 dias que não está no ledger;
--   2) as TRIGGERS SQL (trg_caixa_vendedor_sales 252 e trg_caixa_david_sales
--      165): a cada INSERT/UPDATE na venda, se a chave sale_id+metodo+valor
--      NÃO existir no ledger, elas inserem de novo.
-- Resultado: o lançamento sumia e VOLtava — o total nunca descontava.
--
-- SOLUÇÃO (exclusão LÓGICA): o EXCLUIR NÃO apaga mais a linha. Marca
--   excluido = true (+ quem excluiu e quando). A linha CONTINUA no ledger,
--   então a chave segue existindo e NADA recria o lançamento. Os totais e
--   as listas agora filtram excluido = false — o valor DESCONTA de vez.
-- Bônus: fica auditoria (quem excluiu, quando, qual venda).
--
-- IDEMPOTENTE: pode rodar quantas vezes quiser.
-- Rode o script INTEIRO de uma vez no SQL Editor do Supabase.
-- ============================================================================

-- PARTE 1 — colunas da exclusão lógica
alter table caixa_pagamentos
  add column if not exists excluido boolean not null default false;
alter table caixa_pagamentos
  add column if not exists excluido_em timestamptz;
alter table caixa_pagamentos
  add column if not exists excluido_por text;

-- PARTE 2 — índice (os totais sempre filtram excluido=false)
create index if not exists idx_caixa_pagamentos_excluido
  on caixa_pagamentos (excluido);

-- PARTE 3 — conferência (rode um de cada vez no SQL Editor e compare com a tela )
-- (A) O que está EXCLUÍDO e continua aberto (não conta mais no caixa):
-- select id, criado_em, origem, metodo, valor, cliente, vendedor,
--        excluido_em, excluido_por, sale_id
--   from caixa_pagamentos
--  where excluido
--    and fechamento_id is null
--  order by excluido_em desc
--  limit 50;
--
-- (B) Total ABERTO por vendedor (o que a tela deve mostrar):
-- select vendedor,
--        sum(valor) filter (where metodo = 'DINHEIRO' and not excluido) total_dinheiro,
--        sum(valor) filter (where metodo = 'PIX' and not excluido) total_pix,
--        sum(valor) filter (where not excluido and metodo in ('DINHEIRO','PIX')) total_geral
--   from caixa_pagamentos
--  where fechamento_id is null
--  group by vendedor
--  order by vendedor;
-- ============================================================================
-- FIM DO BLOCO 267
-- ============================================================================

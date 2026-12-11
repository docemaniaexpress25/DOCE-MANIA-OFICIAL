-- ============================================================================
-- BLOCO 279 — OBSERVAÇÃO LIVRE NA VENDA (card no cupom)
-- (pedido do dono na tela da venda):
--   "remova a caixa de atualizar WhatsApp e localização e crie uma caixa de
--    observação dessa venda — onde eu escreverei algo sobre essa venda e
--    ficará salvo nesse card!"
--
-- O QUE FAZ: cria a coluna sales.observacoes (texto livre) — é onde o card
-- "OBSERVAÇÃO DESTA VENDA" do cupom grava. A observação fica PRESA À VENDA:
-- abre a venda de novo (histórico, fila de entregas, cliente) e o texto
-- continua lá, salvo no banco, para todos os aparelhos.
--
-- Idempotente: pode rodar quantas vezes quiser (add column if not exists).
-- Não apaga nada, não mexe em dados — só acrescenta a coluna.
-- ============================================================================

alter table public.sales
  add column if not exists observacoes text;

comment on column public.sales.observacoes is
  'BLOCO 279: observacao livre do dono sobre a venda (card no cupom) — grava pelo botao SALVAR OBSERVACAO';

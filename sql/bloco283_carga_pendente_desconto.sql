-- ============================================================================
-- BLOCO 283 — CARGA DA VAN DESCONTA O ESTOQUE CENTRAL NO ENVIO (PENDENTE)
-- Regra do dono: "entenda por favor que toda vez que carrega na van tem que
-- descontar do estoque central, se acaso for devolvido da van retornar ao
-- estoque central, o mesmo acontece com a pre venda!"
--
-- Furo: a carga enviada como PENDENTE (botao Sincronizar) so descontava o
-- central SE o vendedor clicasse em ACEITAR. Vendedor pegou a mercadoria e nao
-- aceitou => estoque virtual (o caso do amendoim japones: 140 no central,
-- David carregou 120, central continuou 140).
--
-- O que o codigo novo faz (sem SQL alem deste):
--   ENVIAR (PENDENTE): desconta o delta (desejado - van) do estoque_principal
--     NO ENVIO + kardex origem CARGA; grava a pendencia com
--     casa_baixada=true e casa_delta (rastro por produto do que foi debitado).
--   APLICAR: idem + cancela pendencias abertas anteriores (devolve o que elas
--     debitaram) — substituicao de carga.
--   ACEITE: pendencia com casa_baixada=true NAO desconta de novo (so consolida
--     a van). Pendencias antigas (sem rastro) mantem o comportamento de sempre.
--   CANCELAR/RECUSAR (nova porta /api/cargas/cancelar): devolve ao central
--     exatamente o que foi debitado (casa_delta), kardex origem CARGA.
--
-- Este SQL cria as duas colunas do rastro (IDEMPOTENTE — pode rodar de novo).
-- ============================================================================

alter table public.cargas_pendentes
  add column if not exists casa_baixada boolean not null default false;

alter table public.cargas_pendentes
  add column if not exists casa_delta jsonb;

comment on column public.cargas_pendentes.casa_baixada is
  'BLOCO 283: true = estoque central JÁ descontou no ENVIO da carga (aceite não desconta de novo; cancelar/recusar devolve).';

comment on column public.cargas_pendentes.casa_delta is
  'BLOCO 283: rastro do desconto feito no envio — { produtoId: deltaAssinado } (delta>0 saiu do central; delta<0 sobra devolvida ao central).';

-- Verificacao rapida (opcional):
-- select column_name from information_schema.columns
--  where table_schema='public' and table_name='cargas_pendentes'
--    and column_name in ('casa_baixada','casa_delta');

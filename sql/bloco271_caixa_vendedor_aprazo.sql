-- ============================================================================
-- BLOCO 271 — CAIXA DOS VENDEDORES: A PRAZO LIQUIDADO ENTRA AUTOMÁTICO
-- (regra do dono, 09/12/2026):
--   "o caixa dos vendedores deve ser o mesmo para todos! deve mostrar as
--    vendas a vista no dinheiro e pix, somente as vendas a vista, vendas a
--    prazo entraram automatico com o boleto sendo pago ou cheque sendo
--    descontado."
--
-- O QUE ESTE SQL FAZ (idepotente — pode rodar quantas vezes quiser):
--
--   PARTE A — COLUNA detalhe (jsonb) em commission_payment_logs:
--     snapshot completo do pagamento de comissão (comissões consumidas pelo
--     FIFO, despesas descontadas, quem pagou) para o RECIBO DE COMISSÃO
--     (BLOCO 270 no código) ser reimprimível SEMPRE igual ao do caixa.
--
--   PARTE B — TRIGGER trg_caixa_vendedor_aprazo:
--     quando uma venda que NASCEU A PRAZO recebe dinheiro (valor_pago aumenta:
--     boleto pago no banco pelo webhook/cron do Inter, cheque descontado,
--     recebimento registrado pelo admin/comprovante do portal), a entrada
--     NASCE SOZINHA no caixa do VENDEDOR da venda (ledger caixa_pagamentos,
--     origem 'A_PRAZO'), com o método rotulando o tipo do crédito:
--       BOLETO  = boleto pago no banco (webhook/cron do Inter / log do boleto)
--       CHEQUE  = recebimento com cheque (log do recebimento)
--       A_PRAZO = demais recebimentos a prazo registrados
--     A tela do caixa por vendedor (mesma para todos) já mostra o novo tipo
--     automaticamente (código BLOCO 270 já no ar).
--
--     NÃO DUPLICA com as triggers existentes:
--       - trg_caixa_vendedor_sales (SQL 261): só grava à vista de PRONTA e
--         RECUSA quando o metodo TROCOU (A_PRAZO -> DINHEIRO/PIX) — a baixa
--         de a prazo é exatamente esse caso;
--       - trg_caixa_david_sales v4 (SQL 261): mesmo critério (à vista na hora);
--       - trg_baixa_boleto_caixa (SQL 244/167): só mexe em linhas BOLETO
--         pendentes LEGADAS (não insere nada).
--
--     ROTULAÇÃO do método (à prova do texto antigo do detalhe): a inferência
--     usa a baixa_origem estruturada (SQL 172) e o ÚLTIMO trecho do
--     detalhe_pagamento (depois do último "|") — o texto "cobrar CHEQUE/BOLETO
--     na entrega" gravado NO REGISTRO fica no INÍCIO e não contamina.
--
--   PARTE C — permissão de execução (anon chama por cima do PostgREST).
--
-- Como rodar: Supabase > SQL Editor > colar TUDO > RUN.
-- ============================================================================

-- ============================================================================
-- PARTE A — SNAPSHOT DO RECIBO DE COMISSÃO
-- ============================================================================
alter table public.commission_payment_logs
  add column if not exists detalhe jsonb;

comment on column public.commission_payment_logs.detalhe is
  'BLOCO 271: snapshot do pagamento de comissao (comissoes consumidas FIFO + despesas + quem pagou) para o recibo reimprimivel do BLOCO 270.';

-- ============================================================================
-- PARTE B — TRIGGER DA ENTRADA AUTOMÁTICA DO A PRAZO LIQUIDADO
-- ============================================================================
create or replace function public.trg_caixa_vendedor_aprazo()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_delta    numeric(12,2);
  v_vendedor uuid;
  v_nome     text;
  v_cliente  text;
  v_metodo   text;
  v_sufixo   text;
begin
  -- Só venda que NASCEU A PRAZO (a baixa manual pode trocar o metodo no
  -- MESMO update: A_PRAZO -> DINHEIRO/PIX — por isso olha o OLD também).
  if upper(coalesce(OLD.metodo_pagamento, '')) <> 'A_PRAZO'
     and upper(coalesce(NEW.metodo_pagamento, '')) <> 'A_PRAZO' then
    return null;
  end if;

  -- Só quando o valor pago AUMENTOU (pagamento de boleto / recebimento).
  v_delta := round(coalesce(NEW.valor_pago, 0) - coalesce(OLD.valor_pago, 0), 2);
  if v_delta <= 0.005 then
    return null;
  end if;

  -- O vendedor precisa existir como VENDEDOR no app (mesma tolerância do
  -- trigger 252/261 — à prova de espaço e maiúscula no perfil).
  select id, nome into v_vendedor, v_nome
    from public.app_users
   where id::text = new.vendedor_id::text
     and upper(trim(coalesce(perfil, ''))) = 'VENDEDOR'
   limit 1;
  if v_vendedor is null then
    return null;
  end if;

  -- Rotula o tipo do crédito: baixa_origem estruturada (SQL 172) primeiro;
  -- senão o ÚLTIMO trecho do log (depois do último "|") — o texto de registro
  -- ("cobrar BOLETO/CHEQUE na entrega") fica no início e não contamina.
  v_sufixo := upper(right(coalesce(NEW.detalhe_pagamento, ''), 120));
  if upper(coalesce(NEW.baixa_origem, '')) in ('WEBHOOK_INTER', 'CRON_INTER') then
    v_metodo := 'BOLETO';
  elsif v_sufixo like '%RECEBIDO (INTER)%'
     or v_sufixo like '%BAIXA AUTOMATICA%'
     or v_sufixo like '%(BOLETO)%' then
    v_metodo := 'BOLETO';
  elsif v_sufixo like '%CHEQUE%' then
    v_metodo := 'CHEQUE';
  else
    v_metodo := 'A_PRAZO';
  end if;

  -- Idempotência: MESMO DIA + mesma venda + mesmo valor não duplica
  -- (webhook e cron correm juntos = 1 linha; parcelas de MESMO valor pagas
  -- em dias diferentes entram normalmente).
  if exists (
    select 1 from public.caixa_pagamentos c
     where c.sale_id = new.id::text
       and c.origem = 'A_PRAZO'
       and c.metodo = v_metodo
       and c.valor = v_delta
       and c.criado_em::date = now()::date
  ) then
    return null;
  end if;

  select nome_fantasia into v_cliente
    from public.clients
   where id::text = new.client_id::text;

  insert into public.caixa_pagamentos
    (criado_em, origem, metodo, valor, sale_id, cliente, vendedor, vendedor_id, detalhe, usuario_nome, pago_em)
  values
    (now(),
     'A_PRAZO',
     v_metodo,
     v_delta,
     new.id::text,
     v_cliente,
     v_nome,
     v_vendedor,
     case v_metodo
       when 'BOLETO' then 'Venda a prazo liquidada — boleto pago no banco (trigger 271)'
       when 'CHEQUE' then 'Venda a prazo liquidada — cheque descontado (trigger 271)'
       else 'Venda a prazo liquidada — recebimento registrado (trigger 271)'
     end,
     'AUTOMATICO (trigger 271)',
     now());

  return null; -- AFTER trigger
end;
$$;

drop trigger if exists trg_caixa_vendedor_aprazo on public.sales;
create trigger trg_caixa_vendedor_aprazo
  after update on public.sales
  for each row execute function public.trg_caixa_vendedor_aprazo();

-- ============================================================================
-- PARTE C — VERIFICAÇÃO RÁPIDA (opcional, roda e confere)
-- ============================================================================
-- select metodo, origem, count(*), sum(valor)
--   from public.caixa_pagamentos
--  where fechamento_id is null
--  group by metodo, origem order by origem, metodo;

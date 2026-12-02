-- ============================================================================
-- BLOCO 261 — CAIXA DOS VENDEDORES: SÓ À VISTA RECEBIDO NA HORA (BOLETO PAGO
-- NÃO ENTRA MAIS). Pedido do dono (02/12/2026):
--   "veja que o caixa dos vendedores esta trazendo venda a prazo, esta
--    constando boletos que foram pagos! preciso que seja o caixa de vendas
--    a vista dinheiro e pix que eu possa fechar o caixa e fazer o controle!"
--
-- CAUSA RAIZ (encontrada no código, não era o SQL 252):
--   Quando o admin RECEBE manualmente um boleto/venda A PRAZO no Contas a
--   Receber em DINHEIRO ou PIX (cliente pagou no balcão), o app (BLOCO 22,
--   receiveAccount) SOBRESCREVE o metodo_pagamento da venda: A_PRAZO ->
--   DINHEIRO/PIX + status PAGO. A trigger do SQL 252 (trg_caixa_vendedor_sales)
--   dispara nesse UPDATE e grava o valor no caixa como se fosse "à vista
--   recebido na hora na pronta entrega" — e o backfill de 90 dias faz o mesmo
--   com o histórico. Resultado: boletos pagos contando como caixa à vista.
--   A baixa de parcela (boleto duplo) também fecha a venda depois (baixa_origem
--   gravado), e a trigger antiga do Deivid (SQL 244) gravava BOLETO pendente,
--   DEPOSITO e recebimentos posteriores no MESMO ledger.
--
-- A REGRA DE OURO DO 261 (o que resolve de vez):
--   "O METODO QUE A VENDA NASCEU É O QUE CONTA."
--   1) Venda à vista de PRONTA ENTREGA nasce no PDV já como DINHEIRO/PIX +
--      PAGO (INSERT) -> ENTRA no caixa (recebida na hora).
--   2) Se o metodo da venda TROCOU depois (A_PRAZO -> DINHEIRO/PIX), é
--      recebimento de boleto/a prazo pago no balcão -> NÃO ENTRA no caixa
--      (o dinheiro do boleto é controlado no Contas a Receber, não no caixa).
--   3) Pré-venda, depósito e boleto (pendente ou pago) NÃO ENTRAM em nenhum
--      caso — o ledger do caixa fica só com dinheiro/PIX de pronta entrega.
--   4) A trigger do caixa por vendedor (252) e a do Deivid (244) passam a
--      seguir A MESMA regra (a 244 para de gravar BOLETO/DEPOSITO — a tela
--      antiga do caixa dele não existe mais; a unificada é só dinheiro/pix).
--
-- IDEMPOTENTE: pode rodar quantas vezes quiser. Rode o script INTEIRO.
-- Como rodar: Supabase > SQL Editor > colar TUDO > RUN.
-- ============================================================================

-- ============================================================================
-- PARTE 1 — TRIGGER v4 DO CAIXA POR VENDEDOR (regra 252 + "nasceu à vista")
-- ============================================================================
-- INSERT: grava se a venda NASCEU à vista (DINHEIRO/PIX + PAGO + PRONTA).
-- UPDATE: grava SOMENTE se o metodo NÃO trocou (confirmacao de à vista que
--         nasceu pendente e foi paga no ato/período) — se o metodo TROCOU
--         (A_PRAZO -> DINHEIRO/PIX) é boleto pago depois: NÃO grava.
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
  -- BLOCO 261: recebimento POSTERIOR de venda que nasceu A PRAZO (boleto pago
  -- no balcão em dinheiro/pix — o receiveAccount troca o metodo na baixa).
  -- O caixa é à vista NA HORA: se o metodo trocou, não é caixa.
  if TG_OP = 'UPDATE'
     and upper(coalesce(OLD.metodo_pagamento, '')) <> upper(coalesce(NEW.metodo_pagamento, '')) then
    return null;
  end if;

  -- Tem que ter vendedor na venda
  if coalesce(new.vendedor_id::text, '') = '' then
    return null;
  end if;

  -- REGRAS 252: EXCLUSIVO PRONTA ENTREGA — vazio/legado conta como PRONTA;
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

  -- SÓ À VISTA RECEBIDO NA HORA — DINHEIRO e PIX com status PAGO.
  -- Depósito NÃO é recebido na hora; boleto/a prazo não entra (nem pendente,
  -- nem pago depois — nem por webhook, nem por recebimento manual).
  if v_metodo in ('DINHEIRO','PIX') and upper(coalesce(new.status_pagamento,'')) = 'PAGO' then
    v_valor := coalesce(nullif(new.valor_pago, 0), new.valor_total, 0);
    if v_valor > 0 then
      -- idempotente: mesma venda + metodo + valor não duplica (e não duplica
      -- contra a linha que a trigger do Deivid (244) pode ter gravado na
      -- mesma venda — mesma transação, mesmo critério de duplicidade)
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

drop trigger if exists trg_caixa_vendedor_sales on public.sales;
create trigger trg_caixa_vendedor_sales
  after insert or update on public.sales
  for each row execute function public.trg_caixa_vendedor_sales();

-- ============================================================================
-- PARTE 2 — TRIGGER v4 DO CAIXA DO DEIVID (SQL 244): MESMA REGRA, SEM BOLETO
-- ============================================================================
-- A trigger antiga (244) gravava BOLETO pendente, DEPOSITO e recebimentos
-- posteriores (UPDATE) no MESMO ledger — e a tela unificada (254) mostra
-- DINHEIRO/PIX por vendedor, então isso poluía o caixa do Deivid.
-- v4: mesma regra do caixa unificado (à vista na hora, pronta entrega,
-- dinheiro/pix), casando o David/Deivid por ID fixo OU nome (à prova de
-- renome). Se ele é perfil VENDEDOR, a trigger do 252 já grava (idempotente).
create or replace function public.trg_caixa_david_sales()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_vendedor text;
  v_cliente  text;
  v_metodo   text;
  v_valor    numeric(12,2);
begin
  -- BLOCO 261: se o metodo TROCOU (A_PRAZO -> DINHEIRO/PIX), é boleto/a prazo
  -- pago depois — não é caixa (mesma regra da trigger por vendedor).
  if TG_OP = 'UPDATE'
     and upper(coalesce(OLD.metodo_pagamento, '')) <> upper(coalesce(NEW.metodo_pagamento, '')) then
    return null;
  end if;

  -- Vendedor da venda (à prova de renome: casa por ID fixo OU nome david/deivid)
  select nome into v_vendedor from app_users where id::text = new.vendedor_id::text;
  if coalesce(new.vendedor_id::text, '') <> '7c989927-a148-479c-bf00-11f35bfa66b0'
     and coalesce(v_vendedor, '') !~* '^\s*(david|deivid)' then
    return null;
  end if;

  -- Mesma regra do caixa unificado: EXCLUSIVO PRONTA ENTREGA
  if upper(coalesce(new.tipo_venda, 'PRONTA')) <> 'PRONTA' then
    return null;
  end if;

  v_metodo := upper(coalesce(new.metodo_pagamento, ''));

  -- SÓ DINHEIRO/PIX PAGO (fim do BOLETO pendente e do DEPOSITO no ledger)
  if v_metodo in ('DINHEIRO','PIX') and upper(coalesce(new.status_pagamento,'')) = 'PAGO' then
    v_valor := coalesce(nullif(new.valor_pago, 0), new.valor_total, 0);
    if v_valor > 0 then
      if not exists (
        select 1 from caixa_pagamentos c
        where c.sale_id = new.id::text
          and c.metodo = v_metodo
          and c.valor = v_valor
      ) then
        select nome_fantasia into v_cliente from clients where id::text = new.client_id::text;
        insert into caixa_pagamentos
          (origem, metodo, valor, sale_id, cliente, vendedor, detalhe, usuario_nome)
        values
          ('VENDA', v_metodo, v_valor, new.id::text, v_cliente, v_vendedor,
           'Venda a vista de ' || lower(v_metodo) || ' recebida na hora, na pronta entrega (trigger 252)',
           'AUTOMATICO (trigger 252)');
      end if;
    end if;
  end if;

  return null; -- AFTER trigger
end;
$$;

drop trigger if exists trg_caixa_david_sales on public.sales;
create trigger trg_caixa_david_sales
  after insert or update on public.sales
  for each row execute function public.trg_caixa_david_sales();

-- ============================================================================
-- PARTE 3 — LIMPEZA DO LEDGER ABERTO (fechado é histórico imutável: NÃO toca)
-- ============================================================================
-- O que estava errado no caixa ABERTO sai agora. Caixas JÁ FECHADOS ficam
-- como estão (o recibo saiu — histórico não se refaz).

-- 3.a) BOLETO aberto sai de TODOS (o caixa é só à vista; nem pendente, nem
--      pago — "boletos que foram pagos" saindo do caixa agora)
delete from caixa_pagamentos
 where fechamento_id is null
   and metodo = 'BOLETO';

-- 3.b) DEPOSITO aberto sai (não é recebido na hora)
delete from caixa_pagamentos
 where fechamento_id is null
   and metodo = 'DEPOSITO';

-- 3.c) À vista aberto de venda que NÃO é PRONTA (pré-venda fecha lá)
delete from caixa_pagamentos cp
 using sales s
where cp.fechamento_id is null
  and cp.sale_id = s.id::text
  and upper(coalesce(s.tipo_venda, 'PRONTA')) <> 'PRONTA';

-- 3.d) À vista aberto de venda que NASCEU A PRAZO (boleto pago depois em
--      dinheiro/pix): a venda a prazo tem MARCADOR de baixa — baixa_origem
--      (webhook/cron/recebimento manual/parcela) OU boleto Inter gerado OU
--      parcelas do boleto duplo em sales_boletos. Essas linhas saem do caixa.
delete from caixa_pagamentos cp
 using sales s
where cp.fechamento_id is null
  and cp.origem = 'VENDA'
  and cp.metodo in ('DINHEIRO','PIX')
  and cp.sale_id = s.id::text
  and (
        coalesce(s.baixa_origem, '') <> ''
        or s.inter_boleto_seu_numero is not null
        or exists (select 1 from sales_boletos b where b.sale_id = s.id)
      );

-- 3.e) À vista aberto de venda que NÃO está PAGO (coerência com o status real)
delete from caixa_pagamentos cp
 using sales s
where cp.fechamento_id is null
  and cp.origem = 'VENDA'
  and cp.metodo in ('DINHEIRO','PIX')
  and cp.sale_id = s.id::text
  and upper(coalesce(s.status_pagamento, '')) <> 'PAGO';

-- ============================================================================
-- PARTE 4 — BACKFILL v4 (90 dias, regra nova): reafirma o caixa com SÓ à
--           vista NA HORA — agora com a exclusão das vendas que nasceram
--           a prazo (baixa_origem / boleto Inter / parcelas). Idempotente:
--           linhas que já estão no ledger (abertas ou fechadas) não duplicam.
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
    || ' recebida na hora, na pronta entrega (backfill 261)',
  'BACKFILL bloco 261'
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
  -- BLOCO 261: só venda que NASCEU à vista — a prazo pago depois NÃO é caixa:
  and coalesce(s.baixa_origem, '') = ''
  and s.inter_boleto_seu_numero is null
  and not exists (select 1 from sales_boletos b where b.sale_id = s.id)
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
-- PARTE 5 — CONFERÊNCIA (rode um de cada vez no SQL Editor e compare com a tela)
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

-- (B) RESIDUOS no caixa aberto (tem que dar ZERO em tudo):
-- select metodo, count(*), sum(valor) from caixa_pagamentos
--  where fechamento_id is null and metodo not in ('DINHEIRO','PIX')
--  group by metodo;

-- (C) À vista com MARCADOR de venda a prazo no caixa aberto (deve dar ZERO;
--     se der algo, são boletos pagos que a limpeza 3.d já removeu — rode a
--     limpeza de novo ou me mande o resultado):
-- select cp.metodo, cp.valor, cp.criado_em, c.nome_fantasia, s.baixa_origem
--   from caixa_pagamentos cp
--   join sales s on s.id::text = cp.sale_id
--   left join clients c on c.id::text = s.client_id::text
--  where cp.fechamento_id is null
--    and cp.metodo in ('DINHEIRO','PIX')
--    and (coalesce(s.baixa_origem,'') <> '' or s.inter_boleto_seu_numero is not null);

-- (D) À vista PAGO PRONTA dos ultimos 7 dias que ficou FORA do caixa por ter
--     marcador de baixa (dono confere: se alguma era à vista de verdade, me
--     avise para eu tratar o caso):
-- select s.data_venda, s.metodo_pagamento, s.valor_pago, s.baixa_origem,
--        s.inter_boleto_seu_numero, c.nome_fantasia
--   from sales s
--   left join clients c on c.id::text = s.client_id::text
--  where s.data_venda >= now() - interval '7 days'
--    and upper(s.metodo_pagamento) in ('DINHEIRO','PIX')
--    and upper(s.status_pagamento) = 'PAGO'
--    and upper(coalesce(s.tipo_venda,'PRONTA')) = 'PRONTA'
--    and (coalesce(s.baixa_origem,'') <> '' or s.inter_boleto_seu_numero is not null)
--  order by s.data_venda desc limit 50;
-- ============================================================================
-- FIM DO BLOCO 261
-- ============================================================================

-- ============================================================================
-- BLOCO 262 — CAIXA DOS VENDEDORES: FK ANTIGA QUEBRA O BOTÃO "FECHAR"
-- ============================================================================
-- ERRO REPORTADO PELO DONO (02/12):
--   "erro ao fechar o caixa! to tentando fechar o caixa do Selmo!"
--
-- CAUSA RAIZ (diagnóstico real contra o banco de produção):
--   A coluna caixa_pagamentos.fechamento_id nasceu no SQL 118 com uma FOREIGN
--   KEY para caixa_fechamentos_geral (fluxo ANTIGO do caixa geral).
--   O fechamento POR VENDEDOR (SQL 252) grava o fechamento em
--   caixa_fechamentos_vendedor e depois prende as linhas com
--     UPDATE caixa_pagamentos SET fechamento_id = <id do fechamento do vendedor>
--   → o Postgres recusa com 23503 "violates foreign key constraint"
--     (o id existe em caixa_fechamentos_vendedor, NÃO em caixa_fechamentos_geral).
--   RESULTADO OBSERVADO: o fechamento era GRAVADO (recibos 5, 6 e 7 do Selmo
--   hoje) mas as linhas NUNCA eram presas — o caixa continuava aberto com o
--   mesmo total e cada nova tentativa criava mais um recibo duplicado.
--
-- O QUE ESTE SCRIPT FAZ:
--   PARTE 1 — remove a FK antiga (o fechamento GERAL continua funcionando:
--             ele insere id que sempre existe; a FK era só garantia extra).
--   PARTE 2 — limpa os FECHAMENTOS ÓRFÃOS gravados sem nenhuma linha presa
--             (os recibos duplicados de hoje: 5, 6 e 7 do Selmo, e anteriores).
--   PARTE 3 — conferências.
-- IDEMPOTENTE: pode rodar quantas vezes quiser.
-- ============================================================================

-- ============================================================================
-- PARTE 1 — DROPAR A FK ANTIGA DE caixa_pagamentos.fechamento_id
-- (encontra o nome da constraint dinamicamente — cobre qualquer ambiente)
-- ============================================================================
DO $$
DECLARE
  c text;
BEGIN
  FOR c IN
    SELECT conname
    FROM pg_constraint
    WHERE conrelid = 'public.caixa_pagamentos'::regclass
      AND contype = 'f'
      AND confrelid IN ('public.caixa_fechamentos_geral'::regclass,
                        'public.caixa_fechamentos'::regclass)
  LOOP
    EXECUTE format('ALTER TABLE public.caixa_pagamentos DROP CONSTRAINT %I', c);
    RAISE NOTICE 'BLOCO 262 — FK removida de caixa_pagamentos: %', c;
  END LOOP;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.caixa_pagamentos'::regclass
      AND contype = 'f'
      AND confrelid IN ('public.caixa_fechamentos_geral'::regclass,
                        'public.caixa_fechamentos'::regclass)
  ) THEN
    RAISE NOTICE 'BLOCO 262 — nenhuma FK antiga encontrada (já resolvido).';
  END IF;
END $$;

-- ============================================================================
-- PARTE 2 — LIMPEZA DOS FECHAMENTOS ÓRFÃOS
-- Órfão = fechamento gravado em caixa_fechamentos_vendedor que NÃO tem
-- NENHUMA linha presa em caixa_pagamentos (só os quebrados pela FK).
-- Fechamento legítimo SEMPRE tem linhas presas — nada válido é apagado.
-- ============================================================================
delete from public.caixa_fechamentos_vendedor f
where not exists (
  select 1 from public.caixa_pagamentos p where p.fechamento_id = f.id
);

-- ============================================================================
-- PARTE 3 — CONFERÊNCIAS (rode cada uma e compare)
-- ============================================================================

-- A) FKs restantes em caixa_pagamentos.fechamento_id
--    Esperado: NENHUMA linha apontando para caixa_fechamentos_geral / caixa_fechamentos
select conname, confrelid::regclass as aponta_para
from pg_constraint
where conrelid = 'public.caixa_pagamentos'::regclass and contype = 'f';

-- B) Fechamentos órfãos restantes — esperado: 0
select count(*) as orfaos
from public.caixa_fechamentos_vendedor f
where not exists (
  select 1 from public.caixa_pagamentos p where p.fechamento_id = f.id
);

-- C) Caixa aberto do Selmo (à vista dinheiro/pix) — segue aberto até o
--    dono clicar FECHAR de novo (agora vai funcionar e ZERAR)
select vendedor, count(*) as qtde, sum(valor) as total
from public.caixa_pagamentos
where fechamento_id is null
  and metodo in ('DINHEIRO','PIX')
  and vendedor_id = '2c142b9f-82ea-482e-9a92-6da2fc2128d8'
group by vendedor;

-- D) Histórico de fechamentos por vendedor (recibos legítimos)
select vendedor_nome, recibo_numero, fechado_em, total_geral, qtde_pagamentos
from public.caixa_fechamentos_vendedor
order by fechado_em desc limit 20;

-- ============================================================================
-- FIM DO BLOCO 262 — depois de rodar: feche o caixa do Selmo de novo.
-- O FECHAR vai gravar o recibo e PRENDER as linhas (caixa zera de verdade).
-- ============================================================================

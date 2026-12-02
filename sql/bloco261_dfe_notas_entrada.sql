-- ============================================================================
-- BLOCO 261 — NOTAS DE ENTRADA AUTOMÁTICAS: SEFAZ DFe DIRETO (CAMINHO B)
-- (dono: "vamos ao caminho B para automatizar a entrada de notas... precisa
--  vincular os produtos que chegam ao que já existem... app deve informar que
--  chegou nova nota... as notas de entrada não precisam puxar validade")
--
-- O QUE É: o dono já tem o fluxo de ENTRADAS (Bloco 95: xml_importacoes +
-- xml_itens + fila de vinculação na aba XML → Produtos, e o braço Spedy).
-- Este SQL cria a parte que faltava para o CAMINHO B: buscar direto na SEFAZ,
-- com o CERTIFICADO DIGITAL A1 do próprio dono (sem depender de Spedy/Focus),
-- TODA NF-e emitida contra o CNPJ dele — as COMPRAS nos distribuidores.
--
-- COMO FUNCIONA (SEFAZ Distribuição DFe — Consulta Destinatário):
--   1. O app guarda o certificado A1 (.pfx) + senha em dfe_config.
--   2. O sync consulta a SEFAZ por NSU (ult_nsu = cursor da leitura) e
--      recebe RESUMOS (resNFe) e, quando vem, XML completos (procNFe).
--   3. Resumos ficam na fila dfe_resumos; por chave, o app pede o XML
--      completo à SEFAZ (consChNFe) e grava na MESMA esteira do Bloco 95
--      (xml_importacoes com origem 'SEFAZ_DFE' + xml_itens).
--   4. VINCULAÇÃO AUTOMÁTICA: EAN idêntico ou código do fornecedor já
--      vinculado antes (dfe_vinculos) → item já entra vinculado ao produto
--      existente. O resto espera na fila, onde o dono vincula manualmente.
--   5. O app AVISA (tabela notificacoes) que chegou nota nova.
--   VALIDADE: fora de escopo (dono: "não precisa puxar validade").
--
-- IDEMPOTENTE: pode rodar mais de uma vez sem quebrar e sem duplicar.
-- Rode o script INTEIRO de uma vez no SQL Editor do Supabase.
-- ============================================================================

-- ============================================================================
-- PARTE 1 — dfe_config: certificado A1 + cursor de leitura (linha única)
-- ============================================================================

create table if not exists dfe_config (
  id            smallint    primary key default 1,
  cnpj          text,
  pfx           text,        -- .pfx em base64 (certificado A1 do dono)
  senha         text,        -- senha do .pfx
  tp_amb        smallint     not null default 1,   -- 1 produção | 2 homologação
  cuf_autor     text         not null default '43',-- UF do autor da consulta (43 = RS)
  ult_nsu       bigint       not null default 0,   -- cursor: último NSU consumido na SEFAZ
  ativo         boolean      not null default true,
  cert_subject  text,        -- título do certificado (mostrado no app)
  cert_validade timestamptz, -- vencimento do A1 (aviso no app)
  ultima_sincro timestamptz, -- última rodada de sync (throttle)
  atualizado_em timestamptz  not null default now(),
  constraint dfe_config_linha_unica check (id = 1)
);

insert into dfe_config (id) values (1) on conflict (id) do nothing;

comment on table dfe_config is
  'BLOCO 261: config do Caminho B — SEFAZ DFe direto com o certificado A1 do dono (linha única).';

-- ============================================================================
-- PARTE 2 — dfe_resumos: fila dos resumos recebidos da SEFAZ pendentes de XML
-- ============================================================================

create table if not exists dfe_resumos (
  id           bigint generated always as identity primary key,
  chave        text        not null unique,
  nsu          bigint      not null,
  emit_cnpj    text,
  emit_nome    text,
  numero       text,
  serie        text,
  data_emissao text,
  valor_total  numeric(14,2),
  xml_status   text        not null default 'PENDENTE_XML', -- PENDENTE_XML | XML_OK | SEM_XML
  tentativas   int         not null default 0,
  erro         text,
  criado_em    timestamptz not null default now()
);

create index if not exists idx_dfe_resumos_status
  on dfe_resumos (xml_status, criado_em);

comment on table dfe_resumos is
  'BLOCO 261: resumos (resNFe) recebidos da SEFAZ DFe; XML completo é buscado por chave (consChNFe) e gravado na esteira do bloco 95.';

-- ============================================================================
-- PARTE 3 — dfe_vinculos: memória de vinculação fornecedor → produto
-- (código de produto do FORNECEDOR → produto do catálogo; alimenta a
--  vinculação automática das próximas notas do mesmo fornecedor)
-- ============================================================================

create table if not exists dfe_vinculos (
  id              bigint generated always as identity primary key,
  fornecedor_cnpj text        not null,
  c_prod          text        not null,
  ean             text,
  produto_id      uuid        not null,
  criado_em       timestamptz not null default now()
);

create unique index if not exists ux_dfe_vinculos_fornecedor_cod
  on dfe_vinculos (fornecedor_cnpj, c_prod);

create index if not exists idx_dfe_vinculos_produto
  on dfe_vinculos (produto_id);

comment on table dfe_vinculos is
  'BLOCO 261: código de produto do fornecedor -> produto do catálogo (memória da vinculação automática).';

-- ============================================================================
-- PARTE 4 — CONFERÊNCIA (queries comentadas)
-- ============================================================================
-- SELECT * FROM dfe_config;                          -- config/cert/cursor
-- SELECT xml_status, count(*) FROM dfe_resumos GROUP BY 1;
-- SELECT count(*) FROM dfe_vinculos;                 -- memória de vinculação
-- SELECT origem, count(*) FROM xml_importacoes GROUP BY 1;  -- esteira 95

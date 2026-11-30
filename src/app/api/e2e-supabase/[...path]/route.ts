import { NextRequest, NextResponse } from 'next/server';
import { hashSync } from 'bcryptjs';
// BLOCO 190: número da semana ISO (frequência quinzenal/mensal do seed)
import { numeroSemanaISO } from '@/lib/frequencia';

/**
 * MOCK DO SUPABASE (PostgREST) — SOMENTE PARA E2E LOCAL.
 * Ativa apenas com NEXT_PUBLIC_E2E_MOCK=1 no .env.local (nunca na Vercel).
 * O dev aponta NEXT_PUBLIC_SUPABASE_URL=http://127.0.0.1:3000/api/e2e-supabase
 * e este handler responde como o PostgREST responderia.
 *
 * BLOCO 31: filtros PostgREST basicos (eq/in/gte/lte/is/not/order), PATCH e
 * DELETE PERSISTENTES, usuario ADMIN fake e 2 pre-vendas pendentes — para
 * testar a fila de entrega do admin (setas de ordem + editor de pedido).
 */

const CATCH_TABLES = ['app_users', 'clients', 'products', 'app_settings', 'product_categories', 'product_subcategories', 'cargas', 'cargas_pendentes', 'system_messages', 'commissions', 'commission_payment_logs', 'sales', 'sales_boletos', 'seller_expenses', 'push_tokens', 'daily_routes', 'entrega_rotas', 'entrega_eventos', 'sale_items', 'payment_comprovantes', 'caixa_fechamentos', 'caixa_fechamentos_geral', 'caixa_pagamentos', 'caixa_repasses_david', 'pre_vendas', 'pedidos', 'xml_importacoes', 'xml_itens', 'custos_empresa', 'cargas_fiscal'];

const users = [{
  id: 'adminuser', nome: 'Admin Teste', email: '', perfil: 'ADMIN', ativo: true,
  telefone: '', whatsapp: '', foto: null, placa_veiculo: '', rota: '',
  pre_venda: false, rota2: false, pin_hash: hashSync('123456', 10),
}, {
  id: 'rota2user', nome: 'Rota 2 Teste', email: '', perfil: 'VENDEDOR', ativo: true,
  telefone: '', whatsapp: '', foto: null, placa_veiculo: '', rota: 'ROTA_02',
  pre_venda: false, rota2: true, pin_hash: hashSync('123456', 10),
}, {
  // BLOCO 64: vendedor SEM a flag rota2 — prova que o fluxo novo (wizard/nota/
  // estoques) agora vale para TODOS os vendedores, nao so para o piloto.
  id: 'vend01', nome: 'Rota 1 Teste', email: '', perfil: 'VENDEDOR', ativo: true,
  telefone: '', whatsapp: '', foto: null, placa_veiculo: '', rota: 'ROTA_01',
  pre_venda: false, rota2: false, pin_hash: hashSync('123456', 10),
}, {
  // BLOCO 71: vendedor da ROTA_04 (Gil Pantoja) — rota LIBERADA pro cliente
  // ESPECIAL GB. Prova o toggle no form do vendedor + rota nova no select do admin.
  id: 'vend04', nome: 'Gil Pantoja', email: '', perfil: 'VENDEDOR', ativo: true,
  telefone: '', whatsapp: '', foto: null, placa_veiculo: '', rota: 'ROTA_04',
  pre_venda: false, rota2: false, pin_hash: hashSync('123456', 10),
}, {
  // BLOCO 96 (regra do dono): ENTREGADORES reais — o admin escolhe QUEM leva
  // cada venda no check de carga e CADA entregador tem o SEU proprio caixa.
  id: 'ent01', nome: 'João Entregador', email: '', perfil: 'ENTREGADOR', ativo: true,
  telefone: '', whatsapp: '', foto: null, placa_veiculo: '', rota: '',
  pre_venda: false, rota2: false, pin_hash: hashSync('123456', 10),
}, {
  id: 'ent02', nome: 'Marcos Entregador', email: '', perfil: 'ENTREGADOR', ativo: true,
  telefone: '', whatsapp: '', foto: null, placa_veiculo: '', rota: '',
  pre_venda: false, rota2: false, pin_hash: hashSync('123456', 10),
}, {
  // BLOCO 113: SECRETARIO da base — abas Separação (fila + editar pedido) e
  // Estoque (ajuste de quantidade via /api/secretario/estoque).
  id: 'sec01', nome: 'Secretaria Teste', email: '', perfil: 'SECRETARIO', ativo: true,
  telefone: '', whatsapp: '', foto: null, placa_veiculo: '', rota: '',
  pre_venda: false, rota2: false, pin_hash: hashSync('123456', 10),
}, {
  // BLOCO 118: vendedor DAVID (R5) — comissão desativada (Financeiro some do
  // app dele, APIs recusam liberar/pagar, SQL 118 descarta comissão nova dele).
  id: 'david-r5', nome: 'David - R5', email: '', perfil: 'VENDEDOR', ativo: true,
  telefone: '', whatsapp: '', foto: null, placa_veiculo: '', rota: 'ROTA_05',
  pre_venda: false, rota2: false, pin_hash: hashSync('123456', 10),
}];

const clients = [{
  id: 'cli-1', nome_fantasia: 'Emporio Teste', nome: null, ativar_cnpj: false, cnpj: null,
  telefone: '(54) 99999-9999', endereco: 'Rua Teste 123', bairro: 'Centro', ativo: true,
  localizacao: null, dia_roteiro: new Date().getDay(), ordem: 1, observacoes: null,
  pin_localizacao: '-29.166037, -51.210285',
  rota: 'ROTA_02', portal_code: 'TEST1234', razao_social: null, inscricao_estadual: null,
  // BLOCO 64: numero/sala no cadastro — sai na fila e na impressao ("Rua X, SALA 5")
  endereco_numero: 'SALA 5', endereco_cep: null, endereco_municipio: null, endereco_uf: null,
  // BLOCO 46: clientes com email para o rodape do cupom (envio do XML)
  email: 'emporio@teste.com',
}, {
  id: 'cli-2', nome_fantasia: 'Padaria Dois', nome: null, ativar_cnpj: false, cnpj: null,
  telefone: '(54) 98888-8888', endereco: 'Av Segunda 456', bairro: 'Sao Pelegrino', ativo: true,
  localizacao: null, dia_roteiro: new Date().getDay(), ordem: 2, observacoes: null,
  pin_localizacao: null,
  rota: 'ROTA_02', portal_code: 'TEST5678', razao_social: null, inscricao_estadual: null,
  endereco_numero: null, endereco_cep: null, endereco_municipio: null, endereco_uf: null, email: 'padaria@teste.com',
}, {
  // BLOCO 36: cliente com CNPJ APTO a NF-e (painel CNPJ nota -> Confirmar NF-e)
  // BLOCO 187: CNPJ com dígito verificador VÁLIDO (12.345.678/0001-95) para
  // testar o caminho "boleto usa o documento do cadastro, sem pedir CPF".
  id: 'cli-3', nome_fantasia: 'Mercado CNPJ', nome: null, ativar_cnpj: true, cnpj: '12.345.678/0001-95',
  telefone: '(54) 97777-7777', endereco: 'Av Brasil', bairro: 'Centro', ativo: true,
  localizacao: null, dia_roteiro: new Date().getDay(), ordem: 3, observacoes: null,
  pin_localizacao: '-29.167000, -51.180000',
  rota: 'ROTA_02', portal_code: 'TEST9012', razao_social: 'MERCADO TESTE LTDA', inscricao_estadual: null,
  endereco_numero: '500', endereco_cep: '95000-000', endereco_municipio: 'Caxias do Sul', endereco_uf: 'RS', email: 'fiscal@teste.com',
}, {
  // BLOCO 36: cliente com CNPJ mas cadastro fiscal INCOMPLETO (painel mostra o que falta)
  id: 'cli-4', nome_fantasia: 'Lanchonete CNPJ2', nome: null, ativar_cnpj: true, cnpj: '98.765.432/0001-55',
  telefone: '(54) 96666-6666', endereco: 'Rua Terceira 789', bairro: 'Marechal', ativo: true,
  localizacao: null, dia_roteiro: new Date().getDay(), ordem: 4, observacoes: null,
  pin_localizacao: '-29.168000, -51.190000',
  rota: 'ROTA_02', portal_code: 'TEST3456', razao_social: null, inscricao_estadual: null,
  endereco_numero: null, endereco_cep: null, endereco_municipio: null, endereco_uf: null, email: 'lanchonete@teste.com',
}, {
  // BLOCO 36: GPS capturado mas SEM telefone (modal abre com Localização ok / WhatsApp pendente)
  id: 'cli-5', nome_fantasia: 'Acougue Sem Tel', nome: null, ativar_cnpj: false, cnpj: null,
  telefone: '0', endereco: 'Rua Quarta 101', bairro: 'Fiorita', ativo: true,
  localizacao: null, dia_roteiro: new Date().getDay(), ordem: 5, observacoes: null,
  pin_localizacao: '-29.169000, -51.200000',
  rota: 'ROTA_02', portal_code: 'TEST7890', razao_social: null, inscricao_estadual: null,
  endereco_numero: null, endereco_cep: null, endereco_municipio: null, endereco_uf: null, email: null,
}, {
  // BLOCO 64: cliente da ROTA_01 (vendedor vend01, sem flag rota2) — cadastro
  // COMPLETO (pin >= 5 + telefone) para o modoSheet ir direto pra venda.
  // BLOCO 189: CPF no cadastro (11.444.777-35 é um CPF válido de teste)
  id: 'cli-6', nome_fantasia: 'Cliente Rota Um', nome: null, ativar_cnpj: false, cnpj: null, cpf: '111.444.777-35',
  telefone: '(54) 95555-5555', endereco: 'Rua da Rota Um 10', bairro: 'Esplanada', ativo: true,
  localizacao: null, dia_roteiro: new Date().getDay(), ordem: 6, observacoes: null,
  pin_localizacao: '-29.170000, -51.210000',
  rota: 'ROTA_01', portal_code: 'TESTROTA1', razao_social: null, inscricao_estadual: null,
  endereco_numero: '10', endereco_cep: null, endereco_municipio: null, endereco_uf: null, email: null,
  frequencia: 'SEMANAL', semana_referencia: 1,
}, {
  // BLOCO 64: 2o cliente da ROTA_01 — pronta entrega
  // BLOCO 189: CPF no cadastro (pagador do boleto sem pedir na venda)
  id: 'cli-7', nome_fantasia: 'Mercado Rota Um', nome: null, ativar_cnpj: false, cnpj: null, cpf: null,
  // BLOCO 190: QUINZENAL na semana OPOSTA à atual — some da Rota do Dia hoje
  // e aparece no Roteiro Semanal com o badge "Não vem essa semana"
  frequencia: 'QUINZENAL', semana_referencia: ((numeroSemanaISO(new Date()) - 1) % 2) + 1 === 1 ? 2 : 1,
  telefone: '(54) 94444-4444', endereco: 'Av da Rota Um 20', bairro: 'Kayser', ativo: true,
  localizacao: null, dia_roteiro: new Date().getDay(), ordem: 7, observacoes: null,
  pin_localizacao: '-29.171000, -51.211000',
  rota: 'ROTA_01', portal_code: 'TESTROTA2', razao_social: null, inscricao_estadual: null,
  endereco_numero: '20', endereco_cep: null, endereco_municipio: null, endereco_uf: null, email: null,
}, {
  // BLOCO 71: cliente LEGADO marcado ESPECIAL GB numa rota NAO liberada (Rota 02)
  // — o form do admin deve mostrar o aviso (sem toggle) e ao salvar volta a NORMAL.
  id: 'cli-8', nome_fantasia: 'Doceria GB Legado', nome: null, ativar_cnpj: false, cnpj: null,
  telefone: '(54) 93333-3333', endereco: 'Rua Legado 30', bairro: 'Centro', ativo: true,
  localizacao: null, dia_roteiro: new Date().getDay(), ordem: 8, observacoes: null,
  pin_localizacao: '-29.172000, -51.212000',
  rota: 'ROTA_02', portal_code: 'TESTGBLEG', razao_social: null, inscricao_estadual: null,
  endereco_numero: '30', endereco_cep: null, endereco_municipio: null, endereco_uf: null, email: null,
  cliente_especial_gb: true,
}, {
  // BLOCO 71: cliente da ROTA_04 (Gil Pantoja) — cadastro COMPLETO para o
  // vendedor vend04 atender direto; rota liberada pro cliente ESPECIAL GB.
  id: 'cli-9', nome_fantasia: 'Mercado Gil', nome: null, ativar_cnpj: false, cnpj: null,
  telefone: '(54) 92222-2222', endereco: 'Rua Gil 40', bairro: 'Sao Pelegrino', ativo: true,
  localizacao: null, dia_roteiro: new Date().getDay(), ordem: 9, observacoes: null,
  pin_localizacao: '-29.173000, -51.213000',
  rota: 'ROTA_04', portal_code: 'TESTGIL04', razao_social: null, inscricao_estadual: null,
  endereco_numero: '40', endereco_cep: null, endereco_municipio: null, endereco_uf: null, email: null,
  // BLOCO 73: cliente ESPECIAL GB da Rota 4 — PDV mostra só produto com preço GB
  cliente_especial_gb: true,
}];

const products = [
  { id: 'prod-1', nome: 'Palitinho Morango', preco_custo: 1.0, preco_venda: 2.39, preco_minimo: 2.39, comissao_percentual: 10, comissao_pv_percentual: 5, estoque_principal: 100, estoque_van: 0, produto_teste: false, ativo: true, unidade: 'UN', origem: '0', ncm: null, cest: null, cfop: null, ean: null, imagem: 'https://eyjhqjrczzpfthsddlpg.supabase.co/storage/v1/object/public/fotos-produtos/palitinho.jpg', unidades_por_caixa: null, obs: null, familia_catalogo: null, category_id: null, subcategory_id: null, display_order: null, preco_especial_gb: 2.0 },
  { id: 'prod-2', nome: 'Bacon Wanflo 110g', preco_custo: 3.0, preco_venda: 4.29, preco_minimo: 3.99, comissao_percentual: 10, comissao_pv_percentual: 5, estoque_principal: 80, estoque_van: 0, produto_teste: false, ativo: true, unidade: 'UN', origem: '0', ncm: null, cest: null, cfop: null, ean: null, imagem: null, unidades_por_caixa: null, obs: null, familia_catalogo: null, category_id: null, subcategory_id: null, display_order: null, preco_especial_gb: 0 },
  // BLOCO 217: produtos de TESTE (saldo único no estoque central)
  { id: 'prod-t1', nome: 'TESTE NF 01 — Doce A', preco_custo: 0.5, preco_venda: 1.0, preco_minimo: 1.0, comissao_percentual: 10, comissao_pv_percentual: 5, estoque_principal: 0, estoque_van: 0, produto_teste: true, ativo: true, unidade: 'UN', origem: '0', ncm: null, cest: null, cfop: null, ean: null, imagem: null, unidades_por_caixa: null, obs: null, familia_catalogo: null, category_id: null, subcategory_id: null, display_order: null },
  { id: 'prod-t2', nome: 'TESTE NF 02 — Doce B', preco_custo: 1.0, preco_venda: 2.0, preco_minimo: 2.0, comissao_percentual: 10, comissao_pv_percentual: 5, estoque_principal: 0, estoque_van: 0, produto_teste: true, ativo: true, unidade: 'UN', origem: '0', ncm: null, cest: null, cfop: null, ean: null, imagem: null, unidades_por_caixa: null, obs: null, familia_catalogo: null, category_id: null, subcategory_id: null, display_order: null },
  { id: 'prod-t3', nome: 'TESTE S/NF 01 — Doce D', preco_custo: 0.5, preco_venda: 1.0, preco_minimo: 1.0, comissao_percentual: 10, comissao_pv_percentual: 5, estoque_principal: 0, estoque_van: 0, produto_teste: true, ativo: true, unidade: 'UN', origem: '0', ncm: null, cest: null, cfop: null, ean: null, imagem: null, unidades_por_caixa: null, obs: null, familia_catalogo: null, category_id: null, subcategory_id: null, display_order: null },
  { id: 'prod-t4', nome: 'TESTE ZERADO — sem saldo', preco_custo: 1.0, preco_venda: 2.0, preco_minimo: 2.0, comissao_percentual: 10, comissao_pv_percentual: 5, estoque_principal: 0, estoque_van: 0, produto_teste: true, ativo: true, unidade: 'UN', origem: '0', ncm: null, cest: null, cfop: null, ean: null, imagem: null, unidades_por_caixa: null, obs: null, familia_catalogo: null, category_id: null, subcategory_id: null, display_order: null },
  // BLOCO 89 (CATALOGO): familia RUFFLES com as 4 gramagens do dono
  // (270g ZERADA + 115g + 68g + Peq) — prova do agrupamento 1 card/foto +
  // chips de gramagem com saldo. "Ruffles chur" = familia SEPARADA (sabor).
  // Cheetos Crunch = familia 100% ZERADA (some na visao "Com estoque").
  { id: 'prod-r1', nome: 'ruffles 270g', preco_custo: 9.0, preco_venda: 18.99, preco_minimo: 9.0, comissao_percentual: 10, comissao_pv_percentual: 5, estoque_principal: 0, estoque_van: 0, produto_teste: false, ativo: true, unidade: 'UN', origem: '0', ncm: null, cest: null, cfop: null, ean: null, imagem: null, unidades_por_caixa: null, obs: null, familia_catalogo: null, category_id: null, subcategory_id: null, display_order: null },
  { id: 'prod-r2', nome: 'Ruffles 115g', preco_custo: 5.5, preco_venda: 11.59, preco_minimo: 5.5, comissao_percentual: 10, comissao_pv_percentual: 5, estoque_principal: 250, estoque_van: 0, produto_teste: false, ativo: true, unidade: 'UN', origem: '0', ncm: null, cest: null, cfop: null, ean: null, imagem: 'https://z-cdn.chatglm.cn/image-search-mcp/images-ppt/foto-busca-errada-1.jpg', unidades_por_caixa: null, obs: null, familia_catalogo: null, category_id: null, subcategory_id: null, display_order: null },
  { id: 'prod-r3', nome: 'Ruffles 68g', preco_custo: 3.6, preco_venda: 7.59, preco_minimo: 3.6, comissao_percentual: 10, comissao_pv_percentual: 5, estoque_principal: 252, estoque_van: 0, produto_teste: false, ativo: true, unidade: 'UN', origem: '0', ncm: null, cest: null, cfop: null, ean: null, imagem: 'https://z-cdn.chatglm.cn/image-search-mcp/images-ppt/foto-busca-errada-2.jpg', unidades_por_caixa: null, obs: null, familia_catalogo: null, category_id: null, subcategory_id: null, display_order: null },
  { id: 'prod-r4', nome: 'Ruffles peq', preco_custo: 1.8, preco_venda: 3.69, preco_minimo: 1.8, comissao_percentual: 10, comissao_pv_percentual: 5, estoque_principal: 59, estoque_van: 0, produto_teste: false, ativo: true, unidade: 'UN', origem: '0', ncm: null, cest: null, cfop: null, ean: null, imagem: null, unidades_por_caixa: null, obs: null, familia_catalogo: null, category_id: null, subcategory_id: null, display_order: null },
  { id: 'prod-r5', nome: 'Ruffles chur 68g', preco_custo: 3.6, preco_venda: 7.59, preco_minimo: 3.6, comissao_percentual: 10, comissao_pv_percentual: 5, estoque_principal: 67, estoque_van: 0, produto_teste: false, ativo: true, unidade: 'UN', origem: '0', ncm: null, cest: null, cfop: null, ean: null, imagem: null, unidades_por_caixa: null, obs: null, familia_catalogo: null, category_id: null, subcategory_id: null, display_order: null },
  { id: 'prod-c1', nome: 'Cheetos crunch 160g', preco_custo: 4.0, preco_venda: 8.49, preco_minimo: 4.0, comissao_percentual: 10, comissao_pv_percentual: 5, estoque_principal: 0, estoque_van: 0, produto_teste: false, ativo: true, unidade: 'UN', origem: '0', ncm: null, cest: null, cfop: null, ean: null, imagem: null, unidades_por_caixa: null, obs: null, familia_catalogo: null, category_id: null, subcategory_id: null, display_order: null },
  { id: 'prod-c2', nome: 'Cheetos crunch 78g', preco_custo: 2.2, preco_venda: 4.99, preco_minimo: 2.2, comissao_percentual: 10, comissao_pv_percentual: 5, estoque_principal: 0, estoque_van: 0, produto_teste: false, ativo: true, unidade: 'UN', origem: '0', ncm: null, cest: null, cfop: null, ean: null, imagem: null, unidades_por_caixa: null, obs: null, familia_catalogo: null, category_id: null, subcategory_id: null, display_order: null },
];

const settings = [{
  id: 'global_settings', margem_global_ativa: false, margem_global_valor: 0, margem_minima_ativa: true, margem_minima: 0,
  pix1_name: 'Pix A', pix1_code: null, pix2_name: 'Pix B', pix2_code: null, pix_chave_entrega: null,
  product_order: null, client_order: null, catalogo_order: null,
  company_name: 'Doce Mania', company_cnpj: '00.000.000/0001-00',
}];

const agora = new Date();
const iso = (minAtras: number) => new Date(agora.getTime() - minAtras * 60000).toISOString();

// BLOCO 207 (E2E): data YYYY-MM-DD no passado (boletos VENCIDOS do portal de cobranças)
const diaPassado = (dias: number) => new Date(new Date(`${hojeSp() || new Date().toISOString().slice(0, 10)}T12:00:00Z`).getTime() - dias * 86_400_000).toISOString().slice(0, 10);
function hojeSp(): string { return new Date(new Date().toLocaleString('en-US', { timeZone: 'America/Sao_Paulo' })).toISOString().slice(0, 10); }


// BLOCO 31: 2 pre-vendas pendentes para a fila do admin (setas + editor)
const salesSeed = [
  {
    id: 'sale-fila-001', vendedor_id: 'rota2user', client_id: 'cli-1',
    valor_total: 7.17, valor_pago: 0, metodo_pagamento: 'A_PRAZO',
    detalhe_pagamento: 'PRE-VENDA — cobrar DINHEIRO na entrega (A VISTA)',
    status_pagamento: 'PENDENTE', data_venda: iso(120), data_vencimento: null,
    tipo_venda: 'PRE_VENDA', entrega_status: 'PENDENTE', trocas: null,
    prioridade: 0, separado: false, separado_em: null, entregador_id: null,
    comprovante_foto: null, modo_nota: null, route_id: null, entrega_seq: null, ordem_entrega: null,
  },
  {
    id: 'sale-fila-002', vendedor_id: 'rota2user', client_id: 'cli-2',
    valor_total: 12.87, valor_pago: 0, metodo_pagamento: 'A_PRAZO',
    detalhe_pagamento: 'PRE-VENDA — cobrar PIX na entrega (A PRAZO)',
    status_pagamento: 'PENDENTE', data_venda: iso(60), data_vencimento: iso(-10080),
    tipo_venda: 'PRE_VENDA', entrega_status: 'PENDENTE', trocas: null,
    prioridade: 0, separado: false, separado_em: null, entregador_id: null,
    comprovante_foto: null, modo_nota: null, route_id: null, entrega_seq: null, ordem_entrega: null,
  },
  // BLOCO 96: pre-venda de OUTRO vendedor (Rota 1) — prova o FILTRO POR
  // VENDEDOR da fila (chips acima da fila no modo admin)
  {
    id: 'sale-fila-003', vendedor_id: 'vend01', client_id: 'cli-6',
    valor_total: 21.75, valor_pago: 0, metodo_pagamento: 'A_PRAZO',
    detalhe_pagamento: 'PRE-VENDA — cobrar DINHEIRO na entrega (A VISTA)',
    status_pagamento: 'PENDENTE', data_venda: iso(30), data_vencimento: null,
    tipo_venda: 'PRE_VENDA', entrega_status: 'PENDENTE', trocas: null,
    prioridade: 0, separado: false, separado_em: null, entregador_id: null,
    comprovante_foto: null, modo_nota: null, route_id: null, entrega_seq: null, ordem_entrega: null,
  },
  // BLOCO 119 (regra do dono): carga carregada NO NOME DO DAVID (check de
  // carga) — vendas de vendedores DIFERENTES na carga DELE: David pode
  // receber as duas; os vendedores donos veem só conferência (bloqueadas).
  {
    id: 'sale-fila-004', vendedor_id: 'david-r5', client_id: 'cli-6',
    valor_total: 15.5, valor_pago: 0, metodo_pagamento: 'A_PRAZO',
    detalhe_pagamento: 'PRE-VENDA — cobrar DINHEIRO na entrega (A VISTA)',
    status_pagamento: 'PENDENTE', data_venda: iso(25), data_vencimento: null,
    tipo_venda: 'PRE_VENDA', entrega_status: 'PENDENTE', trocas: null,
    prioridade: 0, separado: false, separado_em: null, entregador_id: 'david-r5',
    comprovante_foto: null, modo_nota: null, route_id: null, entrega_seq: null, ordem_entrega: null,
  },
  {
    id: 'sale-fila-005', vendedor_id: 'vend01', client_id: 'cli-7',
    valor_total: 33.9, valor_pago: 0, metodo_pagamento: 'A_PRAZO',
    detalhe_pagamento: 'PRE-VENDA — cobrar PIX na entrega (A VISTA)',
    status_pagamento: 'PENDENTE', data_venda: iso(20), data_vencimento: null,
    tipo_venda: 'PRE_VENDA', entrega_status: 'PENDENTE', trocas: null,
    prioridade: 0, separado: false, separado_em: null, entregador_id: 'david-r5',
    comprovante_foto: null, modo_nota: null, route_id: null, entrega_seq: null, ordem_entrega: null,
  },
  // BLOCO 67: divida ANTIGA do cli-5 (3 dias, pronta entrega a prazo) —
  // banner de divida no PDV sem tirar o botao Atender (nao e venda de hoje
  // nem pre-venda pendente na fila)
  {
    id: 'sale-divida-001', vendedor_id: 'rota2user', client_id: 'cli-5',
    valor_total: 25.0, valor_pago: 0, metodo_pagamento: 'A_PRAZO',
    detalhe_pagamento: 'PRONTA — cobrar BOLETO na entrega (A PRAZO)',
    status_pagamento: 'PENDENTE', data_venda: iso(4320), data_vencimento: iso(-720),
    tipo_venda: 'PRONTA', entrega_status: null, trocas: null,
    prioridade: 0, separado: false, separado_em: null, entregador_id: null,
    comprovante_foto: null, modo_nota: null, route_id: null, entrega_seq: null, ordem_entrega: null,
  },
  // BLOCO 210 (E2E): vendas com BOLETO UNICO do Inter para o botão CANCELAR
  // BOLETO — 1º A_RECEBER (ativo, com linha digitável e vencimento futuro) e
  // 2º CANCELADO (o card volta a oferecer "Gerar Novamente" — a chance de
  // gerar um novo boleto com a data que o cliente escolher).
  {
    id: 'sale-boleto-uni', vendedor_id: 'rota2user', client_id: 'cli-5',
    valor_total: 150, valor_pago: 0, metodo_pagamento: 'A_PRAZO',
    detalhe_pagamento: 'PRONTA — cobrar BOLETO na entrega (A PRAZO)',
    status_pagamento: 'PENDENTE', data_venda: iso(45), data_vencimento: `${diaPassado(-5)}T23:59:59-03:00`,
    tipo_venda: 'PRONTA', entrega_status: null, trocas: null,
    prioridade: 0, separado: false, separado_em: null, entregador_id: null,
    comprovante_foto: null, modo_nota: null, route_id: null, entrega_seq: null, ordem_entrega: null,
    inter_boleto_status: 'A_RECEBER', inter_boleto_codigo: 'mock-cob-uni', inter_boleto_seu_numero: 'DM-E2E-UNI',
    inter_boleto_vencimento: diaPassado(-5), inter_boleto_valor: 150,
    inter_boleto_linha: '34191090081234567890123456789012345678901234567', inter_boleto_barras: null, inter_boleto_pix: null, inter_boleto_erro: null,
  },
  {
    id: 'sale-boleto-canc', vendedor_id: 'rota2user', client_id: 'cli-2',
    valor_total: 90, valor_pago: 0, metodo_pagamento: 'A_PRAZO',
    detalhe_pagamento: 'PRONTA — cobrar BOLETO na entrega (A PRAZO)',
    status_pagamento: 'PENDENTE', data_venda: iso(90), data_vencimento: `${diaPassado(-2)}T23:59:59-03:00`,
    tipo_venda: 'PRONTA', entrega_status: null, trocas: null,
    prioridade: 0, separado: false, separado_em: null, entregador_id: null,
    comprovante_foto: null, modo_nota: null, route_id: null, entrega_seq: null, ordem_entrega: null,
    inter_boleto_status: 'CANCELADO', inter_boleto_codigo: 'mock-cob-old', inter_boleto_seu_numero: 'DM-E2E-CANC',
    inter_boleto_vencimento: diaPassado(-2), inter_boleto_valor: 90,
    inter_boleto_linha: null, inter_boleto_barras: null, inter_boleto_pix: null, inter_boleto_erro: null,
  },
  // BLOCO 218 (E2E): boleto ANTIGO vencido (fluxo Bloco 25, gravado em
  // sales.inter_boleto_*) — antes do fix este boleto NAO aparecia no Portal
  // de Cobrancas (o fallback local so olhava sales_boletos). Agora entra na
  // lista junto com os vencidos de sales_boletos (total 530.75 + 456.78).
  {
    id: 'sale-boleto-antigo', vendedor_id: 'rota2user', client_id: 'cli-2',
    valor_total: 456.78, valor_pago: 0, metodo_pagamento: 'A_PRAZO',
    detalhe_pagamento: 'PRONTA — cobrar BOLETO na entrega (A PRAZO)',
    status_pagamento: 'PENDENTE', data_venda: iso(20160), data_vencimento: `${diaPassado(8)}T23:59:59-03:00`,
    tipo_venda: 'PRONTA', entrega_status: null, trocas: null,
    prioridade: 0, separado: false, separado_em: null, entregador_id: null,
    comprovante_foto: null, modo_nota: null, route_id: null, entrega_seq: null, ordem_entrega: null,
    inter_boleto_status: 'A_RECEBER', inter_boleto_codigo: 'mock-cob-antigo', inter_boleto_seu_numero: 'DM-E2E-ANTIGO',
    inter_boleto_vencimento: diaPassado(8), inter_boleto_valor: 456.78,
    inter_boleto_linha: '34191090089999999999123456789012345678901234567', inter_boleto_barras: null, inter_boleto_pix: null, inter_boleto_erro: null,
  },
  // BLOCO 211 (E2E): venda À VISTA sem recebimento registrado — o alerta
  // "vendas sem cobrança" da HOME classifica como SEM RECEBIMENTO (à vista)
  {
    id: 'sale-avista-sem-pag', vendedor_id: 'rota2user', client_id: 'cli-7',
    valor_total: 45.5, valor_pago: 0, metodo_pagamento: 'DINHEIRO',
    detalhe_pagamento: 'À VISTA — dinheiro',
    status_pagamento: 'PENDENTE', data_venda: iso(4320), data_vencimento: null,
    tipo_venda: 'PRONTA', entrega_status: null, trocas: null,
    prioridade: 0, separado: false, separado_em: null, entregador_id: null,
    comprovante_foto: null, modo_nota: null, route_id: null, entrega_seq: null, ordem_entrega: null,
  },
  // BLOCO 236 (E2E): vendas do DAVID no mês corrente para o LUCRO DA ROTA —
  // 2 PAGO (à vista Dinheiro + Pix) e 2 PENDENTE (a prazo), todas com
  // sale_items de custo CONGELADO. Números fáceis de conferir na tela:
  //   Recebido (2)  R$ 450,00 · lucro R$ 305,00   (custo 90 + 55 = 145)
  //   A receber (3) R$ 615,50 · lucro R$ 556,50   (com a sale-fila-004 15,50/custo 5)
  {
    id: 'sale-dav-p1', vendedor_id: 'david-r5', client_id: 'cli-6',
    valor_total: 300.0, valor_pago: 300.0, metodo_pagamento: 'DINHEIRO',
    detalhe_pagamento: 'À VISTA — dinheiro',
    status_pagamento: 'PAGO', data_venda: iso(800), data_vencimento: null,
    tipo_venda: 'PRONTA', entrega_status: null, trocas: null,
    prioridade: 0, separado: false, separado_em: null, entregador_id: null,
    comprovante_foto: null, modo_nota: null, route_id: null, entrega_seq: null, ordem_entrega: null,
  },
  {
    id: 'sale-dav-p2', vendedor_id: 'david-r5', client_id: 'cli-7',
    valor_total: 150.0, valor_pago: 150.0, metodo_pagamento: 'PIX',
    detalhe_pagamento: 'À VISTA — pix',
    status_pagamento: 'PAGO', data_venda: iso(700), data_vencimento: null,
    tipo_venda: 'PRONTA', entrega_status: null, trocas: null,
    prioridade: 0, separado: false, separado_em: null, entregador_id: null,
    comprovante_foto: null, modo_nota: null, route_id: null, entrega_seq: null, ordem_entrega: null,
  },
  {
    id: 'sale-dav-r1', vendedor_id: 'david-r5', client_id: 'cli-1',
    valor_total: 400.0, valor_pago: 0, metodo_pagamento: 'A_PRAZO',
    detalhe_pagamento: 'PRONTA — cobrar BOLETO na entrega (A PRAZO)',
    status_pagamento: 'PENDENTE', data_venda: iso(600), data_vencimento: `${diaPassado(-7)}T23:59:59-03:00`,
    tipo_venda: 'PRONTA', entrega_status: null, trocas: null,
    prioridade: 0, separado: false, separado_em: null, entregador_id: null,
    comprovante_foto: null, modo_nota: null, route_id: null, entrega_seq: null, ordem_entrega: null,
  },
  {
    id: 'sale-dav-r2', vendedor_id: 'david-r5', client_id: 'cli-2',
    valor_total: 200.0, valor_pago: 0, metodo_pagamento: 'A_PRAZO',
    detalhe_pagamento: 'PRONTA — cobrar BOLETO na entrega (A PRAZO)',
    status_pagamento: 'PENDENTE', data_venda: iso(500), data_vencimento: `${diaPassado(-14)}T23:59:59-03:00`,
    tipo_venda: 'PRONTA', entrega_status: null, trocas: null,
    prioridade: 0, separado: false, separado_em: null, entregador_id: null,
    comprovante_foto: null, modo_nota: null, route_id: null, entrega_seq: null, ordem_entrega: null,
  },
];

const saleItemsSeed = [
  { id: 'si-1', sale_id: 'sale-fila-001', produto_id: 'prod-1', product_id: 'prod-1', quantidade: 3, preco_venda: 2.39 },
  { id: 'si-2', sale_id: 'sale-fila-002', produto_id: 'prod-2', product_id: 'prod-2', quantidade: 3, preco_venda: 4.29 },
  { id: 'si-3', sale_id: 'sale-divida-001', produto_id: 'prod-1', product_id: 'prod-1', quantidade: 10, preco_venda: 2.5 },
  { id: 'si-4', sale_id: 'sale-fila-003', produto_id: 'prod-1', product_id: 'prod-1', quantidade: 5, preco_venda: 4.35 },
  { id: 'si-5', sale_id: 'sale-fila-004', produto_id: 'prod-1', product_id: 'prod-1', quantidade: 5, preco_venda: 3.1 },
  { id: 'si-6', sale_id: 'sale-fila-005', produto_id: 'prod-2', product_id: 'prod-2', quantidade: 10, preco_venda: 3.39 },
  // BLOCO 210 (E2E): itens das vendas com boleto (cupom reaberto renderiza itens)
  { id: 'si-7', sale_id: 'sale-boleto-uni', produto_id: 'prod-1', product_id: 'prod-1', quantidade: 10, preco_venda: 15 },
  { id: 'si-8', sale_id: 'sale-boleto-canc', produto_id: 'prod-2', product_id: 'prod-2', quantidade: 30, preco_venda: 3 },
  // BLOCO 218 (E2E): item da venda com boleto antigo vencido (cupom com itens)
  { id: 'si-10', sale_id: 'sale-boleto-antigo', produto_id: 'prod-1', product_id: 'prod-1', quantidade: 30, preco_venda: 15.226 },
  // BLOCO 211 (E2E): item da venda à vista sem pagamento (cupom reaberto com itens)
  { id: 'si-9', sale_id: 'sale-avista-sem-pag', produto_id: 'prod-2', product_id: 'prod-2', quantidade: 10, preco_venda: 4.55 },
  // BLOCO 236 (E2E): itens das vendas do DAVID com custo CONGELADO na venda
  // (custo_unitario) — Recebido: 10×9,00=90 + 10×5,50=55 = 145 · lucro 305
  // A receber: 10×3,60=36 + 10×1,80=18 = 54 · lucro 546 (sem a fila-004)
  { id: 'si-dav-1', sale_id: 'sale-dav-p1', produto_id: 'prod-r1', product_id: 'prod-r1', quantidade: 10, preco_venda: 30.0, custo_unitario: 9.0 },
  { id: 'si-dav-2', sale_id: 'sale-dav-p2', produto_id: 'prod-r2', product_id: 'prod-r2', quantidade: 10, preco_venda: 15.0, custo_unitario: 5.5 },
  { id: 'si-dav-3', sale_id: 'sale-dav-r1', produto_id: 'prod-r3', product_id: 'prod-r3', quantidade: 10, preco_venda: 40.0, custo_unitario: 3.6 },
  { id: 'si-dav-4', sale_id: 'sale-dav-r2', produto_id: 'prod-r4', product_id: 'prod-r4', quantidade: 10, preco_venda: 20.0, custo_unitario: 1.8 },
];

// BLOCO 191: custos lançados pelo admin (Portal Financeiro) — 1 exemplo
const custosEmpresaSeed = [
  { id: 'custo-1', descricao: 'Frete de mercadoria do mês', categoria: 'FRETE', valor: 150.0, data: new Date().toISOString(), criado_por: 'adminuser', criado_em: new Date().toISOString() },
];

// BLOCO 193: XML de ENTRADA (fornecedor) + XML de SAÍDA (terceiros) para o
// balanço do Portal de Produtos: prod-1 entrou 100un; prod-r1 SAIU 30un SEM
// entrada nenhuma (case do ALERTA).
const xmlImportacoesSeed = [
  { id: 'imp-1', chave: '12345678901234567890123456789012345678901234', origem: 'UPLOAD', emit_cnpj: '12345678000195', emit_nome: 'Fornecedor Teste LTDA', emit_ie: '123456', numero: '100', serie: '1', data_emissao: new Date().toISOString(), valor_total: 100.0, qtd_itens: 1, xml_text: null, criado_em: new Date().toISOString(), direcao: 'ENTRADA' },
  { id: 'imp-2', chave: '92345678901234567890123456789012345678901234', origem: 'UPLOAD', emit_cnpj: '63720443000177', emit_nome: 'DOCE MANIA (terceiros)', emit_ie: 'ISENTO', numero: '200', serie: '1', data_emissao: new Date().toISOString(), valor_total: 90.0, qtd_itens: 1, xml_text: null, criado_em: new Date().toISOString(), direcao: 'SAIDA' },
];
const xmlItensSeed = [
  { id: 'xi-1', importacao_id: 'imp-1', c_prod: 'P1', c_ean: '7890000000011', x_prod: 'Palitinho Morango CX', ncm: '17049010', cfop: '2102', unidade: 'UN', quantidade: 100, valor_unitario: 1.0, valor_total: 100.0, cst_icms: '00', csosn_icms: null, produto_id: 'prod-1', status: 'VINCULADO', resolvido_em: new Date().toISOString(), entrada_estoque_em: new Date().toISOString(), criado_em: new Date().toISOString() },
  { id: 'xi-2', importacao_id: 'imp-2', c_prod: 'P2', c_ean: '7890000000028', x_prod: 'ruffles 270g', ncm: '19059090', cfop: '5102', unidade: 'UN', quantidade: 30, valor_unitario: 3.0, valor_total: 90.0, cst_icms: null, csosn_icms: '101', produto_id: 'prod-r1', status: 'VINCULADO', resolvido_em: null, entrada_estoque_em: null, criado_em: new Date().toISOString() },
];

const tables: Record<string, any[]> = {
  app_users: users,
  clients,
  products,
  app_settings: settings,
  product_categories: [],
  product_subcategories: [],
  cargas: [{ id: 'carga-1', vendedor_id: 'rota2user', produto_id: 'prod-t1', quantidade: 30, data: new Date().toISOString() }, { id: 'carga-2', vendedor_id: 'rota2user', produto_id: 'prod-1', quantidade: 20, data: new Date().toISOString() }, { id: 'carga-3', vendedor_id: 'vend01', produto_id: 'prod-1', quantidade: 25, data: new Date().toISOString() }, { id: 'carga-4', vendedor_id: 'vend04', produto_id: 'prod-1', quantidade: 25, data: new Date().toISOString() }, { id: 'carga-5', vendedor_id: 'vend04', produto_id: 'prod-2', quantidade: 15, data: new Date().toISOString() }],
  cargas_pendentes: [],
  // BLOCO 215: carga fiscal do vendedor (remessa 5949 / devolução 1949)
  // BLOCO 245: 2 remessas da jornada do Rota 2 cobrindo TODA a van
  // (prod-t1: 25+5=30 | prod-1: 10+10=20) — a NF 101 tem 18 dias (VENCIDA
  // no prazo de 14) e a NF 102 tem 3 dias: o painel deve mostrar o banner
  // vermelho do prazo vencido + badges VENCIDA/devolve em por remessa.
  cargas_fiscal: [
    {
      id: 'cf-rem-101', vendedor_id: 'rota2user', vendedor_nome: 'Rota 2 Teste', tipo: 'REMESSA',
      status: 'AUTORIZADA',
      itens: [
        { produtoId: 'prod-t1', nome: 'TESTE NF 01 — Doce A', quantidade: 25, valorUnitario: 1.0, unidade: 'UN' },
        { produtoId: 'prod-1', nome: 'Palitinho Morango', quantidade: 10, valorUnitario: 2.39, unidade: 'UN' },
      ],
      valor_total: 25 * 1.0 + 10 * 2.39,
      focus_ref: 'CARGA-rota2use-E2E101', payload: {}, nota_numero: '101', nota_serie: '1',
      nota_chave: '41900123456789001556550010000001011111111101', nota_protocolo: '111001', pdf_url: '', xml_url: '',
      erro: '', ref_remessa: '', chave_remessa: '', placa: 'ABC1D23', peso_kg: 120,
      devolvida_em: null, data_autorizacao: new Date(Date.now() - 18 * 86400000).toISOString(),
      criado_em: new Date(Date.now() - 18 * 86400000).toISOString(),
    },
    {
      id: 'cf-rem-102', vendedor_id: 'rota2user', vendedor_nome: 'Rota 2 Teste', tipo: 'REMESSA',
      status: 'AUTORIZADA',
      itens: [
        { produtoId: 'prod-t1', nome: 'TESTE NF 01 — Doce A', quantidade: 5, valorUnitario: 1.0, unidade: 'UN' },
        { produtoId: 'prod-1', nome: 'Palitinho Morango', quantidade: 10, valorUnitario: 2.39, unidade: 'UN' },
      ],
      valor_total: 5 * 1.0 + 10 * 2.39,
      focus_ref: 'CARGA-rota2use-E2E102', payload: {}, nota_numero: '102', nota_serie: '1',
      nota_chave: '41900123456789001556550010000001022222222202', nota_protocolo: '111002', pdf_url: '', xml_url: '',
      erro: '', ref_remessa: '', chave_remessa: '', placa: 'ABC1D23', peso_kg: 30,
      devolvida_em: null, data_autorizacao: new Date(Date.now() - 3 * 86400000).toISOString(),
      criado_em: new Date(Date.now() - 3 * 86400000).toISOString(),
    },
  ],
  system_messages: [],
  commissions: [],
  commission_payment_logs: [],
  sales: salesSeed,
  seller_expenses: [{ id: 'exp-1', seller_id: 'vend01', descricao: 'Pedagio da rota', valor: 12.5, created_at: new Date().toISOString() }],
  push_tokens: [],
  daily_routes: [],
  entrega_rotas: [],
  entrega_eventos: [],
  sale_items: saleItemsSeed,
  payment_comprovantes: [],
  caixa_fechamentos: [],
  // BLOCO 118: fechamento de caixa GERAL (tabela NOVA — não colide com a
  // caixa_fechamentos do BLOCO 96, que é caixa por entregador/data)
  caixa_fechamentos_geral: [],
  caixa_pagamentos: [],
  // BLOCO 232: pagamentos ao David (recibos) — 1 recibo de exemplo
  caixa_repasses_david: [],
  pre_vendas: [],
  pedidos: [],
  // BLOCO 95: fila fiscal de produtos vindos da XML (aba XML → Produtos)
  // BLOCO 193: seed do balanço (1 ENTRADA fornecedor + 1 SAÍDA terceiros)
  xml_importacoes: xmlImportacoesSeed,
  xml_itens: xmlItensSeed,
  // BLOCO 191: custos da empresa (Portal Financeiro)
  custos_empresa: custosEmpresaSeed,
  // BLOCO 207 (E2E): boletos vencidos do FALLBACK LOCAL do Portal de Cobranças
  // (2 boletos da venda sale-fila-001 / cli-1 Emporio Teste — vencidos há 12 e 3 dias)
  sales_boletos: [
    { id: 'sb-1', sale_id: 'sale-fila-001', seq: 1, valor: 350.75, vencimento: diaPassado(12), doc: null, cep: null, status: 'ATRASADO', codigo: 'mock-cob-1', seu_numero: 'DM-E2E-P1', linha: null, barras: null, pix: null, erro: null, emitido_em: new Date().toISOString(), pago_em: null, criado_em: new Date().toISOString() },
    { id: 'sb-2', sale_id: 'sale-fila-001', seq: 2, valor: 180, vencimento: diaPassado(3), doc: null, cep: null, status: 'A_RECEBER', codigo: null, seu_numero: 'DM-E2E-P2', linha: null, barras: null, pix: null, erro: null, emitido_em: null, pago_em: null, criado_em: new Date().toISOString() },
    // BLOCO 210 (E2E): divisão na venda VISÍVEL no histórico (sale-divida-001 /
    // Acougue 25.00) para validar o botão CANCELAR POR PARCELA no card —
    // boleto 1 ATIVO (A_RECEBER, com código) e boleto 2 ainda NAO_GERADO.
    { id: 'sb-3', sale_id: 'sale-divida-001', seq: 1, valor: 15, vencimento: diaPassado(-3), doc: null, cep: null, status: 'A_RECEBER', codigo: 'mock-cob-3', seu_numero: 'DM-E2E-D1', linha: null, barras: null, pix: null, erro: null, emitido_em: new Date().toISOString(), pago_em: null, criado_em: new Date().toISOString() },
    { id: 'sb-4', sale_id: 'sale-divida-001', seq: 2, valor: 10, vencimento: diaPassado(-10), doc: null, cep: null, status: 'NAO_GERADO', codigo: null, seu_numero: null, linha: null, barras: null, pix: null, erro: null, emitido_em: null, pago_em: null, criado_em: new Date().toISOString() },
  ],
};

// BLOCO 232 (E2E): CAIXA DO DAVID — fechamento anterior (-15d) para fixar o
// "desde" e 4 pagamentos (à vista dinheiro/pix + boleto pendente + boleto
// PAGO de venda gerada ANTES do fechamento = prova de que entra no recebido
// do período atual). Números esperados no resumo:
//   vista 5897.86 · gerado a prazo 2898.37 · recebido por boleto 1102 · pendente 2898.37 · totalGerado 8796.23
tables.caixa_fechamentos_geral.push({
  id: 'cfg-1',
  janela_inicio: new Date(Date.now() - 20 * 864e5).toISOString(),
  fechado_em: new Date(Date.now() - 15 * 864e5).toISOString(),
  fechado_por_id: 'adminuser',
  fechado_por_nome: 'Admin Teste',
  total_dinheiro: 100,
  total_pix: 50,
  total_deposito: 0,
  total_geral: 150,
  qtde_pagamentos: 2,
  observacao: 'Fechamento anterior (E2E)',
  // BLOCO 234: número do recibo de entrega (sequence no SQL real)
  recibo_numero: 1,
  pagamentos: [],
});
tables.caixa_pagamentos.push(
  { id: 'cp-1', criado_em: new Date(Date.now() - 5 * 864e5).toISOString(), origem: 'VENDA', sale_id: 'cpv-1', cliente: 'Mercado Gambino', vendedor: 'Deivid', metodo: 'DINHEIRO', valor: 3207.4, comprovante: null, detalhe: 'Venda à vista dinheiro — automático (trigger)', usuario_id: null, usuario_nome: 'AUTOMATICO (trigger)', fechamento_id: null, pago_em: null },
  { id: 'cp-2', criado_em: new Date(Date.now() - 4 * 864e5).toISOString(), origem: 'VENDA', sale_id: 'cpv-2', cliente: 'Posto Trevo da Rota', vendedor: 'Deivid', metodo: 'PIX', valor: 2690.46, comprovante: null, detalhe: 'Venda à vista pix — automático (trigger)', usuario_id: null, usuario_nome: 'AUTOMATICO (trigger)', fechamento_id: null, pago_em: null },
  { id: 'cp-3', criado_em: new Date(Date.now() - 3 * 864e5).toISOString(), origem: 'VENDA', sale_id: 'cpv-3', cliente: 'Sacolao Zimermann', vendedor: 'Deivid', metodo: 'BOLETO', valor: 2898.37, comprovante: null, detalhe: 'Boleto gerado na venda (a prazo) — venc. 03/12/2026', usuario_id: null, usuario_nome: 'AUTOMATICO (trigger)', fechamento_id: null, pago_em: null },
  { id: 'cp-4', criado_em: new Date(Date.now() - 40 * 864e5).toISOString(), origem: 'VENDA', sale_id: 'cpv-4', cliente: 'Missioneiro Atacado', vendedor: 'Deivid', metodo: 'BOLETO', valor: 1102, comprovante: null, detalhe: 'Boleto gerado na venda (a prazo) | Boleto PAGO — baixa automatica', usuario_id: null, usuario_nome: 'AUTOMATICO (trigger)', fechamento_id: null, pago_em: new Date(Date.now() - 2 * 864e5).toISOString() },
);
tables.caixa_repasses_david.push({
  id: 'rep-1',
  recibo_numero: 1,
  criado_em: new Date(Date.now() - 1 * 864e5).toISOString(),
  valor: 500,
  forma: 'DINHEIRO',
  observacao: 'Repasse de exemplo (E2E)',
  registrado_por_id: 'adminuser',
  registrado_por_nome: 'Admin Teste',
});

// BLOCO 210: headers CORS — o supabase-js roda NO BROWSER e quando a env do
// mock aponta para 127.0.0.1 enquanto o app abre em localhost, cada request
// vira CROSS-ORIGIN: sem estes headers nas RESPOSTAS (e no preflight OPTIONS)
// o browser bloqueia e a tela de login fica travada em "carregando usuários".
const CORS_HEADERS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': '*',
  'Access-Control-Allow-Methods': 'GET,POST,PATCH,PUT,DELETE,OPTIONS',
};

function json(data: any, status = 200) {
  return NextResponse.json(data, { status, headers: CORS_HEADERS });
}

// ---------- BLOCO 31: filtros PostgREST basicos ----------
function aplicarFiltros(rows: any[], params: URLSearchParams): any[] {
  let out = [...rows];
  // BLOCO 218 (correção do fechamento do PDV no E2E): `range` NÃO é filtro —
  // é o parâmetro de PAGINAÇÃO do PostgREST (.range() do fetchAllPages). Sem
  // o skip, TODA query paginada (clients/products/sales) voltava VAZIA no
  // mock, o guard de clients zerava a lista e o PDV fechava no meio da venda.
  for (const [key, raw] of params.entries()) {
    if (['select', 'order', 'limit', 'offset', 'range', 'on_conflict', 'apikey', 'columns'].includes(key)) continue;
    if (key === 'or' || key === 'and' || key === 'or=( Foto' ) continue;
    let val = raw;
    let negar = false;
    const m = val.match(/^(not\.)?(eq|neq|gt|gte|lt|lte|is|in|like|ilike)\.([\s\S]*)$/);
    let op = 'eq';
    if (m) { negar = !!m[1]; op = m[2]; val = m[3]; }
    out = out.filter(r => {
      let v = r[key];
      let ok = false;
      switch (op) {
        case 'is':
          ok = val === 'null' ? (v === null || v === undefined) : String(v) === val;
          break;
        case 'in': {
          const lista = val.replace(/^\(/, '').replace(/\)$/, '').split(',').map(s => s.replace(/^"|"$/g, '').trim());
          ok = lista.includes(String(v));
          break;
        }
        case 'gte': ok = String(v) >= val; break;
        case 'lte': ok = String(v) <= val; break;
        case 'gt': ok = String(v) > val; break;
        case 'lt': ok = String(v) < val; break;
        case 'neq': ok = String(v) !== val; break;
        // BLOCO 208: like com padrão PostgREST (só o que o sistema usa:
        // prefixo/contém com % — ex. imagem=like.https://z-cdn.chatglm.cn/%)
        case 'like': {
          if (val.startsWith('%') && val.endsWith('%')) ok = String(v ?? '').includes(val.slice(1, -1));
          else if (val.endsWith('%')) ok = String(v ?? '').startsWith(val.slice(0, -1));
          else if (val.startsWith('%')) ok = String(v ?? '').endsWith(val.slice(1));
          else ok = String(v) === val;
          break;
        }
        default: ok = String(v) === val;
      }
      return negar ? !ok : ok;
    });
  }
  const order = params.get('order');
  if (order) {
    const [col, dir] = order.split('.');
    out.sort((a, b) => {
      const av = String(a[col] ?? ''), bv = String(b[col] ?? '');
      const cmp = av < bv ? -1 : av > bv ? 1 : 0;
      return dir === 'desc' ? -cmp : cmp;
    });
  }
  return out;
}

// BLOCO 31: matcher generico col=eq.valor (DELETE usa sale_id, por exemplo)
// BLOCO 118: col=is.null também entra (PATCH do fechamento prende pagamentos abertos)
function linhasQueBatem(rows: any[], params: URLSearchParams): number[] {
  const eqs: [string, string][] = [];
  const isNulls: string[] = [];
  // BLOCO 215: `in.` também bate (update .in('id', ids) do fluxo fiscal) —
  // antes só eq/is existiam e o update marcava TODAS as linhas.
  const ins: [string, string[]][] = [];
  // BLOCO 234: `neq.` também bate — o FECHAR do caixa prende os pagamentos
  // com .is('fechamento_id', null).neq('metodo', 'BOLETO'); sem neq, o mock
  // travava TAMBÉM os boletos pendentes (em produção eles sobrevivem ao
  // fechamento) e o "A prazo" zerava errado no teste.
  const neqs: [string, string][] = [];
  for (const [key, val] of params.entries()) {
    const m = val.match(/^eq\.([\s\S]*)$/);
    if (m) eqs.push([key, m[1]]);
    const mi = val.match(/^is\.([\s\S]*)$/);
    if (mi && mi[1] === 'null') isNulls.push(key);
    const mi2 = val.match(/^in\.\(([\s\S]*)\)$/);
    if (mi2) ins.push([key, mi2[1].split(',').map(s => s.replace(/^"|"$/g, '').trim())]);
    const mn = val.match(/^neq\.([\s\S]*)$/);
    if (mn) neqs.push([key, mn[1]]);
  }
  const idx: number[] = [];
  rows.forEach((r, i) => {
    const isOk = isNulls.every(k => r[k] === null || r[k] === undefined);
    const inOk = ins.every(([k, lista]) => lista.includes(String(r[k])));
    const neqOk = neqs.every(([k, v]) => String(r[k]) !== v);
    if (isOk && inOk && neqOk && eqs.every(([k, v]) => String(r[k]) === v)) idx.push(i);
  });
  return idx;
}

async function handle(req: NextRequest, segments: string[]) {
  // trava de segurança: só em modo E2E
  if (process.env.NEXT_PUBLIC_E2E_MOCK !== '1') {
    return NextResponse.json({ error: 'mock desativado' }, { status: 404 });
  }

  // /rest/v1/rpc/<fn>
  if (segments[0] === 'rest' && segments[1] === 'v1' && segments[2] === 'rpc') {
    const fn = segments[3] || '';
    if (fn === 'processar_venda_v2') {
      // BLOCO 75: usa o BODY real — grava sale + sale_items e BAIXA A VAN
      // (tabela cargas), simulando o RPC de producao (pronta entrega).
      let b: any = {};
      try { b = await req.json(); } catch {}
      const saleId = `sale-${Date.now()}`;
      const venda = {
        id: saleId, vendedor_id: b?.p_vendedor_id ?? 'rota2user', client_id: b?.p_client_id ?? 'cli-1',
        valor_total: Number(b?.p_valor_total) || 0, valor_pago: Number(b?.p_valor_pago) || 0,
        metodo_pagamento: b?.p_metodo_pagamento ?? 'DINHEIRO',
        detalhe_pagamento: b?.p_detalhe_pagamento ?? '',
        status_pagamento: b?.p_status_pagamento ?? 'PAGO',
        data_venda: b?.p_data_venda ?? new Date().toISOString(),
        data_vencimento: b?.p_data_vencimento ?? null,
        tipo_venda: 'PRONTA', entrega_status: null, trocas: null, comprovante_foto: null,
        modo_nota: null,
      };
      tables.sales.push(venda);
      const itensRpc: any[] = Array.isArray(b?.p_itens) ? b.p_itens : [];
      for (const it of itensRpc) {
        const pid = String(it.produtoid ?? it.produtoId ?? '');
        const qtd = Number(it.quantidade) || 0;
        if (!pid || qtd <= 0) continue;
        tables.sale_items.push({
          id: `si-${saleId}-${pid}`, sale_id: saleId, produto_id: pid, product_id: pid,
          quantidade: qtd, preco_venda: Number(it.precovenda ?? it.precoVenda) || 0,
        });
        // Baixa da carga da van (pronta entrega — igual o RPC real)
        const rowVan = tables.cargas.find((c: any) => c.vendedor_id === venda.vendedor_id && c.produto_id === pid);
        if (rowVan) rowVan.quantidade = Math.max(0, (Number(rowVan.quantidade) || 0) - qtd);
      }
      return json(saleId);
    }
    return json(null);
  }

  // /rest/v1/<table>
  if (segments[0] === 'rest' && segments[1] === 'v1') {
    const table = segments[2] || '';
    if (!CATCH_TABLES.includes(table)) return json([], 200);
    const url = new URL(req.url);
    const params = url.searchParams;

    if (req.method === 'GET') {
      let rows = aplicarFiltros(tables[table], params);
      const wantsObject = (req.headers.get('accept') || '').includes('vnd.pgrst.object');
      if (wantsObject) {
        return new NextResponse(JSON.stringify(rows[0] ?? null), {
          status: rows.length > 0 ? 200 : 406,
          headers: { 'Content-Type': 'application/json', ...CORS_HEADERS },
        });
      }
      return new NextResponse(JSON.stringify(rows), {
        status: 200,
        headers: {
          'Content-Type': 'application/json',
          'Content-Range': `0-${Math.max(0, rows.length - 1)}/${rows.length}`,
          ...CORS_HEADERS,
        },
      });
    }

    if (req.method === 'POST') {
      let body: any = null;
      try { body = await req.json(); } catch {}
      const arr = Array.isArray(body) ? body : [body];
      // BLOCO 62: supabase-js .upsert() manda POST com Prefer resolution=merge-duplicates —
      // o save de Configuracoes usa isso; no mock, merge por id quando existir.
      const pref = req.headers.get('prefer') || '';
      if (pref.includes('resolution=merge-duplicates')) {
        arr.forEach((row: any) => {
          const rows = tables[table];
          const idx = rows.findIndex(r => String(r.id) === String(row.id));
          if (idx >= 0) rows[idx] = { ...rows[idx], ...row };
          else rows.push({ ...row, id: row.id ?? `${table}-novo-${Math.random().toString(36).slice(2, 8)}` });
        });
        return NextResponse.json(arr, { status: 201, headers: CORS_HEADERS });
      }
      // BLOCO 88: devolve os CLONES (com o id gerado) — antes devolvia `arr`
      // (payload original SEM id) e o .select() do insert recebia sale.id
      // undefined: sale_items gravava sem sale_id e o PATCH de reserva
      // (estoque_baixado) nao encontrava a venda.
      const clones: any[] = [];
      arr.forEach((row: any) => {
        const clone = { ...row };
        // BLOCO 87: daily_routes tem PK composta (vendedor_id, data) — o POST
        // emula o upsert do banco real: substitui a linha do par, nao empilha
        // duplicata (duplicata quebraria o .maybeSingle() do GET /api/daily-route).
        if (table === 'daily_routes') {
          const rows = tables[table];
          const idx = rows.findIndex(r => r.vendedor_id === clone.vendedor_id && r.data === clone.data);
          if (idx >= 0) rows[idx] = { ...rows[idx], ...clone };
          else rows.push(clone);
          return;
        }
        if (!clone.id) clone.id = `${table}-novo-${Math.random().toString(36).slice(2, 8)}`;
        // BLOCO 96: caixa_fechamentos tem UNIQUE (entregador_id, data) — o POST
        // emula o upsert do banco real (senao cada "Fechar caixa" empilhava
        // linhas e o caixa por entregador nunca zerava no mock).
        if (table === 'caixa_fechamentos') {
          const rows = tables[table];
          const idx = rows.findIndex(r => r.entregador_id === clone.entregador_id && r.data === clone.data);
          if (idx >= 0) rows[idx] = { ...rows[idx], ...clone };
          else rows.push(clone);
          return;
        }
        if (table === 'sales') {
          clone.valor_total = clone.valor_total ?? 0;
          clone.valor_pago = clone.valor_pago ?? 0;
          clone.metodo_pagamento = clone.metodo_pagamento ?? 'DINHEIRO';
          clone.detalhe_pagamento = clone.detalhe_pagamento ?? '';
          clone.status_pagamento = clone.status_pagamento ?? 'PENDENTE';
          clone.data_venda = clone.data_venda ?? new Date().toISOString();
          clone.tipo_venda = clone.tipo_venda ?? 'PRE_VENDA';
          clone.entrega_status = clone.entrega_status ?? 'PENDENTE';
          clone.trocas = clone.trocas ?? null;
          clone.comprovante_foto = clone.comprovante_foto ?? null;
          clone.modo_nota = clone.modo_nota ?? null; // BLOCO 29 (ROTA 2)
        }
        if (table === 'cargas_pendentes') {
          clone.status = clone.status ?? 'PENDENTE';
          // BLOCO 217: modo_nota saiu junto com a regra de ESTOQUE 1/2
        }
        // Defaults tipo PostgREST (colunas com DEFAULT now()/today no SQL real):
        // a conferencia do admin filtra entrega_eventos por criado_em de hoje —
        // sem o default, o evento ficava invisivel e a conferencia vazia.
        if (table === 'entrega_eventos') {
          clone.criado_em = clone.criado_em ?? new Date().toISOString();
        }
        if (table === 'caixa_fechamentos') {
          clone.data = clone.data ?? new Date().toISOString().slice(0, 10);
          clone.confirmado = clone.confirmado ?? false;
        }
        // BLOCO 118: defaults do caixa novo (timestamptz com DEFAULT now() no SQL real)
        if (table === 'caixa_pagamentos') {
          clone.criado_em = clone.criado_em ?? new Date().toISOString();
        }
        if (table === 'caixa_fechamentos_geral') {
          clone.fechado_em = clone.fechado_em ?? new Date().toISOString();
          // BLOCO 234: recibo de entrega — número sequencial (sequence no SQL real)
          const ultRecFe = (tables['caixa_fechamentos_geral'] || []).reduce((m: number, r: any) => Math.max(m, Number(r.recibo_numero || 0)), 0);
          clone.recibo_numero = clone.recibo_numero ?? ultRecFe + 1;
        }
        // BLOCO 232: repasses ao David (recibo_numero é identity no SQL real)
        if (table === 'caixa_repasses_david') {
          clone.criado_em = clone.criado_em ?? new Date().toISOString();
          const ultRec = (tables['caixa_repasses_david'] || []).reduce((m: number, r: any) => Math.max(m, Number(r.recibo_numero || 0)), 0);
          clone.recibo_numero = clone.recibo_numero ?? ultRec + 1;
          clone.forma = clone.forma ?? 'DINHEIRO';
        }
        // BLOCO 95: defaults da fila fiscal (criado_em vem do DEFAULT now() do SQL)
        if (table === 'xml_importacoes') {
          clone.criado_em = clone.criado_em ?? new Date().toISOString();
          clone.origem = clone.origem ?? 'UPLOAD';
        }
        if (table === 'xml_itens') {
          clone.criado_em = clone.criado_em ?? new Date().toISOString();
          clone.status = clone.status ?? 'PENDENTE';
        }
        tables[table].push(clone);
        clones.push(clone);
      });
      // BLOCO 40: supabase-js .single() pede OBJETO (Accept vnd.pgrst.object).
      // O insert da pre-venda usa .select(...).single() — sem isso o client
      // recebia array e o pedido mapeava vazio (cupom com R$ 0.00).
      const wantsObject = (req.headers.get('accept') || '').includes('vnd.pgrst.object');
      if (wantsObject) {
        return new NextResponse(JSON.stringify(clones[0] ?? null), {
          status: 201,
          headers: { 'Content-Type': 'application/json', ...CORS_HEADERS },
        });
      }
      return NextResponse.json(clones, { status: 201, headers: CORS_HEADERS });
    }

    // BLOCO 31: PATCH persistente com filtro col=eq.valor (ordem_entrega, editor...)
    // BLOCO 72: honra .single() (Accept vnd.pgrst.object) — o save de contato do
    // cliente usa update().select().single() e precisa da LINHA de volta.
    if (req.method === 'PATCH') {
      let body: any = {};
      try { body = await req.json(); } catch {}
      const rows = tables[table];
      const alvos = linhasQueBatem(rows, params);
      alvos.forEach(i => { rows[i] = { ...rows[i], ...body }; });
      const wantsObject = (req.headers.get('accept') || '').includes('vnd.pgrst.object');
      if (wantsObject) {
        return new NextResponse(JSON.stringify(alvos.length > 0 ? rows[alvos[0]] : null), {
          status: alvos.length > 0 ? 200 : 406,
          headers: { 'Content-Type': 'application/json', ...CORS_HEADERS },
        });
      }
      return NextResponse.json(alvos.length > 0 ? [body] : [], { status: 200, headers: CORS_HEADERS });
    }

    // BLOCO 31: DELETE persistente com filtro col=eq.valor (itens do editor)
    if (req.method === 'DELETE') {
      const rows = tables[table];
      const alvos = new Set(linhasQueBatem(rows, params));
      tables[table] = rows.filter((_, i) => !alvos.has(i));
      return json([], 200);
    }

    return json('ok');
  }

  return json({ error: 'mock: caminho desconhecido' }, 404);
}

export async function GET(req: NextRequest, ctx: { params: Promise<{ path: string[] }> }) {
  return handle(req, (await ctx.params).path || []);
}
export async function POST(req: NextRequest, ctx: { params: Promise<{ path: string[] }> }) {
  return handle(req, (await ctx.params).path || []);
}
export async function PATCH(req: NextRequest, ctx: { params: Promise<{ path: string[] }> }) {
  return handle(req, (await ctx.params).path || []);
}
export async function DELETE(req: NextRequest, ctx: { params: Promise<{ path: string[] }> }) {
  return handle(req, (await ctx.params).path || []);
}
// BLOCO 210: preflight do supabase-js — quando o app abre em localhost e a
// env aponta para 127.0.0.1 o browser trata como CROSS-ORIGIN e exige os
// headers CORS na resposta do OPTIONS (sem isso a tela de login ficava
// travada em "carregando usuários").
export async function OPTIONS() {
  return new NextResponse(null, { status: 204, headers: CORS_HEADERS });
}

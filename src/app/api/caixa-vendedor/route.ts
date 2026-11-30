import { NextRequest, NextResponse } from 'next/server';
import { getServiceClient, isServerSupabaseConfigured, devBridge } from '@/lib/serverSupabase';
import { sessionFromRequest, isAdminSession } from '@/lib/session';
// BLOCO 248: cache leve + Cache-Control max-age (BLOCO 249) para o polling não queimar o plano free
import { chaveCache, lerCacheLeve, respostaDoCacheLeve, respostaLeve, invalidarCacheLeve } from '@/lib/httpLeve';

/**
 * BLOCO 251 — CAIXA POR VENDEDOR SIMPLES (regra final do dono, 29/11/2026):
 *   "eu quero um caixa simples fechado de periodo a periodo pelo admin,
 *    onde ele tera o filtro de vendedores e clicando em cima do vendedor
 *    vera seu caixa em dinheiro e pix, quando o admin fechar o caixa gera
 *    um recibo e assim o caixa zera! VENDA A PRAZO NAO ENTRAM nesse sistema!
 *    APENAS VENDAS A VISTA FEITA NA PRONTA ENTREGA porque vendas na
 *    pre-venda fecha caixa na pre-venda!"
 *
 * REGRAS 251 (substituem o 246):
 *   - O caixa por vendedor mostra SOMENTE recebimentos À VISTA (Dinheiro/Pix/
 *     Depósito) PAGO de vendas de PRONTA ENTREGA (tipo_venda <> 'PRE_VENDA').
 *   - VENDA A PRAZO (boleto) NÃO entra — nem pendente, nem recebida.
 *   - À vista da PRÉ-VENDA NÃO entra (fecha caixa na pré-venda).
 *   - FECHAR é exclusivo do ADMIN: snapshot em caixa_fechamentos_vendedor com
 *     RECIBO DE ENTREGA numerado, trava o à vista do vendedor e ZERA o
 *     período (novo período começa vazio).
 *   - RECIBO INDIVIDUAL de cada recebimento: recibo_numero do ledger (SQL 251),
 *     clicável na lista — reimpressão é sempre a MESMA via.
 *
 * Fonte dos dados:
 *   - TRIGGER SQL trg_caixa_vendedor_sales v2 (SQL 251) grava o à vista PAGO
 *     pronta entrega de TODOS os vendedores (idempotente por
 *     sale_id+metodo+valor — coexiste com a trigger do Deivid/244).
 *   - BACKFILL idempotente de 90 dias no GET e no FECHAR — rede de segurança
 *     caso a trigger não tenha rodado (a lição do caixa do Deivid: sem SQL
 *     rodado, a tela mostrava R$ 0 pra sempre).
 *   - POST mantém só FECHAR e EXCLUIR (correção do ledger pelo admin) —
 *     lançamento manual e repasse saíram junto com a tela simples (251).
 *
 * SQL pendente (251): banner amigável apontando /bloco251-caixa-vendedor.sql.
 */

const round2 = (v: number) => Math.round(v * 100) / 100;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DIAS_BACKFILL = 90;

// Colunas novas do BLOCO 246/251 podem ainda não existir (SQL pendente) — o
// mesmo padrão do /api/caixa: cache por instância + fallback automático no 42703.
let reciboIndOkCache: boolean | null = null;
let vendedorIdOkCache: boolean | null = null;

function erroColunaFaltando(e: any): boolean {
  const code = String(e?.code || e?.details?.code || '');
  return code === '42703' || /pago_em|recibo_numero|vendedor_id|does not exist|schema cache/i.test(String(e?.message || ''));
}

function sqlFaltando(e: any): boolean {
  const msg = String(e?.message || '');
  const code = String(e?.code || '');
  return code === '42P01' || code === 'PGRST205' || /caixa_pagamentos|caixa_fechamentos_vendedor|does not exist|schema cache/i.test(msg);
}

/** Filtro do vendedor: casamento por ID OU nome (à prova de renome). */
function filtroVendedor(vid: string, nome: string): string {
  const nomeEsc = String(nome || '').replace(/['"\\()]/g, '');
  return `vendedor_id.eq.${vid},vendedor.eq.${nomeEsc}`;
}

/** Seleciona o vendedor alvo: ADMIN/SECRETARIO pela query, VENDEDOR o próprio. */
async function resolverVendedorAlvo(
  supabase: any,
  perfil: string,
  sub: string,
  vendedorIdQuery: string | null
): Promise<{ ok: true; id: string; nome: string; rota?: string | null } | { ok: false; erro: string; status: number }> {
  if (perfil === 'VENDEDOR') {
    const { data: u, error } = await supabase
      .from('app_users')
      .select('id, nome, rota')
      .eq('id', sub)
      .limit(1)
      .maybeSingle();
    if (error) return { ok: false, erro: 'Erro ao carregar o vendedor.', status: 500 };
    if (!u) return { ok: false, erro: 'Vendedor nao encontrado.', status: 404 };
    return { ok: true, id: String(u.id), nome: String(u.nome || ''), rota: u.rota || null };
  }
  const alvo = String(vendedorIdQuery || '').trim();
  if (!UUID_RE.test(alvo)) {
    return { ok: false, erro: 'Escolha um vendedor para ver o caixa.', status: 400 };
  }
  const { data: u, error } = await supabase
    .from('app_users')
    .select('id, nome, rota')
    .eq('id', alvo)
    .limit(1)
    .maybeSingle();
  if (error) return { ok: false, erro: 'Erro ao carregar o vendedor.', status: 500 };
  if (!u) return { ok: false, erro: 'Vendedor nao encontrado.', status: 404 };
  return { ok: true, id: String(u.id), nome: String(u.nome || ''), rota: u.rota || null };
}

async function carregarVendedores(supabase: any): Promise<any[]> {
  const { data: vs } = await supabase
    .from('app_users')
    .select('id, nome, rota')
    .eq('perfil', 'VENDEDOR')
    .eq('ativo', true)
    .order('nome', { ascending: true });
  return (vs || []).map((v: any) => ({ id: String(v.id), nome: String(v.nome || ''), rota: v.rota || null }));
}

// ---------------------------------------------------------------------------
// BACKFILL idempotente (REGRAS 251): garante que TODO à vista PAGO de PRONTA
// ENTREGA dos últimos 90 dias do vendedor esteja no ledger. Sem a prazo,
// sem pré-venda. Regra de duplicidade idêntica à trigger (sale_id + metodo +
// valor).
// ---------------------------------------------------------------------------
async function backfillVendedor(supabase: any, vid: string, nome: string): Promise<void> {
  try {
    const desde90 = new Date(Date.now() - DIAS_BACKFILL * 24 * 3600 * 1000).toISOString();

    const { data: sales, error: sErr } = await supabase
      .from('sales')
      .select('id, data_venda, client_id, valor_total, valor_pago, metodo_pagamento, status_pagamento, tipo_venda')
      .eq('vendedor_id', vid)
      .gte('data_venda', desde90)
      .order('data_venda', { ascending: false })
      .limit(400);
    if (sErr || !sales || sales.length === 0) return;

    // BLOCO 251: só à vista PAGO de pronta entrega (A_PRAZO e PRE_VENDA fora).
    const util = (sales as any[]).filter((s) => {
      const m = String(s.metodo_pagamento || '').toUpperCase();
      const st = String(s.status_pagamento || '').toUpperCase();
      const tv = String(s.tipo_venda || 'PRONTA').toUpperCase();
      if (tv === 'PRE_VENDA') return false;
      return ['DINHEIRO', 'PIX', 'DEPOSITO'].includes(m) && st === 'PAGO';
    });
    if (util.length === 0) return;

    // O que JÁ está no ledger do vendedor (janela igual) — idempotência
    const { data: jaNoLedger } = await supabase
      .from('caixa_pagamentos')
      .select('sale_id, metodo, valor')
      .or(filtroVendedor(vid, nome))
      .gte('criado_em', desde90)
      .limit(2000);
    const chaves = new Set<string>(
      (jaNoLedger || []).map((l: any) => `${l.sale_id}|${String(l.metodo || '').toUpperCase()}|${Number(l.valor || 0).toFixed(2)}`)
    );

    // Nomes dos clientes (1 query só)
    const clientIds = Array.from(new Set(util.map((s) => String(s.client_id || '')).filter(Boolean)));
    const nomes = new Map<string, string>();
    if (clientIds.length > 0) {
      const { data: cl } = await supabase
        .from('clients')
        .select('id, nome_fantasia')
        .in('id', clientIds);
      for (const c of cl || []) nomes.set(String(c.id), String(c.nome_fantasia || ''));
    }

    const faltantes = util
      .map((s) => {
        const metodo = String(s.metodo_pagamento || '').toUpperCase();
        const valor = round2(Number(Number(s.valor_pago) !== 0 ? s.valor_pago : s.valor_total || 0));
        return { s, metodo, valor };
      })
      // duplicidade idêntica à trigger (sale_id|metodo|valor):
      .filter(({ s, metodo, valor }) => valor > 0 && !chaves.has(`${s.id}|${metodo}|${valor.toFixed(2)}`))
      .map(({ s, metodo, valor }) => ({
        criado_em: s.data_venda,
        origem: 'VENDA',
        metodo,
        valor,
        sale_id: String(s.id),
        cliente: nomes.get(String(s.client_id || '')) || null,
        vendedor: nome,
        vendedor_id: vid,
        detalhe: `Venda à vista ${metodo.toLowerCase()} recebida na pronta entrega — backfill 251`,
        usuario_nome: 'BACKFILL bloco 251',
      }));
    if (faltantes.length > 0) {
      await supabase.from('caixa_pagamentos').insert(faltantes);
    }
  } catch {
    // best-effort: nunca quebra o GET/FECHAR por causa do backfill
  }
}

// ---------------------------------------------------------------------------
// VISÃO LISTA (?visao=lista, gestor): totais ABERTOS por vendedor em 1 query
// leve no ledger (4 colunas) — alimenta os cards do filtro de vendedores.
// ---------------------------------------------------------------------------
async function visaoLista(supabase: any): Promise<any> {
  const vendedores = await carregarVendedores(supabase);

  const q = (porId: boolean) =>
    supabase
      .from('caixa_pagamentos')
      .select(porId ? 'vendedor_id, vendedor, metodo, valor' : 'vendedor, metodo, valor')
      .is('fechamento_id', null)
      .in('metodo', ['DINHEIRO', 'PIX', 'DEPOSITO'])
      .limit(5000);
  let { data: linhas, error: lErr } = await q(vendedorIdOkCache !== false);
  if (lErr && erroColunaFaltando(lErr) && vendedorIdOkCache !== false) {
    vendedorIdOkCache = false;
    ({ data: linhas, error: lErr } = await q(false));
  }
  // Tabela pode nem existir ainda (SQL 118 pendente) — devolve zeros.
  const idPorNome = new Map(vendedores.map((v: any) => [String(v.nome || '').trim().toLowerCase(), String(v.id)]));
  const acc = new Map<string, { dinheiro: number; pix: number; deposito: number; qtde: number }>();
  for (const l of linhas || []) {
    let vid = (l as any).vendedor_id ? String((l as any).vendedor_id) : '';
    if (!vid && l.vendedor) {
      vid = idPorNome.get(String(l.vendedor).trim().toLowerCase()) || '';
      if (!vid) continue; // linha sem vendedor ativo conhecido — não exibe
    } else if (!vid) {
      continue;
    }
    const a = acc.get(vid) || { dinheiro: 0, pix: 0, deposito: 0, qtde: 0 };
    const v = Number(l.valor || 0);
    const m = String(l.metodo || '').toUpperCase();
    if (m === 'DINHEIRO') a.dinheiro += v;
    else if (m === 'PIX') a.pix += v;
    else a.deposito += v;
    a.qtde += 1;
    acc.set(vid, a);
  }
  const lista = vendedores.map((v: any) => {
    const a = acc.get(String(v.id)) || { dinheiro: 0, pix: 0, deposito: 0, qtde: 0 };
    const dinheiro = round2(a.dinheiro);
    const pix = round2(a.pix);
    const deposito = round2(a.deposito);
    return {
      ...v,
      abertoDinheiro: dinheiro,
      abertoPix: pix,
      abertoDeposito: deposito,
      abertoTotal: round2(dinheiro + pix + deposito),
      qtdeAberta: a.qtde,
    };
  });
  return lista;
}

export async function GET(req: NextRequest) {
  if (!isServerSupabaseConfigured()) {
    const bridged = await devBridge(req);
    if (bridged) return bridged;
    return NextResponse.json({ ok: false, error: 'Servidor nao configurado.' }, { status: 503 });
  }
  const session = sessionFromRequest(req);
  if (!session) return NextResponse.json({ ok: false, error: 'Sessao expirada. Entre novamente.' }, { status: 401 });
  if (!['ADMIN', 'SECRETARIO', 'VENDEDOR'].includes(session.perfil)) {
    return NextResponse.json({ ok: false, error: 'Acesso restrito.' }, { status: 403 });
  }

  const supabase = getServiceClient();
  try {
    const url = new URL(req.url);
    const visao = String(url.searchParams.get('visao') || '').toLowerCase();

    // SQL 246/251 pendente? A tela continua funcionando (ledger + backfill),
    // só FECHAR/recibo de entrega numerado precisa da tabela nova.
    const probeFec = await supabase.from('caixa_fechamentos_vendedor').select('id').limit(1);
    const sqlOk = !probeFec.error;

    // BLOCO 248/249: cache leve 45 s + max-age no browser — mesmo escudo do
    // /api/caixa contra o polling de 60 s (log ingestion + egress do free).
    const ck = chaveCache('cxv', session.sub, (visao || 'caixa') + '|' + (url.searchParams.get('vendedorId') || ''));
    const hit = lerCacheLeve(ck);
    if (hit) return respostaDoCacheLeve(req, hit);

    // ---------------- VISÃO LISTA (gestor, filtro de vendedores) ----------------
    if (visao === 'lista') {
      if (session.perfil === 'VENDEDOR') {
        return NextResponse.json({ ok: false, error: 'Acesso restrito.' }, { status: 403 });
      }
      const vendedores = await visaoLista(supabase);
      return respostaLeve(req, ck, 45_000, { ok: true, visaoLista: true, sqlOk, vendedores });
    }

    // ---------------- CAIXA DE UM VENDEDOR ----------------
    const alvo = await resolverVendedorAlvo(supabase, session.perfil, String(session.sub), url.searchParams.get('vendedorId'));
    if (!alvo.ok) {
      // ADMIN/SECRETARIO sem escolha ainda (primeira carga): devolve a lista
      // COM os totais abertos (cards do filtro) — em vez de 400 na cara.
      if (alvo.status === 400 && session.perfil !== 'VENDEDOR') {
        const vendedores = await visaoLista(supabase);
        return respostaLeve(req, ck, 45_000, { ok: true, precisaEscolher: true, sqlOk, vendedores });
      }
      return NextResponse.json({ ok: false, error: alvo.erro }, { status: alvo.status });
    }
    const vid = alvo.id;
    const vnome = alvo.nome;

    // Rede de segurança: garante ledger completo do vendedor (idempotente)
    await backfillVendedor(supabase, vid, vnome);

    // ------------------------------------------------------------------
    // LEDGER ABERTO do vendedor: SOMENTE à vista (Dinheiro/Pix/Depósito).
    // BLOCO 251: boleto/a prazo NÃO entra mais no caixa por vendedor.
    // ------------------------------------------------------------------
    const camposPg = reciboIndOkCache === false
      ? 'id, criado_em, origem, sale_id, cliente, vendedor, metodo, valor, detalhe, usuario_nome'
      : 'id, criado_em, origem, sale_id, cliente, vendedor, metodo, valor, detalhe, usuario_nome, recibo_numero';

    let vistaRes: any = await supabase
      .from('caixa_pagamentos')
      .select(camposPg)
      .is('fechamento_id', null)
      .in('metodo', ['DINHEIRO', 'PIX', 'DEPOSITO'])
      .or(filtroVendedor(vid, vnome))
      .order('criado_em', { ascending: true })
      .limit(600);
    if (vistaRes.error && erroColunaFaltando(vistaRes.error) && reciboIndOkCache !== false) {
      reciboIndOkCache = false;
      vistaRes = await supabase
        .from('caixa_pagamentos')
        .select('id, criado_em, origem, sale_id, cliente, vendedor, metodo, valor, detalhe, usuario_nome')
        .is('fechamento_id', null)
        .in('metodo', ['DINHEIRO', 'PIX', 'DEPOSITO'])
        .or(filtroVendedor(vid, vnome))
        .order('criado_em', { ascending: true })
        .limit(600);
    }
    if (vistaRes.error && sqlFaltando(vistaRes.error)) {
      return NextResponse.json({ ok: false, error: 'Banco desatualizado: rode o SQL do Bloco 251 (caixa por vendedor).' }, { status: 503 });
    }
    if (vistaRes.error && erroColunaFaltando(vistaRes.error) && vendedorIdOkCache !== false) {
      // vendedor_id ainda não existe (SQL pendente): retry só pelo nome
      vendedorIdOkCache = false;
      vistaRes = await supabase
        .from('caixa_pagamentos')
        .select('id, criado_em, origem, sale_id, cliente, vendedor, metodo, valor, detalhe, usuario_nome')
        .is('fechamento_id', null)
        .in('metodo', ['DINHEIRO', 'PIX', 'DEPOSITO'])
        .eq('vendedor', vnome)
        .order('criado_em', { ascending: true })
        .limit(600);
    }
    if (vistaRes.error) throw vistaRes.error;

    const pags = (vistaRes.data || []) as any[];

    const totais = { dinheiro: 0, pix: 0, deposito: 0, total: 0 };
    for (const p of pags) {
      const v = Number(p.valor || 0);
      const m = String(p.metodo || '').toUpperCase();
      if (m === 'DINHEIRO') totais.dinheiro += v;
      else if (m === 'PIX') totais.pix += v;
      else if (m === 'DEPOSITO') totais.deposito += v;
    }
    totais.dinheiro = round2(totais.dinheiro);
    totais.pix = round2(totais.pix);
    totais.deposito = round2(totais.deposito);
    totais.total = round2(totais.dinheiro + totais.pix + totais.deposito);

    // Janela do caixa: último fechamento DO VENDEDOR
    let desdeISO: string | null = null;
    if (sqlOk) {
      const { data: ultimo } = await supabase
        .from('caixa_fechamentos_vendedor')
        .select('fechado_em')
        .eq('vendedor_id', vid)
        .order('fechado_em', { ascending: false })
        .limit(1);
      desdeISO = ultimo?.[0]?.fechado_em || null;
    }

    // Histórico de fechamentos DO VENDEDOR (recibo de entrega reimprimível)
    let historico: any[] = [];
    if (sqlOk) {
      const { data: hist, error: histErr } = await supabase
        .from('caixa_fechamentos_vendedor')
        .select('id, vendedor_nome, fechado_em, fechado_por_nome, total_dinheiro, total_pix, total_deposito, total_geral, qtde_pagamentos, observacao, janela_inicio, recibo_numero')
        .eq('vendedor_id', vid)
        .order('fechado_em', { ascending: false })
        .limit(60);
      if (!histErr) {
        historico = (hist || []).map((f: any) => ({
          id: f.id,
          vendedorNome: f.vendedor_nome,
          fechadoEm: f.fechado_em,
          fechadoPorNome: f.fechado_por_nome,
          janelaInicio: f.janela_inicio || null,
          reciboNumero: f.recibo_numero ? Number(f.recibo_numero) : null,
          totais: {
            dinheiro: Number(f.total_dinheiro || 0),
            pix: Number(f.total_pix || 0),
            deposito: Number(f.total_deposito || 0),
            total: Number(f.total_geral || 0),
          },
          qtdePagamentos: Number(f.qtde_pagamentos || 0),
          observacao: f.observacao,
        }));
      }
    }

    // Lista de vendedores COM totais abertos (filtro do gestor)
    let vendedores: any[] = [];
    if (session.perfil !== 'VENDEDOR') {
      vendedores = await visaoLista(supabase);
    }

    const mapPag = (p: any) => ({
      id: p.id,
      criadoEm: p.criado_em,
      origem: p.origem,
      saleId: p.sale_id,
      cliente: p.cliente,
      vendedor: p.vendedor,
      metodo: p.metodo,
      valor: Number(p.valor || 0),
      detalhe: p.detalhe,
      usuarioNome: p.usuario_nome,
      reciboNumero: (p as any).recibo_numero ? Number((p as any).recibo_numero) : null,
    });

    return respostaLeve(req, ck, 45_000, {
      ok: true,
      precisaEscolher: false,
      sqlOk,
      vendedor: { id: vid, nome: vnome, rota: alvo.rota || null },
      vendedores,
      aberto: {
        desde: desdeISO,
        pagamentos: pags.map(mapPag),
        totais,
      },
      historico,
    });
  } catch (e: any) {
    console.error('[api/caixa-vendedor][GET] erro:', e?.message);
    return NextResponse.json({ ok: false, error: 'Erro ao carregar o caixa do vendedor.' }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  if (!isServerSupabaseConfigured()) {
    const bridged = await devBridge(req);
    if (bridged) return bridged;
    return NextResponse.json({ ok: false, error: 'Servidor nao configurado.' }, { status: 503 });
  }
  const session = sessionFromRequest(req);
  if (!session) return NextResponse.json({ ok: false, error: 'Sessao expirada. Entre novamente.' }, { status: 401 });
  if (!['ADMIN', 'SECRETARIO', 'VENDEDOR'].includes(session.perfil)) {
    return NextResponse.json({ ok: false, error: 'Acesso restrito.' }, { status: 403 });
  }

  const supabase = getServiceClient();
  try {
    const body = await req.json();
    const acao = String(body.acao || '').toUpperCase();
    // BLOCO 248: mutação derruba o cache (GET e o do /api/caixa não se
    // misturam — prefixos distintos cxv| e cx|).
    invalidarCacheLeve('cxv|');

    // ---------------- EXCLUIR (correção do ledger aberto) ----------------
    if (acao === 'EXCLUIR') {
      if (!isAdminSession(req) && session.perfil !== 'SECRETARIO') {
        return NextResponse.json({ ok: false, error: 'Somente admin/secretario excluem registro do caixa.' }, { status: 403 });
      }
      const idExcluir = String(body.id || '').trim();
      if (!UUID_RE.test(idExcluir)) {
        return NextResponse.json({ ok: false, error: 'Registro invalido.' }, { status: 400 });
      }
      const { data: rowEx, error: rowExErr } = await supabase
        .from('caixa_pagamentos')
        .select('id, origem, metodo, valor, cliente, vendedor, sale_id, fechamento_id')
        .eq('id', idExcluir)
        .limit(1)
        .maybeSingle();
      if (rowExErr && sqlFaltando(rowExErr)) {
        return NextResponse.json({ ok: false, error: 'Banco desatualizado: rode o SQL do Bloco 251 (caixa por vendedor).' }, { status: 503 });
      }
      if (rowExErr) throw rowExErr;
      if (!rowEx) return NextResponse.json({ ok: false, error: 'Registro nao encontrado no caixa.' }, { status: 404 });
      if (rowEx.fechamento_id) {
        return NextResponse.json({ ok: false, error: 'Esse registro já está em um caixa FECHADO — histórico imutável.' }, { status: 409 });
      }
      const { error: delErr } = await supabase
        .from('caixa_pagamentos')
        .delete()
        .eq('id', idExcluir)
        .is('fechamento_id', null);
      if (delErr) throw delErr;
      return NextResponse.json({
        ok: true,
        excluido: {
          id: rowEx.id,
          origem: rowEx.origem,
          metodo: rowEx.metodo,
          valor: Number(rowEx.valor || 0),
          cliente: rowEx.cliente,
          vendedor: rowEx.vendedor,
          saleId: rowEx.sale_id,
        },
      });
    }

    // ---------------- FECHAR (snapshot POR vendedor) — ADMIN ----------------
    // O FECHAR trava SOMENTE o à vista (Dinheiro/Pix/Depósito) do vendedor e
    // ZERA o período — regra 251: a prazo não existe nesse caixa, então o
    // fechamento entrega TUDO que está aberto na tela.
    if (acao === 'FECHAR') {
      if (!isAdminSession(req)) {
        return NextResponse.json({ ok: false, error: 'Somente o admin fecha o caixa.' }, { status: 403 });
      }
      const vid = String(body.vendedorId || '');
      if (!UUID_RE.test(vid)) return NextResponse.json({ ok: false, error: 'Vendedor invalido.' }, { status: 400 });
      const { data: u, error: uErr } = await supabase.from('app_users').select('nome').eq('id', vid).limit(1).maybeSingle();
      if (uErr || !u) return NextResponse.json({ ok: false, error: 'Vendedor nao encontrado.' }, { status: 404 });
      const vnome = String((u as any).nome || '');

      const probeFec = await supabase.from('caixa_fechamentos_vendedor').select('id').limit(1);
      if (probeFec.error && sqlFaltando(probeFec.error)) {
        return NextResponse.json({ ok: false, error: 'Banco desatualizado: rode o SQL do Bloco 251 (caixa por vendedor).' }, { status: 503 });
      }
      if (probeFec.error) throw probeFec.error;

      // Backfill ANTES de fechar: o snapshot precisa bater com o real
      await backfillVendedor(supabase, vid, vnome);

      const q = (limite: number, comRecibo: boolean) => {
        const sel = comRecibo
          ? 'id, criado_em, origem, sale_id, cliente, vendedor, metodo, valor, detalhe, usuario_nome, recibo_numero'
          : 'id, criado_em, origem, sale_id, cliente, vendedor, metodo, valor, detalhe, usuario_nome';
        return supabase
          .from('caixa_pagamentos')
          .select(sel)
          .is('fechamento_id', null)
          .in('metodo', ['DINHEIRO', 'PIX', 'DEPOSITO'])
          .or(filtroVendedor(vid, vnome))
          .order('criado_em', { ascending: true })
          .limit(limite);
      };
      let rows: any; let rowsErr: any;
      ({ data: rows, error: rowsErr } = await q(5000, reciboIndOkCache !== false));
      if (rowsErr && erroColunaFaltando(rowsErr) && reciboIndOkCache !== false) {
        reciboIndOkCache = false;
        ({ data: rows, error: rowsErr } = await q(5000, false));
      }
      if (rowsErr && erroColunaFaltando(rowsErr) && vendedorIdOkCache !== false) {
        vendedorIdOkCache = false;
        ({ data: rows, error: rowsErr } = await supabase
          .from('caixa_pagamentos')
          .select('id, criado_em, origem, sale_id, cliente, vendedor, metodo, valor, detalhe, usuario_nome')
          .is('fechamento_id', null)
          .in('metodo', ['DINHEIRO', 'PIX', 'DEPOSITO'])
          .eq('vendedor', vnome)
          .order('criado_em', { ascending: true })
          .limit(5000));
      }
      if (rowsErr) throw rowsErr;

      const trava = ((rows || []) as any[]);
      const totais = { dinheiro: 0, pix: 0, deposito: 0, total: 0 };
      for (const p of trava) {
        const v = Number(p.valor || 0);
        const m = String(p.metodo || '').toUpperCase();
        if (m === 'DINHEIRO') totais.dinheiro += v;
        else if (m === 'PIX') totais.pix += v;
        else if (m === 'DEPOSITO') totais.deposito += v;
      }
      totais.dinheiro = round2(totais.dinheiro);
      totais.pix = round2(totais.pix);
      totais.deposito = round2(totais.deposito);
      totais.total = round2(totais.dinheiro + totais.pix + totais.deposito);

      let nomeAdmin: string | null = null;
      if (session.sub && !/^ADMIN$/.test(session.sub)) {
        const { data: uu } = await supabase.from('app_users').select('nome').eq('id', session.sub).limit(1).maybeSingle();
        nomeAdmin = (uu as any)?.nome || null;
      }

      const observacao = String(body.observacao || '').slice(0, 300) || null;

      // Janela: último fechamento DO VENDEDOR -> primeira entrada à vista aberta
      const { data: ultimo } = await supabase
        .from('caixa_fechamentos_vendedor')
        .select('fechado_em')
        .eq('vendedor_id', vid)
        .order('fechado_em', { ascending: false })
        .limit(1);
      const janelaInicio = trava.length > 0 ? trava[0].criado_em : (ultimo?.[0]?.fechado_em || null);

      const { data: fech, error: fErr } = await supabase
        .from('caixa_fechamentos_vendedor')
        .insert({
          vendedor_id: vid,
          vendedor_nome: vnome,
          janela_inicio: janelaInicio,
          fechado_por_id: session.sub,
          fechado_por_nome: nomeAdmin,
          total_dinheiro: totais.dinheiro,
          total_pix: totais.pix,
          total_deposito: totais.deposito,
          total_geral: totais.total,
          qtde_pagamentos: trava.length,
          observacao,
          // Snapshot rastreável — tudo que foi travado no fechamento
          pagamentos: trava.map((p) => ({
            pid: p.id,
            criado_em: p.criado_em,
            origem: p.origem,
            sale_id: p.sale_id,
            cliente: p.cliente,
            metodo: p.metodo,
            valor: Number(p.valor || 0),
            detalhe: p.detalhe,
            recibo_numero: (p as any).recibo_numero || null,
            usuario_nome: p.usuario_nome,
          })),
        })
        .select('id, fechado_em, total_geral, recibo_numero, janela_inicio, total_dinheiro, total_pix, total_deposito, qtde_pagamentos')
        .single();
      if (fErr && sqlFaltando(fErr)) {
        return NextResponse.json({ ok: false, error: 'Banco desatualizado: rode o SQL do Bloco 251 (caixa por vendedor).' }, { status: 503 });
      }
      if (fErr) throw fErr;

      // ZERA: prende o à vista DO VENDEDOR no fechamento (novo período começa vazio)
      const upd = supabase
        .from('caixa_pagamentos')
        .update({ fechamento_id: fech.id })
        .is('fechamento_id', null)
        .in('metodo', ['DINHEIRO', 'PIX', 'DEPOSITO'])
        .or(filtroVendedor(vid, vnome));
      const { error: upErr } = await upd;
      if (upErr && erroColunaFaltando(upErr) && vendedorIdOkCache !== false) {
        vendedorIdOkCache = false;
        const { error: upErr2 } = await supabase
          .from('caixa_pagamentos')
          .update({ fechamento_id: fech.id })
          .is('fechamento_id', null)
          .in('metodo', ['DINHEIRO', 'PIX', 'DEPOSITO'])
          .eq('vendedor', vnome);
        if (upErr2) throw upErr2;
      } else if (upErr) {
        throw upErr;
      }

      return NextResponse.json({
        ok: true,
        fechamento: {
          id: fech.id,
          vendedorNome: vnome,
          fechadoEm: fech.fechado_em,
          totalGeral: Number(fech.total_geral || 0),
          qtde: trava.length,
          reciboNumero: (fech as any).recibo_numero ? Number((fech as any).recibo_numero) : null,
          janelaInicio: (fech as any).janela_inicio || janelaInicio || null,
          dinheiro: totais.dinheiro,
          pix: totais.pix,
          deposito: totais.deposito,
          total: totais.total,
          fechadoPorNome: nomeAdmin,
        },
      });
    }

    return NextResponse.json({ ok: false, error: 'Acao desconhecida.' }, { status: 400 });
  } catch (e: any) {
    console.error('[api/caixa-vendedor][POST] erro:', e?.message);
    return NextResponse.json({ ok: false, error: 'Erro no caixa do vendedor. Tente novamente.' }, { status: 500 });
  }
}

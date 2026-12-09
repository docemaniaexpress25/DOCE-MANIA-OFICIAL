import { NextRequest, NextResponse } from 'next/server';
import { getServiceClient, isServerSupabaseConfigured, devBridge } from '@/lib/serverSupabase';
import { sessionFromRequest } from '@/lib/session';
// BLOCO 248: cache leve para o polling do badge não queimar o plano free
import { chaveCache, lerCacheLeve, respostaDoCacheLeve, respostaLeve, invalidarCacheLeve } from '@/lib/httpLeve';
// BLOCO 270: PDF A4 do boleto direto do Banco Inter
import { isInterConfigured, recuperarPdf } from '@/lib/interBoleto';

/**
 * BLOCO 270 — ABA COBRANÇAS DO VENDEDOR (regra do dono):
 *   "quem cobra boleto atrasado é o vendedor que fez a venda — 3 dias após o
 *    vencimento aparece numa aba para o vendedor cobrar; nela ele vê a venda,
 *    compartilha o boleto A4, imprime o mini boleto, entre outras opções."
 *
 * Fonte de dados LOCAL (rápida e sem depender do Inter):
 *   - PARCELAS novas: sales_boletos (status vivo + vencimento atrasado 3+ dias)
 *   - BOLETO ÚNICO legado: sales.inter_boleto_* (mesma regra)
 * Status vivos = tudo que não é RECEBIDO/MARCADO_RECEBIDO e não está morto
 * (CANCELADO/EXPIRADO/FALHA_EMISSAO/NAO_GERADO/REJEITADO). O webhook/sync
 * mantém o status local em dia (A_RECEBER/ATRASADO), então a lista é fiel.
 *
 * Regra dos 3 DIAS: item entra em `atrasadas` quando vencimento <= hoje - 3d
 * (dono: "3 dias após o vencimento aparece para cobrar"). As vivas com menos
 * de 3 dias de atraso (ou a vencer) voltam em `pendentes` para conferência
 * na mesma aba (seletor ATRASADAS x PENDENTES).
 *
 * Só entra venda COBRÁVEL: pronta entrega OU pré-venda já ENTREGUE — pré-venda
 * pendente/falhou não é cobrança do cliente ainda.
 *
 * GET  ?visao=resumo  -> { ok, qtd } (badge da HOME, barato)
 * GET  (padrão)       -> { ok, atrasadas:[...], pendentes:[...] }
 * POST { acao:'PDF', parcelaId | saleId } -> PDF A4 base64 do Inter
 */

const DIAS_LIMITE = 3;
const MORTOS = new Set(['CANCELADO', 'EXPIRADO', 'FALHA_EMISSAO', 'NAO_GERADO', 'REJEITADO']);
const PAGOS = new Set(['RECEBIDO', 'MARCADO_RECEBIDO']);
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Sonda: colunas inter_boleto_* existem desde o SQL 25 (produção) — cache por
// instância com fallback automático caso alguma base antiga não tenha.
let interColsOkCache: boolean | null = null;

const hojeSpIso = (): string => new Intl.DateTimeFormat('sv-SE', { timeZone: 'America/Sao_Paulo' }).format(new Date());

const addDias = (iso: string, dias: number): string => {
  const d = new Date(`${iso}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + dias);
  return new Intl.DateTimeFormat('sv-SE', { timeZone: 'UTC' }).format(d);
};

const diasEntre = (isoA: string, isoB: string): number =>
  Math.round((new Date(`${isoA}T12:00:00Z`).getTime() - new Date(`${isoB}T12:00:00Z`).getTime()) / 86400000);

function telWaMe(telefone: string): string {
  const dig = String(telefone || '').replace(/\D/g, '');
  if (!dig || dig.length < 10) return '';
  return dig.startsWith('55') ? dig : `55${dig}`;
}

/** IDs dos vendedores-alvo: VENDEDOR vê o próprio; gestor vê todos (ou 1). */
async function alvosDaSessao(supabase: any, perfil: string, sub: string, vendedorIdQuery: string | null): Promise<string[] | null> {
  if (perfil === 'VENDEDOR') return [sub];
  const alvo = String(vendedorIdQuery || '').trim();
  if (UUID_RE.test(alvo)) return [alvo];
  const { data: vs } = await supabase
    .from('app_users').select('id')
    .eq('perfil', 'VENDEDOR').eq('ativo', true);
  const lista = (vs || []).map((v: any) => String(v.id));
  return lista.length > 0 ? lista : null;
}

interface ItemCobranca {
  chave: string;
  tipo: 'PARCELA' | 'UNICO';
  saleId: string;
  seq: number;
  totalParcelas: number;
  valor: number;
  vencimento: string;
  diasAtraso: number;
  status: string;
  codigo: string | null;
  linha: string | null;
  barras: string | null;
  pix: string | null;
  parcelaId: string | null;
  clienteNome: string;
  clienteWa: string;
  venda: { valorTotal: number; valorPago: number; detalhe: string; dataVenda: string | null; tipoVenda: string | null };
  vendedorNome: string;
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
    const ck = chaveCache('cob', session.sub, visao + '|' + (url.searchParams.get('vendedorId') || ''));
    const hit = lerCacheLeve(ck);
    if (hit) return respostaDoCacheLeve(req, hit);

    const alvos = await alvosDaSessao(supabase, session.perfil, String(session.sub), url.searchParams.get('vendedorId'));
    if (!alvos) return respostaLeve(req, ck, 45_000, { ok: true, atrasadas: [], pendentes: [] });

    const hoje = hojeSpIso();
    const desde365 = new Date(Date.now() - 365 * 24 * 3600 * 1000).toISOString();

    // ---- vendas dos vendedores-alvo (com fallback de colunas inter_boleto_*) ----
    const selFull = 'id, vendedor_id, client_id, valor_total, valor_pago, metodo_pagamento, detalhe_pagamento, status_pagamento, data_venda, tipo_venda, entrega_status, inter_boleto_status, inter_boleto_codigo, inter_boleto_seu_numero, inter_boleto_vencimento, inter_boleto_valor, inter_boleto_linha, inter_boleto_barras, inter_boleto_pix';
    const selMin = 'id, vendedor_id, client_id, valor_total, valor_pago, metodo_pagamento, detalhe_pagamento, status_pagamento, data_venda, tipo_venda, entrega_status';
    const pegaVendas = async () => {
      const pega = (sel: string) => supabase
        .from('sales')
        .select(sel)
        .in('vendedor_id', alvos)
        .gte('data_venda', desde365)
        .order('data_venda', { ascending: false })
        .limit(400);
      if (interColsOkCache !== false) {
        const r = await pega(selFull);
        if (!r.error) return r;
        if (/inter_boleto/i.test(String(r.error.message || ''))) interColsOkCache = false;
        else return r;
      }
      return await pega(selMin);
    };
    const { data: sales, error: sErr } = await pegaVendas();
    if (sErr) throw sErr;

    // Só venda cobrável (pronta ou pré-venda ENTREGUE)
    const cobraveis = (sales || []).filter((s: any) =>
      String(s.tipo_venda || 'PRONTA').toUpperCase() === 'PRONTA' || String(s.entrega_status || '').toUpperCase() === 'ENTREGUE');
    if (cobraveis.length === 0) return respostaLeve(req, ck, 45_000, { ok: true, atrasadas: [], pendentes: [] });

    const vendaPorId = new Map<string, any>();
    for (const s of cobraveis as any[]) vendaPorId.set(String(s.id), s);

    // ---- parcelas (boleto duplo) ----
    const parcelasPorVenda = new Map<string, any[]>();
    try {
      const { data: pl } = await supabase
        .from('sales_boletos')
        .select('id, sale_id, seq, valor, vencimento, status, codigo, linha, barras, pix, seu_numero')
        .in('sale_id', [...vendaPorId.keys()])
        .limit(1000);
      for (const p of (pl || []) as any[]) {
        const k = String(p.sale_id);
        if (!parcelasPorVenda.has(k)) parcelasPorVenda.set(k, []);
        parcelasPorVenda.get(k)!.push(p);
      }
    } catch { /* tabela ausente (SQL 199 pendente): só boleto único */ }

    // ---- clientes (nome + whatsapp) e vendedores (rótulo) ----
    const clientIds = [...new Set((cobraveis as any[]).map((s) => String(s.client_id || '')).filter(Boolean))];
    const clientes = new Map<string, { nome: string; wa: string }>();
    if (clientIds.length > 0) {
      const { data: cl } = await supabase
        .from('clients').select('id, nome_fantasia, nome, telefone').in('id', clientIds);
      for (const c of (cl || []) as any[]) {
        clientes.set(String(c.id), { nome: String(c.nome_fantasia || c.nome || ''), wa: telWaMe(String(c.telefone || '')) });
      }
    }
    const { data: vus } = await supabase
      .from('app_users').select('id, nome').in('id', [...new Set((cobraveis as any[]).map((s) => String(s.vendedor_id || '')).filter(Boolean))]);
    const vendedoresNome = new Map<string, string>(((vus || []) as any[]).map((v: any) => [String(v.id), String(v.nome || '')]));

    // ---- monta os itens (atrasadas 3+ dias e pendentes) ----
    const atrasadas: ItemCobranca[] = [];
    const pendentes: ItemCobranca[] = [];
    const push = (it: ItemCobranca) => { (it.diasAtraso >= DIAS_LIMITE ? atrasadas : pendentes).push(it); };

    for (const [saleId, plist] of parcelasPorVenda) {
      const s = vendaPorId.get(saleId);
      if (!s) continue;
      for (const p of plist as any[]) {
        const st = String(p.status || '').toUpperCase();
        if (PAGOS.has(st) || MORTOS.has(st)) continue;
        const venc = String(p.vencimento || '').slice(0, 10);
        if (!venc) continue;
        const dias = diasEntre(hoje, venc);
        const cli = clientes.get(String(s.client_id || '')) || { nome: '', wa: '' };
        push({
          chave: `P:${String(p.id)}`,
          tipo: 'PARCELA',
          saleId,
          seq: Number(p.seq) || 1,
          totalParcelas: plist.length,
          valor: Number(p.valor || 0),
          vencimento: venc,
          diasAtraso: dias,
          status: st,
          codigo: String(p.codigo || '') || null,
          linha: String(p.linha || '') || null,
          barras: String(p.barras || '') || null,
          pix: String(p.pix || '') || null,
          parcelaId: String(p.id),
          clienteNome: cli.nome,
          clienteWa: cli.wa,
          venda: { valorTotal: Number(s.valor_total || 0), valorPago: Number(s.valor_pago || 0), detalhe: String(s.detalhe_pagamento || ''), dataVenda: s.data_venda || null, tipoVenda: s.tipo_venda || null },
          vendedorNome: vendedoresNome.get(String(s.vendedor_id || '')) || '',
        });
      }
    }

    if (interColsOkCache !== false) {
      for (const s of cobraveis as any[]) {
        const st = String(s.inter_boleto_status || '').toUpperCase();
        if (!st || PAGOS.has(st) || MORTOS.has(st)) continue;
        const venc = String(s.inter_boleto_vencimento || '').slice(0, 10);
        if (!venc) continue;
        const dias = diasEntre(hoje, venc);
        const cli = clientes.get(String(s.client_id || '')) || { nome: '', wa: '' };
        push({
          chave: `U:${String(s.id)}`,
          tipo: 'UNICO',
          saleId: String(s.id),
          seq: 1,
          totalParcelas: 1,
          valor: Number(s.inter_boleto_valor || s.valor_total || 0),
          vencimento: venc,
          diasAtraso: dias,
          status: st,
          codigo: String(s.inter_boleto_codigo || '') || null,
          linha: String(s.inter_boleto_linha || '') || null,
          barras: String(s.inter_boleto_barras || '') || null,
          pix: String(s.inter_boleto_pix || '') || null,
          parcelaId: null,
          clienteNome: cli.nome,
          clienteWa: cli.wa,
          venda: { valorTotal: Number(s.valor_total || 0), valorPago: Number(s.valor_pago || 0), detalhe: String(s.detalhe_pagamento || ''), dataVenda: s.data_venda || null, tipoVenda: s.tipo_venda || null },
          vendedorNome: vendedoresNome.get(String(s.vendedor_id || '')) || '',
        });
      }
    }

    // mais antiga (mais atrasada) primeiro
    const ordena = (a: ItemCobranca, b: ItemCobranca) => b.diasAtraso - a.diasAtraso || b.valor - a.valor;
    atrasadas.sort(ordena);
    pendentes.sort(ordena);

    if (visao === 'resumo') {
      return respostaLeve(req, ck, 45_000, { ok: true, qtd: atrasadas.length, pendentes: pendentes.length });
    }
    return respostaLeve(req, ck, 45_000, { ok: true, atrasadas, pendentes, hoje });
  } catch (e: any) {
    console.error('[api/cobrancas-vendedor][GET] erro:', e?.message);
    return NextResponse.json({ ok: false, error: 'Erro ao carregar as cobranças. Tente novamente.' }, { status: 500 });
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
    invalidarCacheLeve('cob|');

    if (acao === 'PDF') {
      const parcelaId = String(body.parcelaId || '').trim();
      const saleId = String(body.saleId || '').trim();
      if (!parcelaId && !UUID_RE.test(saleId)) {
        return NextResponse.json({ ok: false, error: 'Cobrança invalida.' }, { status: 400 });
      }
      let codigo = '';
      let vendaId = saleId;
      let rotulo = 'boleto';
      if (parcelaId) {
        const { data: p, error: pErr } = await supabase
          .from('sales_boletos')
          .select('id, sale_id, seq, codigo')
          .eq('id', parcelaId).limit(1).maybeSingle();
        if (pErr) throw pErr;
        if (!p || !String((p as any).codigo)) {
          return NextResponse.json({ ok: false, error: 'Boleto sem cobrança no Inter (verifique a emissão).' }, { status: 404 });
        }
        codigo = String((p as any).codigo);
        vendaId = String((p as any).sale_id);
        rotulo = `boleto-parcela-${Number((p as any).seq) || 1}`;
      } else {
        const selU = interColsOkCache !== false
          ? 'id, vendedor_id, inter_boleto_codigo'
          : 'id, vendedor_id';
        const { data: s, error: sErr } = await supabase.from('sales').select(selU).eq('id', saleId).limit(1).maybeSingle();
        if (sErr && /inter_boleto/i.test(String(sErr.message || ''))) {
          return NextResponse.json({ ok: false, error: 'Boleto legado sem PDF disponível — compartilhe a linha digitável.' }, { status: 404 });
        }
        if (sErr) throw sErr;
        codigo = String((s as any)?.inter_boleto_codigo || '');
        if (!codigo) {
          return NextResponse.json({ ok: false, error: 'Boleto sem cobrança no Inter (verifique a emissão).' }, { status: 404 });
        }
        rotulo = `boleto-pedido-${String(saleId).slice(0, 8)}`;
      }

      // Regra do dono: o vendedor compartilha boleto da PRÓPRIA venda
      if (session.perfil === 'VENDEDOR') {
        const { data: sv } = await supabase.from('sales').select('vendedor_id').eq('id', vendaId).limit(1).maybeSingle();
        if (!sv || String((sv as any).vendedor_id) !== String(session.sub)) {
          return NextResponse.json({ ok: false, error: 'Acesso restrito: boleto de outra venda.' }, { status: 403 });
        }
      }

      if (!isInterConfigured()) {
        return NextResponse.json({ ok: false, error: 'Banco Inter nao configurado no servidor — use a linha digitável ou o mini boleto.' }, { status: 503 });
      }
      const r = await recuperarPdf(codigo);
      if (!r.ok || !r.pdf) {
        return NextResponse.json({ ok: false, error: String(r.erro || 'O Inter nao devolveu o PDF agora — tente de novo ou use a linha digitável.') }, { status: 502 });
      }
      const b64 = Buffer.from(r.pdf).toString('base64');
      return NextResponse.json({ ok: true, pdf: b64, nome: `DOCE-MANIA-${rotulo}.pdf` });
    }

    return NextResponse.json({ ok: false, error: 'Acao desconhecida.' }, { status: 400 });
  } catch (e: any) {
    console.error('[api/cobrancas-vendedor][POST] erro:', e?.message);
    return NextResponse.json({ ok: false, error: `Erro: ${String(e?.message || 'tente novamente')}` }, { status: 500 });
  }
}

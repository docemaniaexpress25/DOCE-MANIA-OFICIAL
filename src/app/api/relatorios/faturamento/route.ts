import { NextRequest, NextResponse } from 'next/server';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import { getServiceClient, isServerSupabaseConfigured, devBridge } from '@/lib/serverSupabase';
import { sessionFromRequest, verifySessionToken } from '@/lib/session';

/**
 * BLOCO 264 — RELATÓRIO DE FATURAMENTO: LISTA SIMPLES (média −40%).
 * Revisão do BLOCO 263 com o pedido do dono reforçado:
 *   "o PDF pode ser mais simples. Lista comum um embaixo do outro,
 *    somente com o faturamento com -40%, sem nominar e nem somar o
 *    total. Isso não deve aparecer no relatório."
 *
 * Ou seja: o relatório é UMA LISTA COMUM DE VALORES — nada mais.
 *   - SEM nome de cliente;
 *   - SEM bairro;
 *   - SEM total;
 *   - SEM título, data ou rodapé.
 * Apenas os valores, um embaixo do outro, do maior para o menor.
 *
 * Como a conta é feita (por cliente):
 *   media    = soma(valor_total de TODAS as vendas) ÷ nº de vendas
 *   ajustado = media × 0.60  (subtrai os 40%)
 * Contam TODAS as vendas com cliente (PAGO e PENDENTE) — "se tem 13 vendas,
 * soma tudo e divide por 13".
 *
 * Entrega:
 *   GET ?formato=pdf  (padrão) → PDF A4 simples (pdf-lib): só os valores.
 *   GET ?formato=json          → mesmos valores para /relatorio-faturamento
 *                              mostrar/copiar em TEXTO.
 *
 * Auth: MESMA sessão dos portais (token ADMIN via /api/notas-admin AUTH) —
 * header Bearer OU ?token=. Preview local (sem service key): devBridge
 * repassa para a produção, como nas demais rotas.
 */

const LOTE = 1000;

// BLOCO 264.1 — moeda pt-BR sem depender de ICU do servidor
function moeda(v: number): string {
  return 'R$ ' + v.toFixed(2).replace('.', ',').replace(/\B(?=(\d{3})+(?!\d))/g, '.');
}

// BLOCO 264.2 — leitura paginada (Supabase devolve no máximo 1000 por chamada)
async function buscarTudo(sb: any, tabela: string, colunas: string): Promise<any[]> {
  const saida: any[] = [];
  let de = 0;
  for (;;) {
    const { data, error } = await sb.from(tabela).select(colunas).range(de, de + LOTE - 1);
    if (error) throw new Error(error.message || 'erro de leitura');
    const lote = (data as any[]) || [];
    saida.push(...lote);
    if (lote.length < LOTE) break;
    de += LOTE;
  }
  return saida;
}

export async function GET(req: NextRequest) {
  // ponte do preview local (sem service key -> produção)
  const bridge = await devBridge(req);
  if (bridge) return bridge;

  // BLOCO 264.3 — sessão ADMIN: header Bearer OU ?token=
  const tokenQuery = req.nextUrl.searchParams.get('token');
  const sessao = sessionFromRequest(req) || verifySessionToken(tokenQuery);
  if (!sessao || sessao.perfil !== 'ADMIN') {
    return NextResponse.json({ ok: false, erro: 'Sessão ADMIN obrigatória.' }, { status: 401 });
  }
  if (!isServerSupabaseConfigured()) {
    return NextResponse.json({ ok: false, erro: 'Servidor sem credenciais do banco.' }, { status: 503 });
  }

  try {
    const sb = getServiceClient();

    // BLOCO 264.4 — leitura das duas tabelas (clients p/ achar o cliente, sales p/ os valores)
    const clients = await buscarTudo(sb, 'clients', 'id');
    const sales = await buscarTudo(sb, 'sales', 'client_id,valor_total');

    // BLOCO 264.5 — soma e nº de vendas por cliente (TODAS as vendas)
    const porCliente = new Map<string, { n: number; soma: number }>();
    for (const s of sales as Array<{ client_id: string | null; valor_total: number | string | null }>) {
      if (!s.client_id) continue;
      const acc = porCliente.get(s.client_id) || { n: 0, soma: 0 };
      acc.n += 1;
      acc.soma += Number(s.valor_total) || 0;
      porCliente.set(s.client_id, acc);
    }
    const idsClientes = new Set((clients as Array<{ id: string }>).map(c => c.id));

    // BLOCO 264.6 — lista SIMPLES: média −40% de cada cliente, do maior p/ o menor.
    // Nomes e bairros NÃO entram no relatório (pedido do dono).
    const valores = Array.from(porCliente.entries())
      .filter(([cid]) => idsClientes.has(cid))
      .map(([, acc]) => (acc.soma / acc.n) * 0.6)
      .sort((a, b) => b - a)
      .map(moeda);

    const meta = {
      clientes: porCliente.size,
      vendas: sales.length,
    };

    // BLOCO 264.7 — JSON para a página (texto editável/copiável)
    const formato = (req.nextUrl.searchParams.get('formato') || 'pdf').toLowerCase();
    if (formato === 'json') {
      return NextResponse.json({ ok: true, meta, valores });
    }

    // BLOCO 264.8 — PDF SIMPLES: SOMENTE os valores, um embaixo do outro.
    // Sem título, sem nomes, sem bairros, sem total, sem data (pedido do dono).
    const pdf = await PDFDocument.create();
    const helv = await pdf.embedFont(StandardFonts.Helvetica);
    const A4: [number, number] = [595.28, 841.89];
    const margem = 56;
    const entreLinha = 15;
    let page = pdf.addPage(A4);
    let y = A4[1] - margem;
    for (const v of valores) {
      if (y < margem) {
        page = pdf.addPage(A4);
        y = A4[1] - margem;
      }
      page.drawText(v, { x: margem, y, size: 11, font: helv, color: rgb(0.25, 0.25, 0.25) });
      y -= entreLinha;
    }
    const bytes = await pdf.save();
    return new Response(Buffer.from(bytes), {
      status: 200,
      headers: {
        'content-type': 'application/pdf',
        'content-disposition': 'inline; filename="lista-faturamento.pdf"',
        'cache-control': 'no-store',
      },
    });
  } catch (e) {
    const msg = String((e as Error)?.message || e || '');
    return NextResponse.json({ ok: false, erro: 'Falha ao gerar o relatório: ' + msg }, { status: 500 });
  }
}

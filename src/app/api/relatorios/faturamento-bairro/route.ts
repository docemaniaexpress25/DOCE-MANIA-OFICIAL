import { NextRequest, NextResponse } from 'next/server';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import { getServiceClient, isServerSupabaseConfigured, devBridge } from '@/lib/serverSupabase';
import { sessionFromRequest, verifySessionToken } from '@/lib/session';

/**
 * BLOCO 263 — RELATÓRIO DE FATURAMENTO POR BAIRRO (média −40%)
 *
 * Pedido do dono: "lista de todos os clientes com nome fantasia e média de
 * faturamento (soma tudo e divide por N) menos 40%, separada por bairro".
 * PDF SIMPLES: "lista comum um embaixo do outro, somente com o faturamento
 * com -40%, sem nominar e sem somar o total" — ou seja, NO relatório NÃO
 * aparecem os nomes dos clientes e NÃO aparece soma total. Apenas o nome do
 * bairro e os valores, um embaixo do outro.
 *
 * Como a conta é feita (por cliente):
 *   media    = soma(valor_total de TODAS as vendas) ÷ nº de vendas
 *   ajustado = media × 0.60  (subtrai os 40%)
 * Contam TODAS as vendas com cliente (PAGO e PENDENTE) — "se tem 13 vendas,
 * soma tudo e divide por 13".
 *
 * Bairro: agrupamento por chave normalizada (trim + maiúsculas + sem acento).
 * Sujeira do cadastro tratada: vazio/null/"0"/"O" → SEM BAIRRO; aspas e
 * espaços duplicados somem; "Centro"/"CENTRO"/"CENTRO'" viram um só grupo.
 * O rótulo exibido é a grafia MAIS FREQUENTE do grupo (preserva o acento).
 *
 * Entrega:
 *   GET ?formato=pdf  (padrão) → PDF A4 simples (pdf-lib): bairro + valores,
 *                              um embaixo do outro. SEM nomes, SEM total.
 *   GET ?formato=json          → lista para /relatorio-faturamento mostrar
 *                              em TEXTO copiável (texto editável).
 *
 * Auth: MESMA sessão dos portais (token ADMIN via /api/notas-admin AUTH) —
 * header Bearer OU ?token=. Preview local (sem service key): devBridge
 * repassa para a produção, como nas demais rotas.
 */

const LOTE = 1000;
const SEM_BAIRRO = 'SEM BAIRRO';

// BLOCO 263.1 — normalização do bairro (chave de agrupamento)
function chaveBairro(raw: string | null | undefined): string {
  let s = String(raw || '').trim().toUpperCase();
  s = s.replace(/['"`]/g, '').replace(/\s+/g, ' ').trim();
  const chave = s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim();
  if (!chave || chave === '0' || chave === 'O') return SEM_BAIRRO;
  return chave;
}

// BLOCO 263.2 — moeda pt-BR sem depender de ICU do servidor
function moeda(v: number): string {
  return 'R$ ' + v.toFixed(2).replace('.', ',').replace(/\B(?=(\d{3})+(?!\d))/g, '.');
}

// BLOCO 263.3 — leitura paginada (Supabase devolve no máximo 1000 por chamada)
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

  // BLOCO 263.4 — sessão ADMIN: header Bearer OU ?token=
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

    // BLOCO 263.5 — leitura das duas tabelas (clients com bairro, sales com valor)
    const clients = await buscarTudo(sb, 'clients', 'id,bairro');
    const sales = await buscarTudo(sb, 'sales', 'client_id,valor_total');

    // BLOCO 263.6 — grafias por chave (rótulo = grafia mais frequente do grupo)
    const grafias = new Map<string, Map<string, number>>();
    for (const c of clients as Array<{ id: string; bairro: string | null }>) {
      const chave = chaveBairro(c.bairro);
      if (chave === SEM_BAIRRO) continue; // rótulo fixo do grupo
      const g = String(c.bairro || '').trim();
      const variantes = grafias.get(chave) || new Map<string, number>();
      variantes.set(g, (variantes.get(g) || 0) + 1);
      grafias.set(chave, variantes);
    }
    const rotulo = (chave: string): string => {
      if (chave === SEM_BAIRRO) return SEM_BAIRRO;
      const variantes = grafias.get(chave);
      if (!variantes) return chave;
      let melhor = chave;
      let maior = -1;
      variantes.forEach((qtde, g) => {
        if (qtde > maior) {
          maior = qtde;
          melhor = g;
        }
      });
      return melhor.toUpperCase();
    };

    // BLOCO 263.7 — soma e nº de vendas por cliente (TODAS as vendas)
    const porCliente = new Map<string, { n: number; soma: number }>();
    for (const s of sales as Array<{ client_id: string | null; valor_total: number | string | null }>) {
      if (!s.client_id) continue;
      const acc = porCliente.get(s.client_id) || { n: 0, soma: 0 };
      acc.n += 1;
      acc.soma += Number(s.valor_total) || 0;
      porCliente.set(s.client_id, acc);
    }
    const bairroDoClient = new Map(
      (clients as Array<{ id: string; bairro: string | null }>).map(c => [c.id, c.bairro]),
    );

    // BLOCO 263.8 — média −40% por cliente, agrupada por bairro
    const grupos = new Map<string, number[]>();
    porCliente.forEach((acc, cid) => {
      const bairro = bairroDoClient.get(cid);
      if (bairro === undefined) return; // cliente não existe mais no cadastro
      const chave = chaveBairro(bairro);
      const ajustado = (acc.soma / acc.n) * 0.6; // média menos 40%
      const arr = grupos.get(chave) || [];
      arr.push(ajustado);
      grupos.set(chave, arr);
    });

    // BLOCO 263.9 — ordenação: bairros alfabéticos, valores decrescentes
    const lista = Array.from(grupos.entries())
      .map(([chave, valores]) => ({
        nome: rotulo(chave),
        valores: valores.sort((a, b) => b - a).map(moeda),
      }))
      .sort((a, b) => a.nome.localeCompare(b.nome, 'pt-BR'));

    const meta = {
      bairros: lista.length,
      clientes: porCliente.size,
      vendas: sales.length,
    };

    // BLOCO 263.10 — JSON para a página (texto editável/copiável)
    const formato = (req.nextUrl.searchParams.get('formato') || 'pdf').toLowerCase();
    if (formato === 'json') {
      return NextResponse.json({ ok: true, meta, bairros: lista });
    }

    // BLOCO 263.11 — PDF simples: título + bairros + valores, um embaixo do
    // outro. SEM nomes de clientes, SEM totais, sem data (pedido do dono).
    const pdf = await PDFDocument.create();
    const helv = await pdf.embedFont(StandardFonts.Helvetica);
    const helvB = await pdf.embedFont(StandardFonts.HelveticaBold);
    const A4: [number, number] = [595.28, 841.89];
    const margem = 56;
    const entreLinha = 15;
    let page = pdf.addPage(A4);
    let y = A4[1] - margem;
    page.drawText('FATURAMENTO POR BAIRRO', {
      x: margem,
      y,
      size: 14,
      font: helvB,
      color: rgb(0.12, 0.12, 0.12),
    });
    y -= 28;
    for (const g of lista) {
      if (y < margem + entreLinha * 2) {
        page = pdf.addPage(A4);
        y = A4[1] - margem;
      }
      page.drawText(g.nome, { x: margem, y, size: 11, font: helvB, color: rgb(0.2, 0.2, 0.2) });
      y -= entreLinha;
      for (const v of g.valores) {
        if (y < margem) {
          page = pdf.addPage(A4);
          y = A4[1] - margem;
        }
        page.drawText(v, { x: margem + 12, y, size: 11, font: helv, color: rgb(0.3, 0.3, 0.3) });
        y -= entreLinha;
      }
      y -= 6;
    }
    const bytes = await pdf.save();
    return new Response(Buffer.from(bytes), {
      status: 200,
      headers: {
        'content-type': 'application/pdf',
        'content-disposition': 'inline; filename="faturamento-por-bairro.pdf"',
        'cache-control': 'no-store',
      },
    });
  } catch (e) {
    const msg = String((e as Error)?.message || e || '');
    return NextResponse.json({ ok: false, erro: 'Falha ao gerar o relatório: ' + msg }, { status: 500 });
  }
}

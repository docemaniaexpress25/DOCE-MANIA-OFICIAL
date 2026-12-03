import { NextRequest, NextResponse } from 'next/server';
import {
  AlignmentType,
  Document,
  Packer,
  Paragraph,
  ShadingType,
  Table,
  TableCell,
  TableRow,
  TextRun,
  WidthType,
} from 'docx';
import { getServiceClient, isServerSupabaseConfigured, devBridge } from '@/lib/serverSupabase';
import { sessionFromRequest, verifySessionToken } from '@/lib/session';

/**
 * BLOCO 265 — RELATÓRIO DE FATURAMENTO EM WORD EDITÁVEL (.docx).
 *
 * Pedido do dono (corrigindo os BLOCOS 263/264):
 *   "eu quero lista com nome de cliente, bairro, cidade e 40% média de
 *    faturamento. Em word editável. Lista uma abaixo do outro simples."
 *
 * Ou seja: UMA TABELA SIMPLES, um cliente em cada linha (uma abaixo da
 * outra), com 4 colunas:
 *   CLIENTE | BAIRRO | CIDADE | FATURAMENTO (-40%)
 * SEM soma total no relatório (regra do BLOCO 264 mantida). O .docx é
 * editável no Word/Google Docs — o dono pode alterar como quiser.
 *
 * Como a conta é feita (por cliente):
 *   media    = soma(valor_total de TODAS as vendas) ÷ nº de vendas
 *   ajustado = media × 0.60  (subtrai os 40%)
 * Contam TODAS as vendas com cliente (PAGO e PENDENTE) — "se tem 13 vendas,
 * soma tudo e divide por 13".
 *
 * Ordenação: bairro (A-Z), depois cidade, depois nome do cliente. Clientes
 * sem bairro ficam no FINAL (bairro "-").
 *
 * Entrega:
 *   GET ?formato=docx  (padrão) → Word editável (.docx) com a tabela.
 *   GET ?formato=json           → mesmas linhas para /relatorio-faturamento
 *                              mostrar/copiar.
 *
 * Auth: MESMA sessão dos portais (token ADMIN via /api/notas-admin AUTH) —
 * header Bearer OU ?token=. Preview local (sem service key): devBridge
 * repassa para a produção, como nas demais rotas.
 */

const LOTE = 1000;

// BLOCO 265.1 — moeda pt-BR sem depender de ICU do servidor
function moeda(v: number): string {
  return 'R$ ' + v.toFixed(2).replace('.', ',').replace(/\B(?=(\d{3})+(?!\d))/g, '.');
}

// BLOCO 265.2 — leitura paginada (Supabase devolve no máximo 1000 por chamada)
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

// BLOCO 265.3 — texto limpo (espacos duplicados somem)
function limpa(s: string | null | undefined): string {
  return String(s || '').replace(/\s+/g, ' ').trim();
}

export async function GET(req: NextRequest) {
  // ponte do preview local (sem service key -> produção)
  const bridge = await devBridge(req);
  if (bridge) return bridge;

  // BLOCO 265.4 — sessão ADMIN: header Bearer OU ?token=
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

    // BLOCO 265.5 — leitura das duas tabelas
    const clients = await buscarTudo(
      sb,
      'clients',
      'id,nome_fantasia,razao_social,bairro,endereco_municipio',
    );
    const sales = await buscarTudo(sb, 'sales', 'client_id,valor_total');

    // BLOCO 265.6 — soma e nº de vendas por cliente (TODAS as vendas)
    const porCliente = new Map<string, { n: number; soma: number }>();
    for (const s of sales as Array<{ client_id: string | null; valor_total: number | string | null }>) {
      if (!s.client_id) continue;
      const acc = porCliente.get(s.client_id) || { n: 0, soma: 0 };
      acc.n += 1;
      acc.soma += Number(s.valor_total) || 0;
      porCliente.set(s.client_id, acc);
    }
    const indiceClients = new Map(
      (clients as Array<Record<string, string | null>>).map(c => [String(c.id), c]),
    );

    // BLOCO 265.7 — monta as linhas: nome | bairro | cidade | média −40%
    const semAcento = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase();
    const bairroTexto = (b: string | null) => {
      const t = limpa(b).toUpperCase();
      return !t || t === '0' || t === 'O' ? '-' : t; // sujeira do cadastro -> "-"
    };
    const linhas = [] as Array<{
      nome: string;
      bairro: string;
      cidade: string;
      valor: string;
      ob: string;
      oc: string;
      on: string;
    }>;
    porCliente.forEach((acc, cid) => {
      const c = indiceClients.get(cid);
      if (!c) return; // cliente não existe mais no cadastro
      const nome = limpa(c.nome_fantasia) || limpa(c.razao_social) || '(SEM NOME)';
      const bairro = bairroTexto(c.bairro);
      const cidade = limpa(c.endereco_municipio).toUpperCase() || '-';
      linhas.push({
        nome,
        bairro,
        cidade,
        valor: moeda((acc.soma / acc.n) * 0.6),
        ob: semAcento(bairro),
        oc: semAcento(cidade),
        on: semAcento(nome),
      });
    });

    // BLOCO 265.8 — ordena: bairro (A-Z, sem bairro vai pro fim), cidade, nome
    linhas.sort((a, b) => {
      const ra = a.ob === '-' ? 1 : 0;
      const rb = b.ob === '-' ? 1 : 0;
      return ra - rb || a.ob.localeCompare(b.ob, 'pt-BR') || a.oc.localeCompare(b.oc, 'pt-BR') || a.on.localeCompare(b.on, 'pt-BR');
    });

    const meta = { clientes: linhas.length, vendas: sales.length };

    // BLOCO 265.9 — JSON para a página (tabela + copiar)
    const formato = (req.nextUrl.searchParams.get('formato') || 'docx').toLowerCase();
    if (formato === 'json') {
      return NextResponse.json({
        ok: true,
        meta,
        linhas: linhas.map(l => ({ nome: l.nome, bairro: l.bairro, cidade: l.cidade, valor: l.valor })),
      });
    }

    // BLOCO 265.10 — WORD EDITÁVEL (.docx): tabela simples, um cliente por linha.
    // SEM soma total (regra do dono). Cabeçalho repete em cada página.
    const larguras = [40, 22, 22, 16];
    const celula = (
      texto: string,
      opts: { bold?: boolean; fill?: string; right?: boolean; largura: number },
    ) =>
      new TableCell({
        width: { size: opts.largura, type: WidthType.PERCENTAGE },
        margins: { top: 60, bottom: 60, left: 100, right: 100 },
        ...(opts.fill ? { shading: { type: ShadingType.CLEAR, fill: opts.fill } } : {}),
        children: [
          new Paragraph({
            alignment: opts.right ? AlignmentType.RIGHT : AlignmentType.LEFT,
            children: [new TextRun({ text: texto, bold: !!opts.bold, size: 20 })],
          }),
        ],
      });

    const cabecalho = new TableRow({
      tableHeader: true,
      children: [
        celula('CLIENTE', { bold: true, fill: 'EFEFEF', largura: larguras[0] }),
        celula('BAIRRO', { bold: true, fill: 'EFEFEF', largura: larguras[1] }),
        celula('CIDADE', { bold: true, fill: 'EFEFEF', largura: larguras[2] }),
        celula('FATURAMENTO -40%', { bold: true, fill: 'EFEFEF', right: true, largura: larguras[3] }),
      ],
    });

    const corpo = linhas.map(l =>
      new TableRow({
        children: [
          celula(l.nome, { largura: larguras[0] }),
          celula(l.bairro, { largura: larguras[1] }),
          celula(l.cidade, { largura: larguras[2] }),
          celula(l.valor, { right: true, largura: larguras[3] }),
        ],
      }),
    );

    const doc = new Document({
      styles: { default: { document: { run: { font: 'Calibri', size: 20 } } } },
      sections: [{ children: [new Table({ width: { size: 100, type: WidthType.PERCENTAGE }, rows: [cabecalho, ...corpo] })] }],
    });
    const buf = await Packer.toBuffer(doc);
    return new Response(Buffer.from(buf), {
      status: 200,
      headers: {
        'content-type': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        'content-disposition': 'attachment; filename="lista-faturamento.docx"',
        'cache-control': 'no-store',
      },
    });
  } catch (e) {
    const msg = String((e as Error)?.message || e || '');
    return NextResponse.json({ ok: false, erro: 'Falha ao gerar o relatório: ' + msg }, { status: 500 });
  }
}

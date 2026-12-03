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
 * BLOCO 266 — LISTA WANFLO COM CÓDIGO ESPECIAL GB (WORD EDITÁVEL).
 *
 * Pedido do dono: "ME TRAGA UMA LISTA DAS WANFLO QUE TIVER CODIGO PRODUTO
 * ESPECIAL GB! ME TRAGA A LISTA EDITAVEL".
 *
 * Filtro no cadastro (tabela products):
 *   - nome contém "WANFLO" (qualquer posição, sem diferenciar maiúsculas);
 *   - codigo_especial_gb PREENCHIDO (não nulo).
 *
 * Cada linha (uma abaixo da outra, lista simples):
 *   PRODUTO | CÓDIGO | CÓDIGO ESPECIAL GB | PREÇO ESPECIAL GB
 * Produto inativo aparece com "(INATIVO)" no nome — avisa o dono, mas
 * continua na lista porque tem o código GB.
 *
 * Entrega:
 *   GET ?formato=docx  (padrão) → Word editável (.docx).
 *   GET ?formato=json           → mesmas linhas para a página mostrar/copiar.
 *
 * Auth: MESMA sessão dos portais (token ADMIN via /api/notas-admin AUTH) —
 * header Bearer OU ?token=. Preview local (sem service key): devBridge
 * repassa para a produção, como nas demais rotas.
 */

// BLOCO 266.1 — moeda pt-BR sem depender de ICU do servidor
function moeda(v: number): string {
  return 'R$ ' + v.toFixed(2).replace('.', ',').replace(/\B(?=(\d{3})+(?!\d))/g, '.');
}

// BLOCO 266.2 — texto limpo (espaços duplicados somem)
function limpa(s: string | null | undefined): string {
  return String(s || '').replace(/\s+/g, ' ').trim();
}

export async function GET(req: NextRequest) {
  // ponte do preview local (sem service key -> produção)
  const bridge = await devBridge(req);
  if (bridge) return bridge;

  // BLOCO 266.3 — sessão ADMIN: header Bearer OU ?token=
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

    // BLOCO 266.4 — produtos WANFLO que TÊM código especial GB no cadastro
    const { data, error } = await sb
      .from('products')
      .select('nome,codigo,codigo_especial_gb,preco_especial_gb,ativo')
      .ilike('nome', '%WANFLO%')
      .not('codigo_especial_gb', 'is', null)
      .limit(1000);
    if (error) throw new Error(error.message || 'erro de leitura');

    // BLOCO 266.5 — monta as linhas (nome A-Z); inativo ganha a marcação
    const linhas = ((data as Array<Record<string, unknown>>) || [])
      .map(p => ({
        nome: limpa(p.nome as string) || '(SEM NOME)',
        codigo: limpa(p.codigo as string) || '-',
        codigoGb: limpa(p.codigo_especial_gb as string) || '-',
        preco: moeda(Number(p.preco_especial_gb) || 0),
        ativo: p.ativo !== false,
      }))
      .sort((a, b) => a.nome.localeCompare(b.nome, 'pt-BR'));

    const meta = { total: linhas.length, ativos: linhas.filter(l => l.ativo).length };

    // BLOCO 266.6 — JSON para a página (tabela + copiar)
    const formato = (req.nextUrl.searchParams.get('formato') || 'docx').toLowerCase();
    if (formato === 'json') {
      return NextResponse.json({ ok: true, meta, linhas });
    }

    // BLOCO 266.7 — WORD EDITÁVEL (.docx): tabela simples, um produto por linha.
    const larguras = [40, 14, 26, 20];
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
        celula('PRODUTO', { bold: true, fill: 'EFEFEF', largura: larguras[0] }),
        celula('CÓDIGO', { bold: true, fill: 'EFEFEF', largura: larguras[1] }),
        celula('CÓDIGO ESPECIAL GB', { bold: true, fill: 'EFEFEF', largura: larguras[2] }),
        celula('PREÇO ESPECIAL GB', { bold: true, fill: 'EFEFEF', right: true, largura: larguras[3] }),
      ],
    });

    const corpo = linhas.map(l =>
      new TableRow({
        children: [
          celula(l.ativo ? l.nome : `${l.nome} (INATIVO)`, { largura: larguras[0] }),
          celula(l.codigo, { largura: larguras[1] }),
          celula(l.codigoGb, { largura: larguras[2] }),
          celula(l.preco, { right: true, largura: larguras[3] }),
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
        'content-disposition': 'attachment; filename="lista-wanflo-especial-gb.docx"',
        'cache-control': 'no-store',
      },
    });
  } catch (e) {
    const msg = String((e as Error)?.message || e || '');
    return NextResponse.json({ ok: false, erro: 'Falha ao gerar a lista: ' + msg }, { status: 500 });
  }
}

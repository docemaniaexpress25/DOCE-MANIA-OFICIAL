// RELATORIO DOCX EDITAVEL: Faturamento por cliente (media por venda - 40%) por bairro
// Roda com: bun scripts/relatorio-faturamento/gerar_docx.mjs
// Usa o pacote docx instalado em /home/z/.npm-global/lib/node_modules/docx
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  Document, Packer, Paragraph, TextRun, Table, TableRow, TableCell,
  Header, Footer, PageNumber, AlignmentType, HeadingLevel, WidthType,
  BorderStyle, ShadingType,
} from '/home/z/.npm-global/lib/node_modules/docx';

const BASE = path.dirname(fileURLToPath(import.meta.url));
const D = JSON.parse(fs.readFileSync(path.join(BASE, 'dados_normalizados.json'), 'utf-8'));

// ---------- helpers ----------
function brl(v) {
  return 'R$ ' + v.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}
function inteiro(v) {
  return Math.round(v).toLocaleString('pt-BR');
}

// paleta coerente com o PDF (tons terrosos discretos)
const P = {
  texto: '1E1D1B',
  muted: '8F8C85',
  headerFill: '574D31',
  stripe: 'F1F0ED',
  card: 'EBEAE7',
  borda: 'D0CAB7',
  accent: '93761F',
};

const FONTE = { ascii: 'Times New Roman', eastAsia: 'Times New Roman' };
const SIZE_CELULA = 20; // 10pt
const SIZE_CAB_TAB = 20;

function safeText(v) {
  if (v === undefined || v === null || v === '' || String(v) === 'NaN' || String(v) === 'undefined') return '-';
  return String(v);
}

function titulo(texto, nivel, cor) {
  return new Paragraph({
    heading: nivel,
    spacing: { before: nivel === HeadingLevel.HEADING_1 ? 320 : 220, after: nivel === HeadingLevel.HEADING_1 ? 140 : 100, line: 312 },
    children: [new TextRun({ text: safeText(texto), bold: true, size: nivel === HeadingLevel.HEADING_1 ? 30 : 24, color: cor || P.texto, font: FONTE })],
  });
}

function corpo(texto, opcoes) {
  const o = opcoes || {};
  return new Paragraph({
    alignment: AlignmentType.LEFT,
    spacing: { line: 312, after: o.apos !== undefined ? o.apos : 120 },
    children: [new TextRun({ text: safeText(texto), size: o.tamanho || 22, color: o.cor || P.texto, italics: !!o.italico, bold: !!o.negrito, font: FONTE })],
  });
}

function celulaTexto(texto, opcoes) {
  const o = opcoes || {};
  return new TableCell({
    children: [new Paragraph({
      alignment: o.alinhamento || AlignmentType.LEFT,
      spacing: { line: 240 },
      children: [new TextRun({ text: safeText(texto), size: SIZE_CELULA, bold: !!o.negrito, color: o.cor || P.texto, font: FONTE })],
    })],
    shading: { type: ShadingType.CLEAR, fill: o.fundo || 'FFFFFF' },
    margins: { top: 50, bottom: 50, left: 110, right: 110 },
    width: { size: o.largura, type: WidthType.PERCENTAGE },
    verticalAlign: 'top',
  });
}

function cabecalhoTabela(colunas) {
  return new TableRow({
    tableHeader: true,
    cantSplit: true,
    children: colunas.map((c) => celulaTexto(c.texto, {
      negrito: true,
      cor: 'FFFFFF',
      fundo: P.headerFill,
      alinhamento: c.alinhamento || AlignmentType.LEFT,
      largura: c.largura,
    })),
  });
}

function bordasTabela() {
  return {
    top: { style: BorderStyle.SINGLE, size: 4, color: P.headerFill },
    bottom: { style: BorderStyle.SINGLE, size: 4, color: P.headerFill },
    left: { style: BorderStyle.NONE },
    right: { style: BorderStyle.NONE },
    insideHorizontal: { style: BorderStyle.SINGLE, size: 1, color: P.borda },
    insideVertical: { style: BorderStyle.NONE },
  };
}

// ---------- resumo por bairro ----------
const colRes = [
  { campo: 'bairro', texto: 'Bairro', largura: 42 },
  { campo: 'qtdeClientes', texto: 'Clientes', largura: 14, alinhamento: AlignmentType.CENTER },
  { campo: 'qtdeComVendas', texto: 'Com vendas', largura: 16, alinhamento: AlignmentType.CENTER },
  { campo: 'somaMediasLiquidas', texto: 'Soma das médias -40%', largura: 28, alinhamento: AlignmentType.RIGHT },
];

function tabelaResumo() {
  const linhas = [cabecalhoTabela(colRes)];
  D.resumoBairros.forEach((b, i) => {
    const fundo = i % 2 === 0 ? 'FFFFFF' : P.stripe;
    linhas.push(new TableRow({
      cantSplit: true,
      children: [
        celulaTexto(b.bairro, { fundo, largura: colRes[0].largura }),
        celulaTexto(inteiro(b.qtdeClientes), { fundo, largura: colRes[1].largura, alinhamento: AlignmentType.CENTER }),
        celulaTexto(inteiro(b.qtdeComVendas), { fundo, largura: colRes[2].largura, alinhamento: AlignmentType.CENTER }),
        celulaTexto(brl(b.somaMediasLiquidas), { fundo, largura: colRes[3].largura, alinhamento: AlignmentType.RIGHT }),
      ],
    }));
  });
  linhas.push(new TableRow({
    cantSplit: true,
    children: [
      celulaTexto('TOTAL', { negrito: true, fundo: P.card, largura: colRes[0].largura }),
      celulaTexto(inteiro(D.totalClientes), { negrito: true, fundo: P.card, largura: colRes[1].largura, alinhamento: AlignmentType.CENTER }),
      celulaTexto(inteiro(D.totalClientes - D.clientesSemVendas), { negrito: true, fundo: P.card, largura: colRes[2].largura, alinhamento: AlignmentType.CENTER }),
      celulaTexto(brl(D.totalLiquidoGeral), { negrito: true, fundo: P.card, largura: colRes[3].largura, alinhamento: AlignmentType.RIGHT }),
    ],
  }));
  return new Table({
    width: { size: 100, type: WidthType.PERCENTAGE },
    borders: bordasTabela(),
    rows: linhas,
  });
}

// ---------- tabelas por bairro ----------
const colDet = [
  { texto: 'Cliente (nome fantasia)', largura: 33 },
  { texto: 'Vendas', largura: 10, alinhamento: AlignmentType.CENTER },
  { texto: 'Faturamento total', largura: 19, alinhamento: AlignmentType.RIGHT },
  { texto: 'Média por venda', largura: 19, alinhamento: AlignmentType.RIGHT },
  { texto: 'Média -40%', largura: 19, alinhamento: AlignmentType.RIGHT },
];

function tabelaBairro(b) {
  const linhas = [cabecalhoTabela(colDet)];
  b.clientes.forEach((c, i) => {
    const fundo = i % 2 === 0 ? 'FFFFFF' : P.stripe;
    linhas.push(new TableRow({
      cantSplit: true,
      children: [
        celulaTexto(c.nome, { fundo, largura: colDet[0].largura }),
        celulaTexto(inteiro(c.qtde), { fundo, largura: colDet[1].largura, alinhamento: AlignmentType.CENTER }),
        celulaTexto(brl(c.soma), { fundo, largura: colDet[2].largura, alinhamento: AlignmentType.RIGHT }),
        celulaTexto(brl(c.media), { fundo, largura: colDet[3].largura, alinhamento: AlignmentType.RIGHT }),
        celulaTexto(brl(c.liquida), { fundo, largura: colDet[4].largura, alinhamento: AlignmentType.RIGHT }),
      ],
    }));
  });
  const somaVendas = b.clientes.reduce((acc, c) => acc + c.qtde, 0);
  const somaTotal = b.clientes.reduce((acc, c) => acc + c.soma, 0);
  linhas.push(new TableRow({
    cantSplit: true,
    children: [
      celulaTexto('SUBTOTAL DO BAIRRO', { negrito: true, fundo: P.card, largura: colDet[0].largura }),
      celulaTexto(inteiro(somaVendas), { negrito: true, fundo: P.card, largura: colDet[1].largura, alinhamento: AlignmentType.CENTER }),
      celulaTexto(brl(somaTotal), { negrito: true, fundo: P.card, largura: colDet[2].largura, alinhamento: AlignmentType.RIGHT }),
      celulaTexto('', { fundo: P.card, largura: colDet[3].largura }),
      celulaTexto(brl(b.somaMediasLiquidas), { negrito: true, fundo: P.card, largura: colDet[4].largura, alinhamento: AlignmentType.RIGHT }),
    ],
  }));
  return new Table({
    width: { size: 100, type: WidthType.PERCENTAGE },
    borders: bordasTabela(),
    rows: linhas,
  });
}

// ---------- montagem ----------
const children = [];

children.push(new Paragraph({
  spacing: { after: 60, line: 500, lineRule: 'atLeast' },
  children: [new TextRun({ text: 'Faturamento por Cliente — Média por Venda (-40%)', bold: true, size: 40, color: P.texto, font: FONTE })],
}));
children.push(corpo(`Lista de todos os ${inteiro(D.totalClientes)} clientes com nome fantasia, média de faturamento por venda e o valor após desconto de 40%, agrupados por bairro.`, { tamanho: 22, cor: P.muted }));
children.push(corpo(`Base de dados do sistema em ${safeText(D.geradoEm)} (horário de Brasília).`, { tamanho: 22, cor: P.muted, apos: 240 }));

children.push(titulo('Como a conta é feita', HeadingLevel.HEADING_1));
children.push(corpo('1. Somamos todas as vendas de cada cliente (coluna valor_total) e dividimos pela quantidade de vendas dele. Exemplo: 13 vendas somando R$ 6.123,00 dão média de R$ 471,00 por venda.'));
children.push(corpo('2. Sobre essa média subtraímos 40% — o valor final mostrado é 60% da média. Exemplo: R$ 471,00 menos 40% = R$ 282,60.'));
children.push(corpo('3. A lista completa está separada por bairro, em ordem alfabética, e a tabela-resumo vem ordenada do bairro com maior valor líquido para o menor.'));
children.push(corpo(`Números do conjunto: ${inteiro(D.totalVendas)} vendas, faturamento total de ${brl(D.somaTotalVendas)}, média geral por venda de ${brl(D.faturamentoMedioGeral)} e soma das médias líquidas (-40%) de ${brl(D.totalLiquidoGeral)}.`, { negrito: true }));
children.push(corpo(`Observações: ${inteiro(D.clientesSemVendas)} clientes não têm nenhuma venda registrada e aparecem com R$ 0,00. Bairros escritos de formas diferentes foram agrupados (ex.: CENTRO/Centro, CINQUENTENARIO/Cinquentenário, BRANDALISE/Brandalise). Os cadastros com bairro "0" ou vazio ficaram em (SEM BAIRRO), e os grupos "O" e "Primeiro" parecem erro de cadastro — vale conferir. Histórico usado: todas as vendas registradas no sistema até a data deste relatório.`, { italico: true, tamanho: 20, cor: P.muted, apos: 240 }));

children.push(titulo('Resumo por bairro (do maior para o menor valor líquido)', HeadingLevel.HEADING_1));
children.push(new Paragraph({
  keepNext: true,
  spacing: { after: 80, line: 312 },
  children: [new TextRun({ text: 'Tabela 1 — Resumo por bairro.', bold: true, size: 21, color: P.muted, font: FONTE })],
}));
children.push(tabelaResumo());

children.push(new Paragraph({ spacing: { before: 240 }, children: [new TextRun({ text: '', size: 2 })] }));
children.push(titulo('Clientes por bairro (detalhado)', HeadingLevel.HEADING_1));
children.push(corpo('Cada cliente mostra: quantidade de vendas, faturamento total delas, a média por venda (total dividido pela quantidade) e a média já com o desconto de 40%.'));

let seqTabela = 2;
D.bairros.forEach((b) => {
  const palavra = b.qtdeClientes === 1 ? 'cliente' : 'clientes';
  children.push(new Paragraph({
    heading: HeadingLevel.HEADING_2,
    keepNext: true,
    spacing: { before: 240, after: 80, line: 312 },
    children: [new TextRun({ text: `${b.bairro} — ${inteiro(b.qtdeClientes)} ${palavra} | líquido do bairro: ${brl(b.somaMediasLiquidas)}`, bold: true, size: 24, color: P.headerFill, font: FONTE })],
  }));
  children.push(new Paragraph({
    keepNext: true,
    spacing: { after: 60, line: 312 },
    children: [new TextRun({ text: `Tabela ${seqTabela} — Clientes do bairro ${b.bairro}.`, bold: true, size: 20, color: P.muted, font: FONTE })],
  }));
  children.push(tabelaBairro(b));
  seqTabela += 1;
});

const doc = new Document({
  styles: {
    default: {
      document: {
        run: { font: FONTE, size: 22, color: P.texto },
        paragraph: { spacing: { line: 312 } },
      },
      heading1: {
        run: { font: FONTE, size: 30, bold: true, color: P.texto },
        paragraph: { spacing: { before: 320, after: 140, line: 312 } },
      },
      heading2: {
        run: { font: FONTE, size: 24, bold: true, color: P.texto },
        paragraph: { spacing: { before: 240, after: 100, line: 312 } },
      },
    },
  },
  sections: [{
    properties: {
      page: {
        size: { width: 11906, height: 16838 },
        margin: { top: 1440, bottom: 1440, left: 1701, right: 1417 },
      },
    },
    headers: {
      default: new Header({
        children: [new Paragraph({
          children: [new TextRun({ text: 'DOCE MANIA — Faturamento por Cliente (Média -40%)', size: 16, color: P.muted, font: FONTE })],
        })],
      }),
    },
    footers: {
      default: new Footer({
        children: [new Paragraph({
          alignment: AlignmentType.RIGHT,
          children: [new TextRun({ children: [PageNumber.CURRENT], size: 18, color: P.muted, font: FONTE })],
        })],
      }),
    },
    children,
  }],
});

Packer.toBuffer(doc).then((buf) => {
  const saida = path.join(BASE, 'faturamento-por-bairro.docx');
  fs.writeFileSync(saida, buf);
  console.log('DOCX gerado:', saida, `(${Math.round(buf.length / 1024)} KB)`);
});

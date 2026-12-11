import { code128Svg } from './code128';

/**
 * BLOCO 277 — DANFE A4 no LAYOUT CLÁSSICO OFICIAL (dono: "vc mudou o layout
 * da nota fiscal quero que volte ao layout antigo, em anexo o layout que quero
 * que seja o oficial para todas as nfe a4!" — modelo anexo danfe.pdf, NF-e 263
 * da Focus NFe).
 *
 * O DANFE A4 impresso pela FOCUS segue o leiaute CLÁSSICO SEFAZ (canhoto,
 * cabeçalho com código de barras, destinatário em grade, cálculo do imposto,
 * transportador/volumes, tabela completa de produtos, ISSQN e dados
 * adicionais). Quando uma nota entra IMPORTADA POR XML (sistema de terceiros),
 * ela não tem PDF na Focus — o app gerava um DANFE simplificado (próprio) que
 * NÃO é o layout oficial. Este módulo reproduz o LEIAUTE CLÁSSICO 1:1 a partir
 * do XML autorizado, para TODA NF-e (modelo 55) que o sistema imprimir em A4.
 *
 * Fidelidade ao modelo do dono (danfe.pdf):
 *  - canhoto "RECEBEMOS DE ... OS PRODUTOS CONSTANTES DA NOTA FISCAL INDICADA
 *    ABAIXO" + DATA DE RECEBIMENTO + IDENTIFICAÇÃO E ASSINATURA DO RECEBEDOR;
 *  - cabeçalho: LOGO + emitente | DANFE / DOCUMENTO AUXILIAR / 0-ENTRADA
 *    1-SAÍDA / Nº / SÉRIE / FOLHA | código de barras CODE 128 da chave +
 *    CHAVE DE ACESSO em grupos de 4 + consulta de autenticidade;
 *  - NATUREZA DA OPERAÇÃO | PROTOCOLO DE AUTORIZAÇÃO DE USO (com data-hora);
 *  - IE | INSC. EST. DO SUBST. TRIBUTÁRIO | CNPJ/CPF;
 *  - DESTINATÁRIO/REMETENTE em grade completa (nome, CNPJ, emissão, endereço,
 *    bairro, CEP, data da saída/entrada, município, fone, UF, IE, hora);
 *  - FATURA/DUPLICATAS (grade vazia quando não há cobrança);
 *  - CÁLCULO DO IMPOSTO (11 campos na ordem do leiaute);
 *  - TRANSPORTADOR/VOLUMES (frete por conta, ANTT, placa, volumes, pesos);
 *  - DADOS DO PRODUTO/SERVIÇO com as 14 colunas do leiaute (código, descrição,
 *    NCM, CST, CFOP, unid, quant, valor unit, valor tot, base cálc, vl ICMS,
 *    vl IPI, %ICMS, %IPI) e a GRADE PREENCHENDO A FOLHA (linhas vazias);
 *  - CÁLCULO DO ISSQN;
 *  - DADOS ADICIONAIS: informações complementares + RESERVADO AO FISCO
 *    (infAdFisco do XML).
 *
 * Quantidade e valor unitário são impressos com as CASAS DO LEIAUTE OFICIAL
 * (quant 4 casas / unit 5 casas / valores 2 / pesos 3) exatamente como no
 * modelo anexo ("1,0000", "8,44000", "98,55", "0,000").
 *
 * O HTML nasce AUTOCONTIDO (logo e código de barras inline) e marcado com
 * `<!-- DM-DANFE-A4-CLASSICO -->` — o marcador é o que as notas já arquivadas
 * usam para serem REGERADAS no primeiro download (notasArquivo.ts).
 *
 * DETALHE TÉCNICO: cada LINHA de grade é uma TABELA PRÓPRIA com <colgroup>
 * (o DANFE clássico tem divisórias verticais independentes por linha e o
 * table-layout fixed usa a 1a linha para definir colunas — colgroup evita a
 * armadilha). O título de seção fecha por cima (border-bottom: 0) e a linha
 * seguinte abre (border-top: 0) — contíguo, como no modelo.
 */

const MARCADOR_DANFE_A4 = '<!-- DM-DANFE-A4-CLASSICO -->';
const LINHAS_PRODUTO_FOLHA = 36; // grade vazia até encher a folha A4

/** Marca no HTML gerado — notas já arquivadas sem ela são REGERADAS no download. */
export const MARCADOR_DANFE_A4_CLASSICO = MARCADOR_DANFE_A4;

/**
 * BLOCO 277 — porta única a partir do XML BRUTO do procNFe: parse completo +
 * leiaute clássico. `cnpjEmitenteConta` decide o LOGO DOCE MANIA (só quando a
 * nota é do próprio emitente — nota de terceiro sai sem logo). Devolve null
 * quando o XML não é um procNFe legível para o leiaute (o chamador cai no
 * simplificado e a nota nunca se perde).
 */
export function gerarDanfeA4DeXml(xml: string, cnpjEmitenteConta?: string): string | null {
  const dados = parseProcNFeParaDanfeA4(xml);
  if (!dados) return null;
  const mesmoEmitente = !!cnpjEmitenteConta && dados.emitente.cnpj.replace(/\D/g, '') === cnpjEmitenteConta;
  return gerarDanfeA4Classico(dados, { logoDoceMania: mesmoEmitente });
}

// ---------------------------------------------------------------------------
// parse completo do procNFe
// ---------------------------------------------------------------------------

export interface DanfeA4Item {
  codigo: string;
  descricao: string;
  ncm: string;
  cst: string; // origem + CST/CSOSN (ex.: 0101, como no modelo)
  cfop: string;
  unidade: string;
  quantidade: number;
  valorUnitario: number;
  valorTotal: number;
  baseIcms: number;
  valorIcms: number;
  valorIpi: number;
  pIcms: number;
  pIpi: number;
}

export interface DanfeA4Data {
  cancelada: boolean;
  chave: string;
  numero: string;
  serie: string;
  tpNF: string; // '0' entrada | '1' saída
  natureza: string;
  protocolo: string;
  protocoloData: string;
  dataEmissao: string;
  dataSaida: string;
  horaSaida: string;
  emitente: {
    cnpj: string; nome: string; ie: string; ieST: string;
    logradouro: string; numero: string; complemento: string;
    bairro: string; municipio: string; uf: string; cep: string; fone: string;
  };
  destinatario: {
    doc: string; nome: string; ie: string;
    logradouro: string; numero: string; complemento: string;
    bairro: string; municipio: string; uf: string; cep: string; fone: string;
  };
  transportador: {
    modFrete: string; nome: string; cnpjCpf: string; endereco: string;
    municipio: string; uf: string; ie: string; rntc: string; placa: string; placaUf: string;
  };
  volumes: { quantidade: number; especie: string; marca: string; numeracao: string; pesoBruto: number; pesoLiquido: number };
  fatura: { numero: string; vOrig: number; vDesc: number; vLiq: number } | null;
  duplicatas: { numero: string; vencimento: string; valor: number }[];
  itens: DanfeA4Item[];
  totais: {
    baseIcms: number; valorIcms: number; baseIcmsSt: number; valorIcmsSt: number;
    valorProdutos: number; valorFrete: number; valorSeguro: number; valorDesconto: number;
    valorOutro: number; valorIpi: number; valorNota: number;
  };
  issqn: { valorServicos: number; base: number; valor: number };
  inscricaoMunicipal: string;
  infAdFisco: string;
  infCpl: string;
  simplesNacional: boolean;
}

function bloco(texto: string, tagN: string): string {
  const m = new RegExp(`<${tagN}(?:\\s[^>]*)?>([\\s\\S]*?)</${tagN}>`, 'i').exec(texto);
  return m ? m[1] : '';
}

function tag(b: string, nome: string): string {
  const m = new RegExp(`<${nome}>([^<]*)</${nome}>`, 'i').exec(b);
  return m ? m[1].trim() : '';
}

function num(v: string | undefined): number {
  const n = Number(String(v || '').replace(',', '.'));
  return Number.isFinite(n) ? n : 0;
}

/** dhEmi "2026-12-03T08:31:00-03:00" -> "03/12/2026" (sem depender de fuso). */
function dataTag(b: string, nome: string): string {
  const bruto = tag(b, nome);
  if (!bruto) return '';
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(bruto);
  return m ? `${m[3]}/${m[2]}/${m[1]}` : bruto;
}

/** dhSaiEnt -> hora "08:31:00" (hSaiEnt tag própria quando vier). */
function horaDe(b: string, tagData: string, tagHora: string): string {
  const direta = tag(b, tagHora);
  if (direta) return direta;
  const m = /T(\d{2}:\d{2}:\d{2})/.exec(tag(b, tagData));
  return m ? m[1] : '';
}

/** ISO "2026-12-03T08:39:37-03:00" -> "03/12/2026 08:39:37" (sem fuso extra). */
function dataHoraISO(iso: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}:\d{2})(:\d{2})?/.exec(String(iso || ''));
  return m ? `${m[3]}/${m[2]}/${m[1]} ${m[4]}${m[5] || ''}` : String(iso || '');
}

export function parseProcNFeParaDanfeA4(xml: string): DanfeA4Data | null {
  try {
    const chave = (/Id="NFe(\d{44})"/i.exec(xml) || [])[1] || (/(\d{44})/.exec(tag(xml, 'chNFe')) || [])[1] || '';
    if (!/^\d{44}$/.test(chave)) return null;

    const inf = bloco(xml, 'infNFe');
    const ide = bloco(inf || xml, 'ide');
    const emit = bloco(inf || xml, 'emit');
    const enderEmit = bloco(emit, 'enderEmit');
    const dest = bloco(inf || xml, 'dest');
    const enderDest = bloco(dest, 'enderDest');
    const tot = bloco(inf || xml, 'ICMSTot');
    const issqn = bloco(inf || xml, 'ISSQNTot');
    const transp = bloco(inf || xml, 'transp');
    const transporta = bloco(transp, 'transporta');
    const veic = bloco(transp, 'veicTransp');
    const cobr = bloco(inf || xml, 'cobr');
    const fat = bloco(cobr, 'fat');
    const infAdic = bloco(inf || xml, 'infAdic');
    const prot = bloco(xml, 'protNFe');
    const cStat = tag(prot, 'cStat') || tag(xml, 'cStat');

    // ---- itens (14 colunas do leiaute) ----
    const itens: DanfeA4Item[] = [];
    for (const m of xml.matchAll(/<det\s[^>]*nItem="(\d+)"[^>]*>([\s\S]*?)<\/det>/gi)) {
      const det = m[2];
      const prod = bloco(det, 'prod');
      if (!prod) continue;
      const icms = bloco(det, 'ICMS');
      const ipi = bloco(det, 'IPI');
      const orig = tag(icms, 'orig');
      const cst = tag(icms, 'CST') || tag(icms, 'CSOSN');
      itens.push({
        codigo: tag(prod, 'cProd'),
        descricao: tag(prod, 'xProd'),
        ncm: tag(prod, 'NCM'),
        cst: `${orig}${cst}`.trim(),
        cfop: tag(prod, 'CFOP'),
        unidade: tag(prod, 'uCom') || 'UN',
        quantidade: num(tag(prod, 'qCom')),
        valorUnitario: num(tag(prod, 'vUnCom')),
        valorTotal: num(tag(prod, 'vProd')),
        baseIcms: num(tag(icms, 'vBC')),
        valorIcms: num(tag(icms, 'vICMS')),
        valorIpi: num(tag(ipi, 'vIPI')),
        pIcms: num(tag(icms, 'pICMS')),
        pIpi: num(tag(ipi, 'pIPI')),
      });
    }

    // ---- volumes (vários vol -> soma o que soma) ----
    let volQtd = 0, pesoB = 0, pesoL = 0, especie = '', marca = '', numeracao = '';
    for (const m of transp.matchAll(/<vol(?:\s[^>]*)?>([\s\S]*?)<\/vol>/gi)) {
      const v = m[1];
      volQtd += num(tag(v, 'qVol'));
      pesoB += num(tag(v, 'pesoB'));
      pesoL += num(tag(v, 'pesoL'));
      if (!especie) especie = tag(v, 'esp');
      if (!marca) marca = tag(v, 'marca');
      if (!numeracao) numeracao = tag(v, 'nVol');
    }

    // ---- duplicatas ----
    const duplicatas: { numero: string; vencimento: string; valor: number }[] = [];
    for (const m of cobr.matchAll(/<dup(?:\s[^>]*)?>([\s\S]*?)<\/dup>/gi)) {
      const d = m[1];
      const venc = tag(d, 'dVenc');
      const mv = /^(\d{4})-(\d{2})-(\d{2})/.exec(venc);
      duplicatas.push({
        numero: tag(d, 'nDup'),
        vencimento: mv ? `${mv[3]}/${mv[2]}/${mv[1]}` : venc,
        valor: num(tag(d, 'vDup')),
      });
    }

    return {
      cancelada: /^(101|135|151|155)/.test(cStat),
      chave,
      numero: tag(ide, 'nNF'),
      serie: tag(ide, 'serie'),
      tpNF: tag(ide, 'tpNF') || '1',
      natureza: tag(ide, 'natOp'),
      protocolo: tag(prot, 'nProt'),
      protocoloData: tag(prot, 'dhRecbto'),
      dataEmissao: dataTag(ide, 'dhEmi') || dataTag(ide, 'dEmi'),
      dataSaida: dataTag(ide, 'dhSaiEnt') || dataTag(ide, 'dSaiEnt') || dataTag(ide, 'dhEmi') || dataTag(ide, 'dEmi'),
      horaSaida: horaDe(ide, 'dhSaiEnt', 'hSaiEnt') || horaDe(ide, 'dhEmi', ''),
      emitente: {
        cnpj: tag(emit, 'CNPJ'),
        nome: tag(emit, 'xNome'),
        ie: tag(emit, 'IE'),
        ieST: tag(emit, 'IEst') || tag(emit, 'IEST'),
        logradouro: tag(enderEmit, 'xLgr'),
        numero: tag(enderEmit, 'nro'),
        complemento: tag(enderEmit, 'xCpl'),
        bairro: tag(enderEmit, 'xBairro'),
        municipio: tag(enderEmit, 'xMun'),
        uf: tag(enderEmit, 'UF'),
        cep: tag(enderEmit, 'CEP'),
        fone: tag(enderEmit, 'fone'),
      },
      destinatario: {
        doc: tag(dest, 'CNPJ') || tag(dest, 'CPF'),
        nome: tag(dest, 'xNome'),
        ie: tag(dest, 'IE'),
        logradouro: tag(enderDest, 'xLgr'),
        numero: tag(enderDest, 'nro'),
        complemento: tag(enderDest, 'xCpl'),
        bairro: tag(enderDest, 'xBairro'),
        municipio: tag(enderDest, 'xMun'),
        uf: tag(enderDest, 'UF'),
        cep: tag(enderDest, 'CEP'),
        fone: tag(enderDest, 'fone'),
      },
      transportador: {
        modFrete: tag(transp, 'modFrete') || '9',
        nome: tag(transporta, 'xNome'),
        cnpjCpf: tag(transporta, 'CNPJ') || tag(transporta, 'CPF'),
        endereco: tag(transporta, 'xEnder'),
        municipio: tag(transporta, 'xMun'),
        uf: tag(transporta, 'UF'),
        ie: tag(transporta, 'IE'),
        rntc: tag(veic, 'RNTC'),
        placa: tag(veic, 'placa'),
        placaUf: tag(veic, 'UF'),
      },
      volumes: { quantidade: volQtd, especie, marca, numeracao, pesoBruto: pesoB, pesoLiquido: pesoL },
      fatura: fat ? {
        numero: tag(fat, 'nFat'),
        vOrig: num(tag(fat, 'vOrig')),
        vDesc: num(tag(fat, 'vDesc')),
        vLiq: num(tag(fat, 'vLiq')),
      } : null,
      duplicatas,
      itens,
      totais: {
        baseIcms: num(tag(tot, 'vBC')),
        valorIcms: num(tag(tot, 'vICMS')),
        baseIcmsSt: num(tag(tot, 'vBCST')),
        valorIcmsSt: num(tag(tot, 'vST')),
        valorProdutos: num(tag(tot, 'vProd')),
        valorFrete: num(tag(tot, 'vFrete')),
        valorSeguro: num(tag(tot, 'vSeg')),
        valorDesconto: num(tag(tot, 'vDesc')),
        valorOutro: num(tag(tot, 'vOutro')),
        valorIpi: num(tag(tot, 'vIPI')),
        valorNota: num(tag(tot, 'vNF')),
      },
      issqn: {
        valorServicos: num(tag(issqn, 'vServ')),
        base: num(tag(issqn, 'vBC')),
        valor: num(tag(issqn, 'vISS')),
      },
      inscricaoMunicipal: tag(emit, 'IM'),
      infAdFisco: tag(infAdic, 'infAdFisco'),
      infCpl: tag(infAdic, 'infCpl'),
      simplesNacional: /<CRT>\s*[12]\s*<\/CRT>/i.test(emit) || /<CSOSN>\d{3}<\/CSOSN>/i.test(xml),
    };
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// formatação (igual ao modelo: quant 4 casas, unit 5, valores 2, pesos 3)
// ---------------------------------------------------------------------------

function n2(v: number): string {
  return (v || 0).toFixed(2).replace('.', ',');
}
function n4(v: number): string {
  return (v || 0).toFixed(4).replace('.', ',');
}
function n5(v: number): string {
  return (v || 0).toFixed(5).replace('.', ',');
}
function n3(v: number): string {
  return (v || 0).toFixed(3).replace('.', ',');
}

const FRETE_POR_CONTA: Record<string, string> = {
  '0': '0 - EMITENTE',
  '1': '1 - DESTINATÁRIO/REMETENTE',
  '2': '2 - TERCEIROS',
  '9': '9 - SEM FRETE',
};

/** Chave em 11 grupos de 4 — "4326 1263 7204 4300 0177 5500 1000 0002 6316 6581 4713". */
/** BLOCO 278 — Nº da NF-e no formato do LEIAUTE OFICIAL: 9 dígitos com pontos
 *  de milhar, exatamente como no modelo do dono ("Nº 000.000.309"). */
function numeroNF9(numero: string): string {
  const dig = String(numero || '').replace(/\D/g, '');
  const p9 = (dig || '0').padStart(9, '0').slice(-9);
  return `${p9.slice(0, 3)}.${p9.slice(3, 6)}.${p9.slice(6, 9)}`;
}

function chaveFormatada(chave: string): string {
  return String(chave || '').replace(/\D/g, '').replace(/(\d{4})(?=\d)/g, '$1 ').trim();
}

/** Logo Doce Mania inline (self-contained — marca do emitente no modelo). */
const LOGO_DOCE_MANIA_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 30 30" width="34" height="34" style="vertical-align:middle" role="img" aria-label="Doce Mania"><circle cx="15" cy="15" r="13.5" fill="#FFD23F"/><path d="M6 17c0-5 4-9 9-9s9 4 9 9" fill="none" stroke="#2D2D2D" stroke-width="3.2" stroke-linecap="round"/><circle cx="15" cy="17" r="2.6" fill="#2D2D2D"/></svg>`;

// ---------------------------------------------------------------------------
// gerador do HTML A4 (leiaute clássico)
// ---------------------------------------------------------------------------

export function gerarDanfeA4Classico(n: DanfeA4Data, opts?: { logoDoceMania?: boolean }): string {
  const esc = (s: string) => String(s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const v = (s: string) => esc(s || '—');
  const campo = (rotulo: string, conteudo: string, classe = '') =>
    `<span class="lbl">${esc(rotulo)}</span><span class="val ${classe}">${conteudo}</span>`;

  const entrada = n.tpNF === '0';
  const modo = entrada ? '0 - ENTRADA' : '1 - SAÍDA';
  const frete = FRETE_POR_CONTA[n.transportador.modFrete] || '9 - SEM FRETE';
  const barras = code128Svg(n.chave, { larguraMm: 78, alturaMm: 9 });

  // informações complementares: linhas do Simples (idênticas ao modelo) + texto do XML
  const infoSimples = n.simplesNacional
    ? `I - "DOCUMENTO EMITIDO POR ME OU EPP OPTANTE PELO SIMPLES NACIONAL";\nII - "NAO GERA DIREITO A CREDITO FISCAL DE ICMS, DE ISS E DE IPI".`
    : '';
  const infoTexto = [infoSimples, n.infCpl, n.infAdFisco].filter(Boolean).join('\n');

  // grade de produtos: itens + linhas vazias até encher a folha (modelo clássico)
  const itensHtml = n.itens.map((it) => `
      <tr>
        <td class="c mono">${esc(it.codigo).slice(0, 14)}</td>
        <td>${esc(it.descricao).slice(0, 110)}</td>
        <td class="c">${esc(it.ncm)}</td>
        <td class="c">${esc(it.cst)}</td>
        <td class="c">${esc(it.cfop)}</td>
        <td class="c">${esc(it.unidade)}</td>
        <td class="r">${n4(it.quantidade)}</td>
        <td class="r">${n5(it.valorUnitario)}</td>
        <td class="r">${n2(it.valorTotal)}</td>
        <td class="r">${n2(it.baseIcms)}</td>
        <td class="r">${n2(it.valorIcms)}</td>
        <td class="r">${n2(it.valorIpi)}</td>
        <td class="r">${n2(it.pIcms)}</td>
        <td class="r">${n2(it.pIpi)}</td>
      </tr>`).join('');
  const vazias = Math.max(0, LINHAS_PRODUTO_FOLHA - n.itens.length);
  const linhasVazias = Array.from({ length: vazias }, () => `
      <tr><td class="c">&nbsp;</td><td>&nbsp;</td><td>&nbsp;</td><td>&nbsp;</td><td>&nbsp;</td><td>&nbsp;</td><td>&nbsp;</td><td>&nbsp;</td><td>&nbsp;</td><td>&nbsp;</td><td>&nbsp;</td><td>&nbsp;</td><td>&nbsp;</td><td>&nbsp;</td></tr>`).join('');

  // duplicatas dentro da caixa FATURA/DUPLICATAS (vazia quando não há — modelo)
  const dupLinha = n.duplicatas.length > 0
    ? `<div class="dups">${n.duplicatas.map(d => `<span>DUPL. ${esc(d.numero || '—')} — VENC. ${v(d.vencimento)} — ${n2(d.valor)}</span>`).join(' &nbsp;·&nbsp; ')}</div>`
    : '';

  const emitLinha1 = [n.emitente.logradouro, n.emitente.numero, n.emitente.complemento].filter(Boolean).join(', ');
  const emitLinha2 = [n.emitente.bairro, n.emitente.cep ? `CEP ${n.emitente.cep}` : '', [n.emitente.municipio, n.emitente.uf].filter(Boolean).join('/')].filter(Boolean).join(' - ');

  return `<!DOCTYPE html>
<html lang="pt-BR"><head><meta charset="utf-8">
<title>DANFE ${entrada ? 'NF-e de entrada' : 'NF-e'} nº ${esc(n.numero)} Série ${esc(n.serie)}</title>
<style>
  /* BLOCO 277 — leiaute clássico oficial (modelo danfe.pdf do dono) */
  @page { size: A4 portrait; margin: 6mm 7mm; }
  * { box-sizing: border-box; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  html, body { margin: 0; padding: 0; background: #fff; }
  body { font-family: Arial, Helvetica, sans-serif; font-size: 8px; color: #000; width: 196mm; margin: 0 auto; }
  table { width: 100%; border-collapse: collapse; table-layout: fixed; }
  td, th { border: 1px solid #000; padding: 1px 3px; vertical-align: top; overflow: hidden; word-wrap: break-word; }
  .lbl { font-size: 6.2px; text-transform: uppercase; letter-spacing: .2px; display: block; white-space: nowrap; overflow: hidden; }
  .val { font-size: 9px; display: block; min-height: 10px; }
  .val.big { font-size: 10px; font-weight: 700; }
  .c { text-align: center; }
  .r { text-align: right; }
  .mono { font-family: 'Courier New', monospace; }
  .sec td { border-bottom: 0; font-weight: 700; font-size: 7px; letter-spacing: .4px; text-transform: uppercase; padding: 1px 3px; }
  .cor td { border-top: 0; }
  .cor:last-of-type td { border-bottom: 1px solid #000; }
  .grade-prod th { font-size: 6.4px; text-transform: uppercase; font-weight: 700; padding: 1px 2px; text-align: center; border-top: 0; }
  .grade-prod td { padding: 1px 2px; font-size: 7.4px; border-top: 0; border-bottom: 1px solid #000; }
  .grade-prod tr:last-child td { border-bottom: 1px solid #000; }
  .dups { padding: 4px 3px 3px; font-size: 8px; }
  .corte { border: 0; border-top: 1px dashed #000; margin: 0; }
  .tarja { margin-top: 6px; border: 1.4px solid #dc2626; color: #dc2626; background: #fef2f2; font-weight: 900; text-transform: uppercase; letter-spacing: 1px; text-align: center; padding: 4px; font-size: 10px; }
  @media print { body { width: auto; } }
</style></head>
<body>
${MARCADOR_DANFE_A4}

<!-- ============ CANHOTO ============ -->
<table>
  <colgroup><col style="width:22%"><col style="width:58%"><col style="width:20%"></colgroup>
  <tr>
    <td colspan="2">
      <span class="lbl">Recebemos de ${esc(n.emitente.nome)} os produtos constantes da nota fiscal indicada abaixo</span>
      <span class="val">&nbsp;</span>
    </td>
    <td rowspan="2" class="c">
      <span class="lbl c">NF-e</span>
      <span class="val big">Nº ${numeroNF9(n.numero)}</span>
      <span class="val big">SÉRIE ${esc(n.serie)}</span>
    </td>
  </tr>
  <tr>
    <td>${campo('Data de recebimento', '&nbsp;')}</td>
    <td>${campo('Identificação e assinatura do recebedor', '&nbsp;')}</td>
  </tr>
</table>
<div class="corte"></div>

<!-- ============ CABEÇALHO ============ -->
<table>
  <colgroup><col style="width:33%"><col style="width:24%"><col style="width:43%"></colgroup>
  <tr>
    <td class="c">
      ${opts?.logoDoceMania ? `${LOGO_DOCE_MANIA_SVG}<br>` : ''}
      <div style="font-weight:700;font-size:9px;margin-top:2px">${esc(n.emitente.nome)}</div>
      <div style="margin-top:2px">${v(emitLinha1)}<br>${v(emitLinha2)}${n.emitente.fone ? `<br>Fone: ${esc(n.emitente.fone)}` : ''}</div>
    </td>
    <td class="c">
      <div style="font-weight:900;font-size:17px;letter-spacing:1px">DANFE</div>
      <div style="font-size:6.6px">DOCUMENTO AUXILIAR DA NOTA<br>FISCAL ELETRÔNICA</div>
      <div style="margin-top:5px;font-weight:700">${modo}</div>
      <div style="margin-top:4px;font-weight:700">Nº ${numeroNF9(n.numero)}</div>
      <div style="font-weight:700">SÉRIE ${esc(n.serie)}</div>
      <div style="margin-top:4px">FOLHA 1 de 1</div>
    </td>
    <td class="c">
      <div style="overflow:hidden">${barras || `<span class="mono" style="letter-spacing:1px">${chaveFormatada(n.chave)}</span>`}</div>
      <div style="margin-top:2px" class="lbl c">Chave de acesso</div>
      <div class="mono c" style="font-size:7.2px;letter-spacing:.4px;font-weight:700;white-space:nowrap">${chaveFormatada(n.chave)}</div>
      <div style="margin-top:3px;font-size:6.4px;line-height:1.35">Consulta de autenticidade no portal nacional da NF-e<br>www.nfe.fazenda.gov.br/portal ou no site da Sefaz Autorizadora</div>
    </td>
  </tr>
</table>

<!-- natureza + protocolo + documento do emitente -->
<table class="cor">
  <colgroup><col style="width:76%"><col style="width:24%"></colgroup>
  <tr>
    <td>${campo('Natureza da operação', v(n.natureza))}</td>
    <td>${campo('Protocolo de autorização de uso', `${esc(n.protocolo || '—')}${n.protocoloData ? ` ${dataHoraISO(n.protocoloData)}` : ''}`)}</td>
  </tr>
</table>
<table class="cor">
  <colgroup><col style="width:43%"><col style="width:33%"><col style="width:24%"></colgroup>
  <tr>
    <td>${campo('Inscrição estadual', v(n.emitente.ie))}</td>
    <td>${campo('Insc. estadual do subst. tributário', v(n.emitente.ieST))}</td>
    <td>${campo('CNPJ/CPF', v(n.emitente.cnpj))}</td>
  </tr>
</table>

<!-- ============ DESTINATÁRIO / REMETENTE ============ -->
<table class="sec"><tr><td>Destinatário / Remetente</td></tr></table>
<table class="cor">
  <colgroup><col style="width:53%"><col style="width:27%"><col style="width:20%"></colgroup>
  <tr>
    <td>${campo('Nome/Razão social', v(n.destinatario.nome))}</td>
    <td>${campo('CNPJ/CPF', v(n.destinatario.doc))}</td>
    <td>${campo('Data da emissão', v(n.dataEmissao))}</td>
  </tr>
</table>
<table class="cor">
  <colgroup><col style="width:44%"><col style="width:16%"><col style="width:10%"><col style="width:30%"></colgroup>
  <tr>
    <td>${campo('Endereço', v([n.destinatario.logradouro, n.destinatario.numero, n.destinatario.complemento].filter(Boolean).join(', ')))}</td>
    <td>${campo('Bairro', v(n.destinatario.bairro))}</td>
    <td>${campo('CEP', v(n.destinatario.cep))}</td>
    <td>${campo('Data da saída/entrada', v(n.dataSaida))}</td>
  </tr>
</table>
<table class="cor">
  <colgroup><col style="width:27%"><col style="width:17%"><col style="width:10%"><col style="width:26%"><col style="width:20%"></colgroup>
  <tr>
    <td>${campo('Município', v(n.destinatario.municipio))}</td>
    <td>${campo('Fone/Fax', v(n.destinatario.fone))}</td>
    <td>${campo('UF', v(n.destinatario.uf))}</td>
    <td>${campo('Inscrição estadual', v(n.destinatario.ie))}</td>
    <td>${campo('Hora de saída', v(n.horaSaida))}</td>
  </tr>
</table>

<!-- ============ FATURA / DUPLICATAS ============ -->
<table class="sec"><tr><td>Fatura / Duplicatas</td></tr></table>
<table class="cor">
  <colgroup>${n.fatura ? '<col style="width:34%"><col style="width:22%"><col style="width:22%"><col style="width:22%">' : '<col style="width:100%">'}</colgroup>
  <tr>${n.fatura
    ? `<td>${campo('Número', v(n.fatura.numero))}</td>
       <td>${campo('Valor original', n2(n.fatura.vOrig), 'r')}</td>
       <td>${campo('Valor desconto', n2(n.fatura.vDesc), 'r')}</td>
       <td>${campo('Valor líquido', n2(n.fatura.vLiq), 'r')}</td>`
    : `<td>&nbsp;</td>`}</tr>
</table>
${dupLinha ? `<div class="borda">${dupLinha}</div>` : ''}

<!-- ============ CÁLCULO DO IMPOSTO ============ -->
<table class="sec"><tr><td>Cálculo do imposto</td></tr></table>
<table class="cor">
  <colgroup><col style="width:20%"><col style="width:16%"><col style="width:20%"><col style="width:16%"><col style="width:28%"></colgroup>
  <tr>
    <td>${campo('Base de cálculo do ICMS', n2(n.totais.baseIcms), 'r')}</td>
    <td>${campo('Valor do ICMS', n2(n.totais.valorIcms), 'r')}</td>
    <td>${campo('Base de cálculo do ICMS ST', n2(n.totais.baseIcmsSt), 'r')}</td>
    <td>${campo('Valor do ICMS ST', n2(n.totais.valorIcmsSt), 'r')}</td>
    <td>${campo('Valor total dos produtos', n2(n.totais.valorProdutos), 'r big')}</td>
  </tr>
</table>
<table class="cor">
  <colgroup><col style="width:15%"><col style="width:14%"><col style="width:13%"><col style="width:14%"><col style="width:14%"><col style="width:30%"></colgroup>
  <tr>
    <td>${campo('Valor do frete', n2(n.totais.valorFrete), 'r')}</td>
    <td>${campo('Valor do seguro', n2(n.totais.valorSeguro), 'r')}</td>
    <td>${campo('Desconto', n2(n.totais.valorDesconto), 'r')}</td>
    <td>${campo('Outras despesas', n2(n.totais.valorOutro), 'r')}</td>
    <td>${campo('Valor do IPI', n2(n.totais.valorIpi), 'r')}</td>
    <td>${campo('Valor total da nota', n2(n.totais.valorNota), 'r big')}</td>
  </tr>
</table>

<!-- ============ TRANSPORTADOR / VOLUMES ============ -->
<table class="sec"><tr><td>Transportador / Volumes transportados</td></tr></table>
<table class="cor">
  <colgroup><col style="width:40%"><col style="width:22%"><col style="width:12%"><col style="width:12%"><col style="width:6%"><col style="width:8%"></colgroup>
  <tr>
    <td>${campo('Razão social', v(n.transportador.nome))}</td>
    <td>${campo('Frete por conta', v(frete))}</td>
    <td>${campo('Código ANTT', v(n.transportador.rntc))}</td>
    <td>${campo('Placa do veículo', v(n.transportador.placa))}</td>
    <td>${campo('UF', v(n.transportador.placaUf))}</td>
    <td>${campo('CNPJ/CPF', v(n.transportador.cnpjCpf))}</td>
  </tr>
</table>
<table class="cor">
  <colgroup><col style="width:40%"><col style="width:34%"><col style="width:6%"><col style="width:20%"></colgroup>
  <tr>
    <td>${campo('Endereço', v(n.transportador.endereco))}</td>
    <td>${campo('Município', v(n.transportador.municipio))}</td>
    <td>${campo('UF', v(n.transportador.uf))}</td>
    <td>${campo('Inscrição estadual', v(n.transportador.ie))}</td>
  </tr>
</table>
<table class="cor">
  <colgroup><col style="width:15%"><col style="width:15%"><col style="width:15%"><col style="width:15%"><col style="width:20%"><col style="width:20%"></colgroup>
  <tr>
    <td>${campo('Quantidade', String(n.volumes.quantidade || 0))}</td>
    <td>${campo('Espécie', v(n.volumes.especie))}</td>
    <td>${campo('Marca', v(n.volumes.marca))}</td>
    <td>${campo('Numeração', v(n.volumes.numeracao))}</td>
    <td>${campo('Peso bruto', n3(n.volumes.pesoBruto), 'r')}</td>
    <td>${campo('Peso líquido', n3(n.volumes.pesoLiquido), 'r')}</td>
  </tr>
</table>

<!-- ============ DADOS DO PRODUTO / SERVIÇO ============ -->
<table class="sec"><tr><td>Dados do produto / serviço</td></tr></table>
<table class="grade-prod">
  <colgroup><col style="width:9%"><col style="width:22%"><col style="width:9%"><col style="width:5.5%"><col style="width:6%"><col style="width:5.5%"><col style="width:8%"><col style="width:9%"><col style="width:8%"><col style="width:7%"><col style="width:6.5%"><col style="width:5.5%"><col style="width:5.5%"><col style="width:5%"></colgroup>
  <thead>
    <tr>
      <th>Código</th><th>Descrição</th><th>NCM</th><th>CST</th><th>CFOP</th><th>Unid</th>
      <th>Quant</th><th>Valor unit</th><th>Valor tot</th><th>Base cálc</th><th>Vl. ICMS</th>
      <th>Vl. IPI</th><th>%ICMS</th><th>%IPI</th>
    </tr>
  </thead>
  <tbody>${itensHtml}${linhasVazias}
  </tbody>
</table>

<!-- ============ CÁLCULO DO ISSQN ============ -->
<table class="sec"><tr><td>Cálculo do ISSQN</td></tr></table>
<table class="cor">
  <colgroup><col style="width:34%"><col style="width:22%"><col style="width:22%"><col style="width:22%"></colgroup>
  <tr>
    <td>${campo('Inscrição municipal', v(n.inscricaoMunicipal))}</td>
    <td>${campo('Valor total dos serviços', n2(n.issqn.valorServicos), 'r')}</td>
    <td>${campo('Base de cálculo do ISSQN', n2(n.issqn.base), 'r')}</td>
    <td>${campo('Valor do ISSQN', n2(n.issqn.valor), 'r')}</td>
  </tr>
</table>

<!-- ============ DADOS ADICIONAIS ============ -->
<table class="sec"><tr><td>Dados adicionais</td></tr></table>
<table class="cor">
  <colgroup><col style="width:75%"><col style="width:25%"></colgroup>
  <tr>
    <td style="height:104px">
      <span class="lbl">Informações complementares</span>
      <div style="font-size:7.6px;line-height:1.45;white-space:pre-wrap;margin-top:2px">${esc(infoTexto || '—')}</div>
    </td>
    <td>
      <span class="lbl">Reservado ao fisco</span>
      <div>&nbsp;</div>
    </td>
  </tr>
</table>

${n.cancelada ? '<div class="tarja">Nota cancelada na SEFAZ</div>' : ''}

</body></html>`;
}

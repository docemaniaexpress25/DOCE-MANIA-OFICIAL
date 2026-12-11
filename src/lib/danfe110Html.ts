import { code128Svg } from './code128';
import { extrairDaChave, mascaraCnpjCpf } from './danfeTexto';
import { DanfeFiscalData } from './danfe80';
import {
  ascii,
  chaveGrupos4,
  dataHoraDe,
  escapeHtml,
  linhasEndereco,
  money,
  qtd4,
  tributosDoTexto,
  unit5,
} from './danfe80Html';

/**
 * BLOCO 282 — MINI DANFE 110mm (RETRATO) — NF-e (modelo 55) e NFC-e (modelo 65).
 *
 * Pedido do dono (verbatim): "hoje ja temos impressao de cupom e nfe(mini
 * danfe) e nfc e tbm o mini boleto em 80mm! preciso que crie o layout para
 * imprimir tbm em 110mm! ... crie com todas as informaçoes importantes!".
 *
 * Mesma fonte de dados do MINI DANFE 80mm (DanfeFiscalData — o XML AUTORIZADO
 * da SEFAZ via endpoint /api/notas/cupom, BLOCO 150: o cupom NUNCA sai dos
 * dados da venda) e as MESMAS SECOES secao por secao — o que muda e o TAMANHO
 * do papel (103mm imprimiveis) e o que ele permite:
 *
 *   - FONTE MAIOR (base 9pt contra 8pt do 80mm) — mais legivel na rua;
 *   - EMITENTE e DESTINATARIO LADO A LADO (duas colunas, como o A4);
 *   - CALCULO DO IMPOSTO com 4 casas por linha (A4-like) sem aperto;
 *   - FORMA DE PAGAMENTO com mais respiro + TROCO;
 *   - CODE 128 da chave em 98mm x 15mm (contra 65,5 x 12 do 80mm);
 *   - RECEBIMENTO DA MERCADORIA (so NF-e, igual ao 80mm).
 *
 * Geometria (impressao110.ts): rolo 110mm = cabeca 832 dots (104mm); pagina
 * em 103mm para NUNCA cortar o lado direito em escala 100% (mesma regra do
 * 70mm-de-pagina no papel 80mm, BLOCO 163).
 *
 * Saida: DOCUMENTO HTML COMPLETO (@page 103mm auto) pronto para o canal USB
 * (usbPrint.imprimirHtmlViaUsb) e para a RASTERIZACAO do canal Bluetooth
 * (variante raster: mesmo papel sem @media screen/.hint -> btRaster
 * htmlParaEscposRaster com larguraDots 832 — impressao110.DOTS_110).
 */

const CSS_DANFE110_BASE = `@page { size: 103mm auto; margin: 0; }
html, body { margin: 0; padding: 0; background: #ffffff; }
* { box-sizing: border-box; }
body { font-family: 'Consolas', 'Liberation Mono', 'DejaVu Sans Mono', 'Courier New', monospace; color: #000;
  background: #fff; -webkit-print-color-adjust: exact; print-color-adjust: exact;
  /* traco engrossado (mesma tecnica do 80mm, BLOCO 161): a termica 203dpi
     perde pontos finos; o stroke nao muda a largura das colunas monoespacadas */
  -webkit-text-stroke: 0.15px #000; text-rendering: optimizeLegibility; }
.hint { display: none; }
.poster { width: 103mm; background: #fff; padding: 3mm 2.6mm 2mm 2.6mm; font-size: 9pt; line-height: 1.32; }
.row { display: flex; flex-wrap: wrap; justify-content: space-between; max-width: 100%; }
.hd-left { font-size: 9pt; font-weight: bold; }
.hd-left .t2 { font-weight: normal; font-size: 8.2pt; }
.hd-right { text-align: right; font-size: 9pt; font-weight: bold; white-space: nowrap; }
.hd-right .out { font-weight: normal; }
.destaque { display: flex; border: 1.6px solid #000; margin-top: 1.5mm; }
.destaque > div { padding: 1.3mm 1.6mm; min-width: 0; }
.destaque .vlr { flex: 1 1 auto; border-right: 1.6px solid #000; }
.destaque .vlr b { font-size: 15pt; line-height: 1.15; display: block; }
.destaque .lbl { font-size: 8pt; font-weight: bold; }
.destaque .side { flex: 0 0 34mm; font-size: 8.4pt; }
.destaque .side b { display: block; font-size: 9pt; }
.bc-wrap { text-align: center; margin: 1.6mm 0 0 0; }
.bc-wrap svg { display: block; margin: 0 auto; max-width: 100%; }
.box { border: 1px solid #000; padding: 1mm 1.4mm; margin-top: 1.4mm; }
.box .lbl { font-size: 8.1pt; font-weight: bold; }
.box .val { font-size: 9pt; word-break: break-all; }
.box .val.chv { word-break: break-word; letter-spacing: 0.4px; line-height: 1.45; font-weight: bold; }
.grid2 { display: flex; flex-wrap: wrap; max-width: 100%; margin-top: 1.4mm; }
.grid2 > div { flex: 1 1 0; min-width: 0; border: 1px solid #000; padding: 1mm 1.4mm; }
.grid2 > div + div { margin-left: -1px; }
.grid2 .lbl { font-size: 8.1pt; font-weight: bold; }
.grid3 { display: flex; flex-wrap: wrap; max-width: 100%; margin-top: 1.4mm; }
.grid3 > div { flex: 1 1 0; min-width: 0; border: 1px solid #000; padding: 1mm 1.4mm; }
.grid3 > div + div { margin-left: -1px; }
.grid3 .lbl { font-size: 8.1pt; font-weight: bold; }
.emit-name { font-size: 8.6pt; font-weight: bold; word-break: break-word; }
.small { font-size: 8.2pt; }
.sect-title { font-size: 9.2pt; font-weight: bold; margin: 1.6mm 0 0.5mm 0; }
.ihead { display: flex; gap: 0 2mm; font-size: 8.2pt; font-weight: bold;
  border-bottom: 1px solid #000; padding-bottom: 0.6mm; }
.ihead .i-cod { flex: 0 0 15mm; }
.ihead .i-desc { flex: 1 1 auto; min-width: 0; }
.ihead .i-cst { flex: 0 0 15mm; text-align: right; }
.ihead .i-cfop { flex: 0 0 13mm; text-align: right; }
.item { margin: 0.7mm 0 0.8mm 0; }
.item1 { display: flex; gap: 0 2mm; align-items: baseline; font-size: 8.6pt; }
.item1 .cod { font-weight: bold; flex: 0 0 15mm; }
.item1 .desc { font-weight: bold; flex: 1 1 auto; min-width: 0; word-break: break-word; }
.item1 .cst { flex: 0 0 15mm; text-align: right; }
.item1 .cf { flex: 0 0 13mm; text-align: right; }
.item2 { display: flex; flex-wrap: wrap; justify-content: space-between; font-size: 8.6pt; margin-top: 0.3mm; }
.item2 b { font-weight: bold; }
.imp-row { display: flex; max-width: 100%; }
.imp-row > div { flex: 1 1 0; min-width: 0; border: 0.75px solid #000; padding: 0.8mm 1.2mm; }
.imp-row:first-child > div { border-top: none; }
.imp-row > div:first-child { border-left: none; }
.imp-row > div:last-child { border-right: none; }
.imp-row .ilbl { display: block; font-size: 7.4pt; font-weight: bold; line-height: 1.25; }
.imp-row b { display: block; font-size: 8.8pt; margin-top: 0.2mm; }
.imp-row .vnf b { font-size: 9.6pt; }
.tr-grid { display: flex; flex-wrap: wrap; max-width: 100%; border: 1px solid #000; }
.tr-grid > div { border: 0.75px solid #000; padding: 0.8mm 1.4mm; font-size: 8.3pt; }
.tr-grid .lbl { font-weight: bold; font-size: 8.1pt; }
.w20 { flex: 0 0 20%; } .w25 { flex: 0 0 25%; } .w30 { flex: 0 0 30%; } .w40 { flex: 0 0 40%; }
.adic { font-size: 7.8pt; line-height: 1.5; text-align: left; word-break: break-word; }
.fisco { min-height: 8mm; }
.footer { text-align: center; font-size: 7.6pt; margin-top: 1.8mm; }
.rec { border: 0.5mm solid #000; margin-top: 1.6mm; background: #fff; }
.rec-msg { padding: 1.1mm 1.5mm; border-bottom: 0.3mm solid #000;
  font-size: 8.2pt; font-weight: bold; line-height: 1.35; word-break: break-word; }
.rec-row { display: flex; align-items: stretch; }
.rec-data { flex: 0 0 32mm; border-right: 0.3mm solid #000; padding: 1.1mm 1.5mm; }
.rec-sign { flex: 1 1 0; min-width: 0; padding: 1.1mm 1.5mm; }
.rec .lbl { font-size: 7.5pt; font-weight: bold; letter-spacing: 0.2px; }
.rec-dia { font-size: 9.5pt; font-weight: bold; margin-top: 1.6mm; letter-spacing: 0.6px; white-space: nowrap; }
.rec-space { height: 16mm; }
.rec-cut { border-top: 0.3mm dashed #000; margin-top: 1.6mm; padding-top: 1.1mm;
  text-align: center; font-size: 7.5pt; font-weight: bold; letter-spacing: 0.3px; }
.qr-wrap { text-align: center; margin: 1.6mm 0 0 0; }
.qr-wrap img { display: block; margin: 0 auto; width: 34mm; height: 34mm; }
.qr-wrap .qlbl { font-size: 7.8pt; font-weight: bold; margin-top: 0.7mm; }
.alerta { border: 1.2px solid #000; padding: 1.1mm 1.4mm; margin-top: 1.4mm; font-size: 8.4pt; font-weight: bold; text-align: center; }`;

/** @media screen: preview/tela e janela USB (iframe imprime em midia print).
 *  NAO vai na variante raster BT (medicao 1.1x maior e barra escura no papel). */
const CSS_DANFE110_TELA = `\n@media screen {
  html { height: auto; display: flex; justify-content: center; background: #ffffff; }
  body { transform: scale(1.1); transform-origin: top center; margin: 12px 0; }
  .poster { box-shadow: 0 0 24px rgba(0,0,0,0.35); }
  .hint { display: block; background: #0f172a; color: #fff; font-family: Arial, sans-serif;
    font-size: 12px; line-height: 1.4; padding: 8px 10px; text-align: center; }
}`;

export interface Danfe110HtmlOpcoes {
  /** Variante para RASTERIZACAO no canal Bluetooth (sem @media screen/.hint). */
  raster?: boolean;
}

/**
 * Gera o documento HTML completo do MINI DANFE 110mm.
 * Async por causa do QR Code da NFC-e (imagem data URL).
 */
export async function danfe110Html(d: DanfeFiscalData, opcoes?: Danfe110HtmlOpcoes): Promise<string> {
  const raster = opcoes?.raster === true;
  const chave = (d.chave || '').replace(/\D/g, '');
  const info = extrairDaChave(chave);
  const isNfe = (d.modelo === 'NFE') || (info?.mod === '55');

  const numero9 = info?.numero || (d.numero || '').replace(/\D/g, '');
  const serie3 = (info?.serie || (d.serie || '')).replace(/\D/g, '');
  const nfNum = String(Number(numero9 || '0') || 0);
  const serieNum = String(Number(serie3 || '0') || 0);

  const dhEmi = dataHoraDe(d.dataEmissao);
  const dhAut = dataHoraDe(d.dataAutorizacao);
  const natureza = ascii(d.natureza || 'VENDA').toUpperCase();

  const emitNome = ascii((d.emitente?.nome || '').trim()).toUpperCase();
  const emitFant = ascii((d.emitente?.fantasia || '').trim()).toUpperCase();
  const emitCab = (emitFant || emitNome);
  const emitCnpj = (d.emitente?.cnpj || info?.cnpj || '').replace(/\D/g, '');
  const emitIe = ascii((d.emitente?.ie || '').trim());
  const endEmitLinhas = linhasEndereco(d.emitente?.endereco);

  const cliNome = ascii((d.destinatario?.nome || '').trim()).toUpperCase();
  const cliDoc = (d.destinatario?.doc || '').replace(/\D/g, '');
  const cliIe = ascii((d.destinatario?.ie || '').trim());
  const cliEndLinhas = linhasEndereco(d.destinatario?.endereco);

  const itens = d.itens || [];
  const tributos = tributosDoTexto(d.informacoes);

  // QR Code oficial (NFC-e) como imagem — obrigatorio no papel
  let qrHtml = '';
  if (!isNfe && d.qrCode && /^https?:/i.test(d.qrCode)) {
    try {
      const { default: QRCode } = await import('qrcode');
      const data = await QRCode.toDataURL(d.qrCode, { margin: 1, errorCorrectionLevel: 'M', width: 320 });
      qrHtml = `<div class="qr-wrap"><img src="${data}" alt="QR Code de consulta da NFC-e"><div class="qlbl">CONSULTE A NFC-E PELO QR CODE</div></div>`;
    } catch { /* QR indisponivel — cupom segue sem ele */ }
  }

  // ITENS — 1 linha com COD | DESC | CST | CFOP + linha de un/qtd/vUnit/total
  const itensHtml = itens.map((it) => {
    const cod = ascii(it.codigo || '-');
    const desc = ascii(it.descricao || 'ITEM').toUpperCase();
    const un = ascii(it.unidade || 'UN').toLowerCase();
    const cst = ascii(it.cst || '-');
    const cfop = ascii(it.cfop || '-');
    return `<div class="item">
    <div class="item1">
      <span class="cod">${escapeHtml(cod)}</span>
      <span class="desc">${escapeHtml(desc)}</span>
      <span class="cst">${escapeHtml(cst)}</span>
      <span class="cf">${escapeHtml(cfop)}</span>
    </div>
    <div class="item2">
      <span>${escapeHtml(un)}</span><span>${qtd4(it.quantidade)}</span><span>x ${unit5(it.valorUnitario)}</span>
      <b>${money(it.valorTotal)}</b>
    </div>
  </div>`;
  }).join('\n');

  // CALCULO DO IMPOSTO — tributos aproximados (Lei 12.741)
  const tribCell = tributos.federais && tributos.estaduais
    ? `<div><span class="ilbl">TRIB. APROX. FEDERAIS</span><b>${escapeHtml(tributos.federais)}</b></div>
       <div><span class="ilbl">TRIB. APROX. ESTADUAIS</span><b>${escapeHtml(tributos.estaduais)}</b></div>`
    : tributos.federais
      ? `<div><span class="ilbl">TRIB. APROX. FEDERAIS</span><b>${escapeHtml(tributos.federais)}</b></div>`
      : (Number(d.valorTributos) || 0) > 0
        ? `<div><span class="ilbl">TRIB. APROX. TOTAL</span><b>${money(d.valorTributos)}</b></div>`
        : '';

  // FORMA DE PAGAMENTO (BLOCO 180: sempre aparece — NFC-e e NF-e iguais)
  const pags = d.pagamentos || [];
  const pagRows = pags.length
    ? pags.map((pg) => `<div class="imp-row">
      <div><span class="ilbl">FORMA DE PAGAMENTO</span><b>${escapeHtml(ascii(pg.forma || 'PAGAMENTO'))}</b></div>
      <div><span class="ilbl">VALOR (R$)</span><b>${money(pg.valor)}</b></div>
    </div>`).join('\n')
    : `<div class="imp-row">
      <div><span class="ilbl">FORMA DE PAGAMENTO</span><b>NAO INFORMADO NO XML</b></div>
      <div><span class="ilbl">VALOR (R$)</span><b>${money(d.valorTotal)}</b></div>
    </div>`;
  const trocoRow = (Number(d.troco) || 0) > 0
    ? `<div class="imp-row"><div class="vnf"><span class="ilbl">TROCO</span><b>R$ ${money(d.troco)}</b></div><div></div></div>`
    : '';

  // DADOS ADICIONAIS
  const adicLinhas: string[] = [];
  if (d.simplesNacional) {
    adicLinhas.push('I - "DOCUMENTO EMITIDO POR ME OU EPP OPTANTE PELO SIMPLES NACIONAL";');
    adicLinhas.push('II - "NAO GERA DIREITO A CREDITO FISCAL DE ICMS, DE ISS E DE IPI".');
  }
  if (tributos.federais || tributos.estaduais) {
    adicLinhas.push('Valor aproximado dos tributos:');
    if (tributos.federais) adicLinhas.push(`R$ ${tributos.federais} federais`);
    if (tributos.estaduais) adicLinhas.push(`R$ ${tributos.estaduais} estaduais`);
  } else if ((Number(d.valorTributos) || 0) > 0) {
    adicLinhas.push('Valor aproximado dos tributos:');
    adicLinhas.push(`R$ ${money(d.valorTributos)} total`);
  }
  if (tributos.fonte) adicLinhas.push(`Fonte: ${tributos.fonte}`);
  if (tributos.resto) adicLinhas.push(tributos.resto);
  const adicHtml = adicLinhas.map((l) => escapeHtml(l)).join('<br>') || 'SEM INFORMACOES ADICIONAIS';

  // RECEBIMENTO DA MERCADORIA (so NF-e — NFC-e e venda de balcao)
  const recHtml = isNfe ? `
  <div class="rec-cut">RECEBIMENTO DA MERCADORIA - ASSINAR E CARIMBAR APOS CONFERENCIA</div>

  <div class="rec">
    <div class="rec-msg">RECEBEMOS DE <b>${escapeHtml(emitCab)}</b> OS PRODUTOS E SERVICOS DA NF-E NUMERO ${escapeHtml(nfNum)} ACIMA</div>
    <div class="rec-row">
      <div class="rec-data">
        <div class="lbl">DATA DO RECEBIMENTO</div>
        <div class="rec-dia">____/____/______</div>
      </div>
      <div class="rec-sign">
        <div class="lbl">ASSINATURA E CARIMBO DO RECEBEDOR</div>
        <div class="rec-space"></div>
      </div>
    </div>
  </div>` : '';

  const alertaHtml: string[] = [];
  if (d.contingencia) alertaHtml.push('<div class="alerta">*** EMITIDA EM CONTINGENCIA (OFF-LINE) - VALIDA APOS TRANSMISSAO A SEFAZ ***</div>');
  if (d.cancelada) alertaHtml.push('<div class="alerta">*** NOTA CANCELADA NA SEFAZ - NAO E DOCUMENTO VALIDO ***</div>');

  const consultaUrl = isNfe ? 'www.nfe.fazenda.gov.br/portal' : 'www.nfce.fazenda.gov.br/portal';

  return `<!DOCTYPE html>
<html lang="pt-BR">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Mini DANFE 110mm - ${isNfe ? 'NF-e' : 'NFC-e'} ${escapeHtml(nfNum)} Serie ${escapeHtml(serieNum)}</title>
<style>
${CSS_DANFE110_BASE}${raster ? '' : CSS_DANFE110_TELA}
</style>
</head>
<body>
${raster ? '' : '<div class="hint">MINI DANFE 110mm — IMPRIMA EM ESCALA 100% E MARGENS “NENHUMA/MÍNIMA” NA TÉRMICA DE ROLO 110mm</div>'}
<div class="poster">

  <div class="row">
    <div class="hd-left">
      MINI DANFE<br>
      <span class="t2">DOCUMENTO AUXILIAR DA NOTA FISCAL ELETRONICA</span>
    </div>
    <div class="hd-right">
      <span class="out">1 - SAIDA</span><br>
      NF: ${escapeHtml(nfNum)}<br>
      SERIE: ${escapeHtml(serieNum)}
    </div>
  </div>

  <div class="destaque">
    <div class="vlr">
      <span class="lbl">VALOR TOTAL DA NOTA</span>
      <b>R$ ${money(d.valorTotal)}</b>
    </div>
    <div class="side">
      <span class="lbl">NAT OPERACAO</span><b>${escapeHtml(natureza)}</b>
      <span class="lbl">EMISSAO</span><b>${escapeHtml(dhEmi.data)}</b>
    </div>
  </div>
${alertaHtml.join('\n')}
${qrHtml}

  <div class="bc-wrap">${chave ? code128Svg(chave, { larguraMm: 98, alturaMm: 15 }) : ''}</div>

  <div class="box">
    <div class="lbl">CHAVE DE ACESSO</div>
    <div class="val chv">${escapeHtml(chaveGrupos4(chave))}</div>
    ${d.protocolo ? `<div class="lbl" style="margin-top:0.7mm">PROTOCOLO DE AUTORIZACAO DE USO</div>
    <div class="val">${escapeHtml(d.protocolo)} ${escapeHtml(dhAut.data)} ${escapeHtml(dhAut.hora)}</div>` : ''}
  </div>

  <div class="grid2">
    <div>
      <div class="lbl">EMITENTE</div>
      ${emitCab ? `<div class="emit-name">${escapeHtml(emitCab)}</div>` : ''}
      ${endEmitLinhas.map((l) => `<div class="small">${escapeHtml(l)}</div>`).join('\n      ')}
      ${emitCnpj ? `<div class="small">CNPJ: ${escapeHtml(mascaraCnpjCpf(emitCnpj))}</div>` : ''}
      ${emitIe && !/^isen/i.test(emitIe) ? `<div class="small">IE: ${escapeHtml(emitIe)}</div>` : ''}
    </div>
    <div>
      <div class="lbl">DESTINATARIO</div>
      <div class="emit-name">${escapeHtml(cliNome || '-')}</div>
      ${cliEndLinhas.map((l) => `<div class="small">${escapeHtml(l)}</div>`).join('\n      ')}
      ${cliDoc ? `<div class="small">${cliDoc.length === 11 ? 'CPF' : 'CNPJ'}: ${escapeHtml(mascaraCnpjCpf(cliDoc))}</div>` : ''}
      ${cliIe && !/^isen/i.test(cliIe) ? `<div class="small">IE: ${escapeHtml(cliIe)}</div>` : ''}
    </div>
  </div>

  <div class="grid3" style="margin-top:1.4mm">
    <div><div class="lbl">DATA EMISSAO</div>${escapeHtml(dhEmi.data)}</div>
    <div><div class="lbl">DATA SAIDA</div>${escapeHtml(dhEmi.data)}</div>
    <div><div class="lbl">HORA SAIDA</div>${escapeHtml(dhEmi.hora)}</div>
  </div>

  <div class="sect-title">DADOS DOS PRODUTOS (${itens.length} ITENS)</div>
  <div class="ihead">
    <span class="i-cod">COD</span><span class="i-desc">PRODUTO</span><span class="i-cst">CST</span><span class="i-cfop">CFOP</span>
  </div>

${itensHtml}

  <div class="sect-title">CALCULO DO IMPOSTO</div>
  <div style="border:1px solid #000">
    <div class="imp-row">
      <div><span class="ilbl">BASE CALC ICMS</span><b>${money(d.baseIcms)}</b></div>
      <div><span class="ilbl">VALOR ICMS</span><b>${money(d.valorIcms)}</b></div>
      <div><span class="ilbl">BASE CALC ICMS ST</span><b>${money(d.baseIcmsSt)}</b></div>
      <div><span class="ilbl">VALOR ICMS ST</span><b>${money(d.valorIcmsSt)}</b></div>
    </div>
    <div class="imp-row">
      <div><span class="ilbl">VALOR TOTAL PRODUTOS</span><b>${money(d.valorProdutos ?? (itens.reduce((a, it) => a + it.valorTotal, 0)))}</b></div>
      <div><span class="ilbl">FRETE</span><b>0,00</b></div>
      <div><span class="ilbl">DESCONTO</span><b>${money(d.valorDesconto)}</b></div>
      <div><span class="ilbl">OUTRAS DESP.</span><b>0,00</b></div>
    </div>
    <div class="imp-row">
      <div class="vnf"><span class="ilbl">VALOR TOTAL DA NOTA</span><b>R$ ${money(d.valorTotal)}</b></div>
      ${tribCell}
    </div>
  </div>

  <div class="sect-title">FORMA DE PAGAMENTO</div>
  <div style="border:1px solid #000">
${pagRows}
${trocoRow}
  </div>

  <div class="sect-title">TRANSPORTADOR / VOLUMES</div>
  <div class="tr-grid">
    <div class="w40"><div class="lbl">FRETE POR CONTA</div>[9] 9-SEM FRETE</div>
    <div class="w20"><div class="lbl">QTDE</div>0</div>
    <div class="w20"><div class="lbl">PESO BRUTO (KG)</div>0,000</div>
    <div class="w20" style="flex:1 1 0"><div class="lbl">PESO LIQUIDO (KG)</div>0,000</div>
  </div>

  <div class="sect-title">DADOS ADICIONAIS</div>
  <div class="box adic" style="margin-top:0">${adicHtml}</div>

  <div class="box fisco">
    <div class="lbl">RESERVADO AO FISCO</div>
  </div>

  <div class="footer">FOLHA 1 de 1 - CONSULTA: ${consultaUrl}</div>
${recHtml}
</div>

</body></html>`;
}

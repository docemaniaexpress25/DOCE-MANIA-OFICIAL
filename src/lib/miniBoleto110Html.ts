import { code128Svg } from './code128';
import type { MiniBoletoDados } from './miniBoleto80Html';

/**
 * BLOCO 282 — MINI BOLETO 110mm EM MODO PAISAGEM (pedido do dono, verbatim:
 * "preciso que crie o layout para imprimir tbm em 110mm! no caso do boleto
 * use modo paisagem! crie com todas as informaçoes importantes!").
 *
 * POR QUE PAISAGEM NO ROLO: o boleto real e um documento DEITADO (ficha de
 * compensacao ~190x88mm) — a linha digitavel e o codigo de barras correm na
 * borda LONGA. No rolo de 110mm a "borda longa" do boleto vira o COMPRIMENTO
 * do papel (o rolo alimenta quanto precisar) e a borda curta cabe na LARGURA
 * do rolo (103mm imprimiveis). O papel sai então com o boleto GIRADO 90 graus:
 * rasga e gira a folha para ler — e o boleto fica com a CARA DO BOLETO REAL
 * (barras e linha digitavel na borda longa), que e exatamente o que o dono
 * pediu com "use modo paisagem".
 *
 * COMO A ROTACAO FUNCIONA (sem depender do driver da impressora):
 *   @page  { size: 103mm auto; margin: 0 }   rolo 110mm (832 dots @203dpi)
 *   body   { width: 103mm; height: 150mm }   moldura = pegada ROTACIONADA
 *   .poster{ width: 150mm; height: 103mm }   o boleto DEITADO (canvas fixo)
 *           transform: rotate(90deg) translate(0, -100%); origin top left;
 *   Matematica da rotacao (canto a canto): o boleto deitado 150x103 vira
 *   x∈[0..103] (largura do rolo) e y∈[0..150] (comprimento no rolo) — nada
 *   sai da pagina e o Chrome imprime a folha unica de 103x150mm.
 *   Para LER: gira a folha 90 graus no sentido ANTI-HORARIO (topo do texto
 *   aponta para a borda direita do rolo).
 *
 * Conteudo COMPLETO (mesma fonte de dados do mini boleto 80mm, MiniBoletoDados):
 *   beneficiario real (emitente do ERP) + CNPJ, BANCO INTER (077), vencimento,
 *   VALOR em destaque, situacao do Inter, venda/seu numero, CODIGO DE BARRAS
 *   Code 128 (144x14mm — a borda longa!), LINHA DIGITAVEL em UMA linha,
 *   QR do PIX copia-e-cola, pagador (cliente + doc), mensagem configurada no
 *   hub ERP Fiscal, atrelamento a NF-e (modelo 55, BLOCO 177) e aviso legal.
 *   O boleto OFICIAL segue sendo o PDF do Inter — este papel e a via de
 *   conferencia/trabalho (NAO e documento fiscal).
 *
 * Canais: USB = iframe/srcdoc com @media screen (preview) e midia print na
 * hora de imprimir; Bluetooth = variante raster (sem @media screen/.hint)
 * rasterizada a 832 dots (impressao110.DOTS_110) — o papel sai IGUAL.
 */

/** ascii-safe (termica nao imprime emoji/acentos raros) — mesma ideia do 80mm */
const ascii = (s: string): string =>
  String(s || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^\x20-\x7E]/g, '')
    .trim();

const esc = (s: string): string =>
  ascii(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

const valBR = (v?: number | null): string =>
  typeof v === 'number' && isFinite(v) && v > 0
    ? v.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
    : '--';

const dataBR = (v?: string): string => {
  const s = String(v || '').trim();
  if (!s) return '--/--/----';
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) {
    const [a, m, d] = s.slice(0, 10).split('-');
    return `${d}/${m}/${a}`;
  }
  if (/^\d{2}\/\d{2}\/\d{4}$/.test(s)) return s;
  return s;
};

const statusTxt = (s?: string): string => {
  const map: Record<string, string> = {
    A_RECEBER: 'A RECEBER (em aberto)',
    RECEBIDO: 'PAGO / RECEBIDO',
    MARCADO_RECEBIDO: 'PAGO / RECEBIDO',
    EM_PROCESSAMENTO: 'EM PROCESSAMENTO NO BANCO',
    ATRASADO: 'ATRASADO',
    PROTESTO: 'EM PROTESTO',
    CANCELADO: 'CANCELADO',
    EXPIRADO: 'EXPIRADO',
    FALHA_EMISSAO: 'FALHA NA EMISSAO',
    NAO_GERADO: 'NAO GERADO',
  };
  return map[String(s || '')] || String(s || '—').replace(/_/g, ' ');
};

/** Linha digitável: já-formatada passa direto; 47 dígitos crus ganham a
 *  máscara oficial; resto agrupa de 5 em 5. No boleto deitado cabe em UMA
 *  linha de verdade (146mm) — a grande melhoria do paisagem. */
function linhaFormatada(l?: string): string {
  const raw = String(l || '').trim();
  if (!raw) return '';
  const dig = raw.replace(/\D/g, '');
  if (/[^0-9]/.test(raw)) return raw;
  if (dig.length === 47) {
    return `${dig.slice(0, 5)}.${dig.slice(5, 10)} ${dig.slice(10, 15)}.${dig.slice(15, 21)} ${dig.slice(21, 26)}.${dig.slice(26, 32)} ${dig.slice(32, 33)} ${dig.slice(33)}`;
  }
  return dig.replace(/(\d{5})(?=\d)/g, '$1 ').trim();
}

const docFmt = (d?: string): string => {
  const dig = String(d || '').replace(/\D/g, '');
  if (dig.length === 11) return dig.replace(/(\d{3})(\d{3})(\d{3})(\d{2})/, '$1.$2.$3-$4');
  if (dig.length === 14) return dig.replace(/(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})/, '$1.$2.$3/$4-$5');
  return ascii(String(d || ''));
};

/** CSS do MINI BOLETO 110mm PAISAGEM.
 *  BASE = papel (USB print + raster BT); TELA = só @media screen (preview).
 *  O boleto deitado vive num canvas FIXO 150x103mm: overflow hidden garante
 *  que nada vaze da pegada rotacionada (a folha sai com 103x150mm exatos). */
const CSS_BOLETO110_BASE = `@page { size: 103mm auto; margin: 0; }
html, body { margin: 0; padding: 0; background: #ffffff; }
* { box-sizing: border-box; }
body { width: 103mm; height: 150mm; font-family: 'Consolas', 'Liberation Mono', 'DejaVu Sans Mono', 'Courier New', monospace; color: #000;
  background: #fff; -webkit-print-color-adjust: exact; print-color-adjust: exact;
  -webkit-text-stroke: 0.15px #000; text-rendering: optimizeLegibility; }
.hint { display: none; }
.poster { width: 150mm; height: 103mm; transform: rotate(90deg) translate(0, -100%); transform-origin: top left;
  background: #fff; overflow: hidden; display: flex; flex-direction: column;
  padding: 2.4mm 3mm 2mm 3mm; font-size: 8.6pt; line-height: 1.3; }
.row { display: flex; flex-wrap: wrap; justify-content: space-between; max-width: 100%; }
.hd { border: 1.2px solid #000; padding: 1.2mm 1.6mm; display: flex; justify-content: space-between; align-items: stretch; gap: 3mm; }
.hd .b1 { font-size: 10.5pt; font-weight: bold; }
.hd .b1 span { font-size: 8pt; font-weight: bold; display: block; margin-top: 0.6mm; }
.hd .b2 { flex: 1 1 auto; min-width: 0; text-align: center; font-size: 9.5pt; font-weight: bold; line-height: 1.3; }
.hd .b2 span { font-weight: normal; font-size: 7.4pt; display: block; margin-top: 0.6mm; }
.hd .b3 { text-align: right; font-size: 7.8pt; font-weight: bold; white-space: nowrap; }
.hd .b3 b { display: block; font-size: 11pt; margin-top: 0.5mm; }
.destaque { display: flex; border: 1.6px solid #000; margin-top: 1.5mm; }
.destaque > div { padding: 1.1mm 1.6mm; min-width: 0; }
.destaque .vlr { flex: 1.5 1 0; border-right: 1.6px solid #000; }
.destaque .vlr b { font-size: 14.5pt; line-height: 1.15; display: block; }
.destaque .lbl { font-size: 7.8pt; font-weight: bold; }
.destaque .side { flex: 1 1 0; border-right: 1.6px solid #000; font-size: 8pt; }
.destaque .side b { display: block; font-size: 8.6pt; word-break: break-word; }
.destaque .side:last-child { border-right: none; }
.bc-wrap { text-align: center; margin: 1.6mm 0 0 0; }
.bc-wrap svg { display: block; margin: 0 auto; max-width: 100%; }
.box { border: 1px solid #000; padding: 1mm 1.4mm; margin-top: 1.4mm; }
.box .lbl { font-size: 7.8pt; font-weight: bold; }
.box .val { font-size: 9.6pt; font-weight: bold; letter-spacing: 0.3px; white-space: nowrap; overflow: hidden; }
.info-row { display: flex; align-items: stretch; gap: 0; margin-top: 1.4mm; max-width: 100%; }
.qr-wrap { flex: 0 0 27mm; text-align: center; padding: 0.5mm 0; }
.qr-wrap img { display: block; margin: 0 auto; width: 23mm; height: 23mm; }
.qr-wrap .qlbl { font-size: 6.6pt; font-weight: bold; margin-top: 0.4mm; line-height: 1.2; }
.info-col { flex: 1 1 0; min-width: 0; display: flex; flex-direction: column; gap: 0; }
.info-col .box { margin-top: 0; }
.info-col .box + .box { margin-left: -1px; }
.info-col .nome { font-size: 8.8pt; font-weight: bold; word-break: break-word; line-height: 1.3; }
.info-col .val { font-size: 7.6pt; word-break: break-word; line-height: 1.3; }
.sit { border: 1.2px solid #000; padding: 0.9mm 1.4mm; margin-top: 1.4mm; font-size: 8.2pt; font-weight: bold; text-align: center; }
.sit.invert { background: #000; color: #fff; border-style: dashed; }
.aviso { font-size: 7pt; line-height: 1.4; margin-top: 1.4mm; text-align: left; }
.footer { margin-top: auto; text-align: center; font-size: 7pt; border-top: 0.3mm solid #000; padding-top: 1mm; }
.corte { text-align: center; font-size: 6.8pt; font-weight: bold; letter-spacing: 0.3px; padding-top: 0.8mm; }`;

/** BLOCO 282 — @media screen: preview na tela/janela USB. NAO vai no raster BT. */
const CSS_BOLETO110_TELA = `\n@media screen {
  html { height: auto; display: flex; justify-content: center; background: #ffffff; }
  body { transform: scale(1.1); transform-origin: top center; margin: 12px 0; }
  .poster { box-shadow: 0 0 24px rgba(0,0,0,0.35); }
  .hint { display: block; background: #0f172a; color: #fff; font-family: Arial, sans-serif;
    font-size: 12px; line-height: 1.4; padding: 8px 10px; text-align: center; }
}`;

export interface MiniBoleto110HtmlOpcoes {
  /** Variante para RASTERIZACAO no canal Bluetooth (sem @media screen/.hint). */
  raster?: boolean;
}

/**
 * Gera o documento HTML completo do MINI BOLETO 110mm PAISAGEM.
 * Async por causa do QR Code do PIX copia-e-cola (imagem data URL).
 */
export async function miniBoleto110Html(o: MiniBoletoDados, opcoes?: MiniBoleto110HtmlOpcoes): Promise<string> {
  const raster = opcoes?.raster === true;
  const linha = linhaFormatada(o.linhaDigitavel);
  const barras = String(o.codigoBarras || '').replace(/\D/g, '');
  const pix = String(o.pixCopiaECola || '').trim();

  // Código de barras: 44 dígitos do Inter (Code 128-C nativo); fallback =
  // dígitos da linha digitável. No boleto deitado o codigo ganha 144mm!
  const barrasParaCodigo = barras || String(o.linhaDigitavel || '').replace(/\D/g, '');
  const bcHtml = barrasParaCodigo.length >= 30
    ? code128Svg(barrasParaCodigo, { larguraMm: 144, alturaMm: 14 })
    : '';

  // QR do PIX copia-e-cola
  let qrHtml = '';
  if (pix) {
    try {
      const QRCode = (await import('qrcode')).default;
      const url = await QRCode.toDataURL(pix, { margin: 1, errorCorrectionLevel: 'M', width: 320 });
      qrHtml = `<div class="qr-wrap"><img src="${url}" alt="QR do PIX copia-e-cola" /><div class="qlbl">PIX COPIA E COLA — pague pelo app do banco</div></div>`;
    } catch {
      qrHtml = '';
    }
  }

  const benefNome = esc(o.beneficiarioNome || 'DOCE MANIA');
  const benefDoc = docFmt(o.beneficiarioDoc);
  const pagNome = esc(o.pagadorNome || '—');
  const pagDoc = docFmt(o.pagadorDoc);
  const msgPadrao = String(o.mensagemPadrao || '').trim();
  // BLOCO 177: só NF-e (modelo 55) é citada como ATRELADA — boleto NÃO precisa
  // atrelar NFC-e (regra do dono).
  const atreladoNfe = String(o.nfeTipo || '').toUpperCase() === 'NFE' && String(o.nfeNumero || '').trim() !== '';
  const nfeNum = String(o.nfeNumero || '').trim();

  return `<!DOCTYPE html>
<html lang="pt-BR">
<head>
<meta charset="utf-8" />
<title>Mini Boleto 110mm Paisagem</title>
<style>${CSS_BOLETO110_BASE}${raster ? '' : CSS_BOLETO110_TELA}</style>
</head>
<body>
${raster ? '' : '<div class="hint">MINI BOLETO 110mm PAISAGEM — o papel sai GIRADO (boleto deitado, como o real): rasgue e gire a folha 90° no sentido ANTI-HORÁRIO para ler. Imprima em escala 100%.</div>'}
<div class="poster">

  <div class="hd">
    <div class="b1">MINI BOLETO<span>BANCO INTER (077) · COBRANCA</span></div>
    <div class="b2">${benefNome}<span>${benefDoc ? `CNPJ/CPF: ${benefDoc} · ` : ''}NAO E DOCUMENTO FISCAL — via de conferencia</span></div>
    <div class="b3">VENCIMENTO<b>${esc(dataBR(o.vencimento))}</b></div>
  </div>

  <div class="destaque">
    <div class="vlr"><span class="lbl">VALOR DO DOCUMENTO</span><b>R$ ${valBR(o.valor)}</b></div>
    <div class="side"><span class="lbl">SITUACAO NO BANCO</span><b>${esc(statusTxt(o.status))}</b></div>
    <div class="side"><span class="lbl">VENDA / REFERENCIA</span><b>${esc(o.vendaRef || '—')}</b></div>
    <div class="side"><span class="lbl">SEU NUMERO</span><b>${esc(o.seuNumero || '—')}</b></div>
  </div>

  ${bcHtml ? `<div class="bc-wrap">${bcHtml}</div>` : ''}

  ${linha ? `<div class="box"><span class="lbl">LINHA DIGITAVEL</span><div class="val">${esc(linha)}</div></div>` : ''}

  <div class="info-row">
    ${qrHtml}
    ${!qrHtml && pix ? `<div class="qr-wrap"><div class="qlbl">PIX COPIA E COLA disponivel no PDF oficial do Inter</div></div>` : ''}
    <div class="info-col">
      <div class="box"><span class="lbl">PAGADOR</span><div class="nome">${pagNome}${pagDoc ? ` — ${esc(pagDoc)}` : ''}</div></div>
      <div class="box"><span class="lbl">BENEFICIARIO</span><div class="nome">${benefNome}${benefDoc ? ` — ${esc(benefDoc)}` : ''}</div><div class="val">Cobranca registrada via Banco Inter (API Cobranca V3)</div></div>
    </div>
  </div>

  ${atreladoNfe ? `<div class="sit invert">ATRELADO A NF-e ${esc(nfeNum)} — MODELO 55</div>` : ''}
  ${msgPadrao ? `<div class="box"><span class="lbl">MENSAGEM DO EMITENTE</span><div class="val" style="white-space:normal;font-weight:normal">${esc(msgPadrao)}</div></div>` : ''}

  <div class="aviso">
    PAGAVEL EM QUALQUER BANCO ATE O VENCIMENTO. Apos o vencimento, acrescimos
    conforme contrato — confirme valores com o emitente antes de pagar.
    O boleto OFICIAL enviado ao cliente e o PDF original do Banco Inter (boleto + PIX).
  </div>

  <div class="footer">MINI BOLETO ${esc(o.vendaRef || '')} · gerado pelo sistema Doce Mania
  <div class="corte">---------------------------------- cortar aqui ----------------------------------</div></div>

</div>
</body>
</html>`;
}

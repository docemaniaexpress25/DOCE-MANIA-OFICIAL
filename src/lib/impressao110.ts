/**
 * impressao110.ts — BLOCO 282
 * LARGURA DO PAPEL TERMICO — 80mm OU 110mm.
 *
 * Pedido do dono (verbatim): "hoje ja temos impressao de cupom e nfe(mini
 * danfe) e nfc e tbm o mini boleto em 80mm! preciso que crie o layout para
 * imprimir tbm em 110mm! no caso do boleto use modo paisagem! crie com todas
 * as informaçoes importantes!".
 *
 * O que existe agora no sistema:
 *  - 80mm (sempre foi o unico): cupom de texto 48 colunas, MINI DANFE
 *    (danfe80Html — NF-e e NFC-e) e MINI BOLETO (miniBoleto80Html).
 *  - 110mm (este bloco): paper de rolo de 110mm — os impressos novos vivem
 *    em danfe110Html.ts (retrato, NF-e/NFC-e), miniBoleto110Html.ts
 *    (PAISAGEM — o boleto sai girado 90 graus no rolo, como o boleto real)
 *    e o CUPOM DE TEXTO sobe de 48 para 66 colunas (font A 12x24 dots:
 *    104mm imprimiveis / 1,5mm por coluna ≈ 69 — usamos 66 com folga).
 *
 * GEOMETRIA PROVADA EM CAMPO (mesma regra dos 70mm-de-pagina no papel 80mm,
 * BLOCO 163: pagina mais estreita que a area imprimivel NUNCA corta):
 *   - Rolo 80mm: cabeca de 576 dots (72mm) — a area imprimivel real do driver
 *     e ~70,5mm; nossos documentos usam @page/papel de 70mm e raster de 560 dots.
 *   - Rolo 110mm: cabeca de 832 dots (104mm) — a area imprimivel real fica em
 *     torno de 104mm; os documentos 110mm usam papel de 103-104mm e raster de
 *     832 dots (8 dots/mm = 203dpi, a mesma densidade do 80mm).
 *
 * A largura fica no localStorage POR DISPOSITIVO (mesmo padrao do canal
 * BT/USB e do reforco de impressao): quem define e o dono no hub de modelos
 * (Configuracoes -> Ver modelos de impressao) — e TODOS os pontos de impressao
 * do sistema obedecem a escolha (cupom, DANFE/NFC-e, mini boleto).
 */

export type LarguraPapel = '80MM' | '110MM';

const LARGURA_KEY = 'docemania_largura_papel';

/** Largura salva neste aparelho (default inteligente: 80mm — o papel que ja existe). */
export function lerLarguraPapel(): LarguraPapel {
  if (typeof window === 'undefined') return '80MM';
  try {
    const salvo = window.localStorage.getItem(LARGURA_KEY);
    if (salvo === '80MM' || salvo === '110MM') return salvo;
  } catch { /* localStorage bloqueado — usa o default */ }
  return '80MM';
}

/** Grava a largura escolhida (vale para TODOS os impressos deste aparelho). */
export function salvarLarguraPapel(l: LarguraPapel): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(LARGURA_KEY, l);
  } catch { /* nada que possamos fazer */ }
}

/** Dots do raster BT por largura de papel (203dpi = 8 dots/mm). */
export const DOTS_80 = 560;  // 70mm x 8 dots/mm — cabeca 80mm (BLOCO 185)
export const DOTS_110 = 832; // 104mm x 8 dots/mm — cabeca 110mm
export function dotsDaLargura(l: LarguraPapel): number {
  return l === '110MM' ? DOTS_110 : DOTS_80;
}

/** Colunas de TEXTO ESC/POS (font A 12x24) no papel 110mm. */
export const COLS_TEXTO_110 = 66;

/** Largura logica do papel em px @96dpi (usada no zoom do preview em iframe). */
export const PAPEL_PX: Record<LarguraPapel, number> = {
  '80MM': 264.6, // 70mm @ 96dpi (papel logico dos geradores 80mm)
  '110MM': 393.1, // 104mm @ 96dpi (papel logico dos geradores 110mm)
};
